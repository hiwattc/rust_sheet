//! Batch edits on a workbook from JSON operations, and a compact JSON view for reading.
//!
//! Used by the MCP server (`rustsheet-mcp`) for .xlsx files and for the document open in the
//! app (through the app bridge). One call carries many ops, so an agent can lay out a whole
//! form or report in a single round trip:
//!
//! ```json
//! [{"op":"set","at":"A1","values":[["제목"]]},
//!  {"op":"merge","range":"A1:F1"},
//!  {"op":"style","range":"A1","style":{"b":true,"size":16,"align":"center"}},
//!  {"op":"table","at":"A3","rows":[["서버","CPU"],["web01",8]]}]
//! ```

use std::collections::HashMap;
use std::path::Path;

use serde_json::{Map, Value, json};

use crate::b64;
use crate::model::{self, Border, Cell, Image, Range, Sheet, Size, Style, Workbook};

/// Result of `apply`: which sheet the ops ended on and a short log.
pub struct Outcome {
    pub sheet: usize,
    pub log: Vec<String>,
}

type R<T> = Result<T, String>;

// ---------- references ----------

/// `B3` -> (row, col), 0-based.
pub fn cell_ref(s: &str) -> R<(u32, u32)> {
    model::parse_ref(s).ok_or_else(|| format!("셀 주소가 아닙니다: {s} (예: B3)"))
}

fn col_index(s: &str) -> Option<u32> {
    let s = s.trim().trim_start_matches('$');
    if s.is_empty() || !s.chars().all(|c| c.is_ascii_alphabetic()) {
        return None;
    }
    let mut col = 0u32;
    for ch in s.chars() {
        col = col * 26 + (ch.to_ascii_uppercase() as u32 - 'A' as u32 + 1);
    }
    Some(col - 1)
}

/// `A1:C3`, `A1`, `A:C` (whole columns), `2:5` (whole rows), clipped to the used area + 1.
pub fn range_ref(s: &str, sheet: &Sheet) -> R<Range> {
    let s = s.trim();
    let (a, b) = s.split_once(':').unwrap_or((s, s));
    if let (Some(c1), Some(c2)) = (col_index(a), col_index(b)) {
        let r2 = sheet.used_rows().max(1) - 1;
        return Ok(Range { r1: 0, c1: c1.min(c2), r2, c2: c1.max(c2) });
    }
    if let (Ok(r1), Ok(r2)) = (a.trim().parse::<u32>(), b.trim().parse::<u32>()) {
        if r1 == 0 || r2 == 0 {
            return Err(format!("행 번호는 1부터입니다: {s}"));
        }
        let c2 = sheet.used_cols().max(1) - 1;
        return Ok(Range { r1: r1.min(r2) - 1, c1: 0, r2: r1.max(r2) - 1, c2 });
    }
    let (r1, c1) = cell_ref(a)?;
    let (r2, c2) = cell_ref(b)?;
    Ok(Range { r1: r1.min(r2), c1: c1.min(c2), r2: r1.max(r2), c2: c1.max(c2) })
}

pub fn range_text(m: &Range) -> String {
    let a = format!("{}{}", model::col_name(m.c1), m.r1 + 1);
    if m.r1 == m.r2 && m.c1 == m.c2 { a } else { format!("{a}:{}{}", model::col_name(m.c2), m.r2 + 1) }
}

/// Column list: `"B"`, `"A:C"`, `["A","D"]`, or 0-based numbers.
fn cols_of(v: &Value) -> R<Vec<u32>> {
    let one = |s: &str| -> R<Vec<u32>> {
        let (a, b) = s.split_once(':').unwrap_or((s, s));
        let (a, b) = (col_index(a).ok_or(format!("열이 아닙니다: {s}"))?, col_index(b).ok_or(format!("열이 아닙니다: {s}"))?);
        Ok((a.min(b)..=a.max(b)).collect())
    };
    match v {
        Value::String(s) => one(s),
        Value::Array(a) => {
            let mut out = vec![];
            for x in a {
                out.extend(cols_of(x)?);
            }
            Ok(out)
        }
        Value::Number(n) => Ok(vec![n.as_u64().ok_or("열 번호")? as u32]),
        _ => Err("cols는 \"B\", \"A:C\" 또는 목록입니다.".into()),
    }
}

/// Row list (1-based in the op): `3`, `"2:5"`, `[1, 3]`.
fn rows_of(v: &Value) -> R<Vec<u32>> {
    match v {
        Value::Number(n) => Ok(vec![(n.as_u64().filter(|&n| n > 0).ok_or("행 번호는 1부터입니다.")? - 1) as u32]),
        Value::String(s) => {
            let (a, b) = s.split_once(':').unwrap_or((s, s));
            let (a, b): (u32, u32) = (a.trim().parse().map_err(|_| format!("행이 아닙니다: {s}"))?, b.trim().parse().map_err(|_| format!("행이 아닙니다: {s}"))?);
            if a == 0 || b == 0 {
                return Err("행 번호는 1부터입니다.".into());
            }
            Ok((a.min(b) - 1..=a.max(b) - 1).collect())
        }
        Value::Array(a) => {
            let mut out = vec![];
            for x in a {
                out.extend(rows_of(x)?);
            }
            Ok(out)
        }
        _ => Err("rows는 3, \"2:5\" 또는 목록입니다.".into()),
    }
}

// ---------- values ----------

/// JSON value -> cell text (`null` -> None = leave the cell alone).
pub fn value_text(v: &Value) -> Option<String> {
    match v {
        Value::Null => None,
        Value::String(s) => Some(s.clone()),
        Value::Bool(b) => Some(if *b { "TRUE" } else { "FALSE" }.into()),
        Value::Number(n) => Some(match n.as_f64() {
            Some(f) if f.fract() == 0.0 && f.abs() < 1e15 => format!("{}", f as i64),
            _ => n.to_string(),
        }),
        other => Some(other.to_string()),
    }
}

struct Cells<'a> {
    sheet: &'a mut Sheet,
    idx: HashMap<(u32, u32), usize>,
}

impl<'a> Cells<'a> {
    fn new(sheet: &'a mut Sheet) -> Self {
        let idx = sheet.cells.iter().enumerate().map(|(i, c)| ((c.r, c.c), i)).collect();
        Self { sheet, idx }
    }
    fn get(&mut self, r: u32, c: u32) -> &mut Cell {
        let i = *self.idx.entry((r, c)).or_insert_with(|| {
            self.sheet.cells.push(Cell { r, c, v: String::new(), s: None });
            self.sheet.cells.len() - 1
        });
        &mut self.sheet.cells[i]
    }
}

fn tidy(sheet: &mut Sheet) {
    sheet.cells.retain(|c| !c.v.is_empty() || c.s.as_ref().is_some_and(|s| !s.is_empty()));
    for c in &mut sheet.cells {
        if c.s.as_ref().is_some_and(|s| s.is_empty()) {
            c.s = None;
        }
    }
    sheet.sort_cells();
}

// ---------- styles ----------

#[derive(Default)]
struct BorderSpec {
    mode: String,
    style: String,
    color: Option<String>,
}

/// Apply a style patch (friendly or model keys; `null` removes) to one cell style.
fn patch_style(s: &mut Style, p: &Map<String, Value>) -> R<()> {
    let b = |v: &Value| v.as_bool().unwrap_or(false);
    let st = |v: &Value| v.as_str().map(String::from);
    let color = |v: &Value| -> R<Option<String>> {
        match v {
            Value::Null => Ok(None),
            Value::String(x) => {
                let x = x.trim().trim_start_matches('#');
                if x.len() == 6 && x.chars().all(|c| c.is_ascii_hexdigit()) {
                    Ok(Some(format!("#{}", x.to_ascii_uppercase())))
                } else if x.len() == 3 && x.chars().all(|c| c.is_ascii_hexdigit()) {
                    Ok(Some(format!("#{}", x.chars().flat_map(|c| [c, c]).collect::<String>().to_ascii_uppercase())))
                } else {
                    Err(format!("색은 #RRGGBB 형식입니다: {v}"))
                }
            }
            _ => Err(format!("색은 #RRGGBB 형식입니다: {v}")),
        }
    };
    for (k, v) in p {
        match k.as_str() {
            "b" | "bold" => s.b = b(v),
            "i" | "italic" => s.i = b(v),
            "u" | "underline" => s.u = b(v),
            "st" | "strike" => s.st = b(v),
            "wrap" => s.wrap = b(v),
            "fnm" | "font" => s.fnm = st(v),
            "fs" | "size" => s.fs = v.as_f64(),
            "fc" | "color" => s.fc = color(v)?,
            "bg" | "fill" => s.bg = color(v)?,
            "ha" | "align" => {
                s.ha = st(v).filter(|x| x != "general");
                if let Some(x) = &s.ha
                    && !["left", "center", "right"].contains(&x.as_str())
                {
                    return Err(format!("align은 left|center|right: {x}"));
                }
            }
            "va" | "valign" => {
                s.va = st(v);
                if let Some(x) = &s.va
                    && !["top", "middle", "bottom"].contains(&x.as_str())
                {
                    return Err(format!("valign은 top|middle|bottom: {x}"));
                }
            }
            "nf" | "format" => s.nf = st(v).filter(|x| !x.is_empty() && x != "General"),
            "border" | "borderStyle" | "borderColor" => {} // handled per range
            other => return Err(format!("알 수 없는 스타일 키: {other}")),
        }
    }
    Ok(())
}

fn border_spec(p: &Map<String, Value>) -> R<Option<BorderSpec>> {
    let Some(mode) = p.get("border") else { return Ok(None) };
    let mode = match mode {
        Value::Null | Value::Bool(false) => "none".to_string(),
        Value::Bool(true) => "all".to_string(),
        Value::String(s) => s.clone(),
        _ => return Err("border는 all|outline|inner|none|top|bottom|left|right".into()),
    };
    if !["all", "outline", "inner", "none", "top", "bottom", "left", "right"].contains(&mode.as_str()) {
        return Err(format!("border는 all|outline|inner|none|top|bottom|left|right: {mode}"));
    }
    let style = p.get("borderStyle").and_then(|v| v.as_str()).unwrap_or("thin").to_string();
    if !["thin", "medium", "thick", "dashed", "dotted", "double", "hair"].contains(&style.as_str()) {
        return Err(format!("borderStyle은 thin|medium|thick|dashed|dotted|double|hair: {style}"));
    }
    let color = p
        .get("borderColor")
        .and_then(|v| v.as_str())
        .map(|c| format!("#{}", c.trim_start_matches('#').to_ascii_uppercase()))
        .filter(|c| c != "#000000");
    Ok(Some(BorderSpec { mode, style, color }))
}

fn apply_border(s: &mut Style, spec: &BorderSpec, r: u32, c: u32, m: &Range) {
    let line = || Some(Border { s: spec.style.clone(), c: spec.color.clone() });
    let (top, bottom, left, right) = (r == m.r1, r == m.r2, c == m.c1, c == m.c2);
    match spec.mode.as_str() {
        "all" => (s.bt, s.bb, s.bl, s.br) = (line(), line(), line(), line()),
        "none" => (s.bt, s.bb, s.bl, s.br) = (None, None, None, None),
        "outline" => {
            if top {
                s.bt = line();
            }
            if bottom {
                s.bb = line();
            }
            if left {
                s.bl = line();
            }
            if right {
                s.br = line();
            }
        }
        "inner" => {
            if !top {
                s.bt = line();
            }
            if !bottom {
                s.bb = line();
            }
            if !left {
                s.bl = line();
            }
            if !right {
                s.br = line();
            }
        }
        "top" if top => s.bt = line(),
        "bottom" if bottom => s.bb = line(),
        "left" if left => s.bl = line(),
        "right" if right => s.br = line(),
        _ => {}
    }
}

fn style_range(sheet: &mut Sheet, m: Range, p: &Map<String, Value>) -> R<usize> {
    let spec = border_spec(p)?;
    // Validate once even for an empty range.
    patch_style(&mut Style::default(), p)?;
    if (m.r2 - m.r1 + 1) as u64 * (m.c2 - m.c1 + 1) as u64 > 200_000 {
        return Err(format!("범위가 너무 큽니다: {}", range_text(&m)));
    }
    let mut cells = Cells::new(sheet);
    let mut n = 0;
    for r in m.r1..=m.r2 {
        for c in m.c1..=m.c2 {
            let cell = cells.get(r, c);
            let mut s = cell.s.take().unwrap_or_default();
            patch_style(&mut s, p)?;
            if let Some(spec) = &spec {
                apply_border(&mut s, spec, r, c, &m);
            }
            cell.s = Some(s);
            n += 1;
        }
    }
    Ok(n)
}

// ---------- structure ----------

fn shift_sizes(v: &mut Vec<Size>, at: u32, n: i64) {
    v.retain(|s| n >= 0 || s.i < at || s.i >= at + (-n) as u32);
    for s in v.iter_mut() {
        if s.i >= at {
            s.i = (i64::from(s.i) + n) as u32;
        }
    }
}

fn insert_rows(sheet: &mut Sheet, at: u32, n: u32) {
    for c in &mut sheet.cells {
        if c.r >= at {
            c.r += n;
        }
    }
    for m in &mut sheet.merges {
        if m.r1 >= at {
            m.r1 += n;
            m.r2 += n;
        } else if m.r2 >= at {
            m.r2 += n;
        }
    }
    for i in &mut sheet.images {
        if i.r >= at {
            i.r += n;
        }
    }
    shift_sizes(&mut sheet.row_heights, at, i64::from(n));
    if sheet.freeze_rows > at {
        sheet.freeze_rows += n;
    }
}

fn delete_rows(sheet: &mut Sheet, at: u32, n: u32) {
    let end = at + n;
    sheet.cells.retain(|c| c.r < at || c.r >= end);
    for c in &mut sheet.cells {
        if c.r >= end {
            c.r -= n;
        }
    }
    sheet.merges.retain_mut(|m| shrink(&mut m.r1, &mut m.r2, at, n) && (m.r1 != m.r2 || m.c1 != m.c2));
    sheet.images.retain(|i| i.r < at || i.r >= end);
    for i in &mut sheet.images {
        if i.r >= end {
            i.r -= n;
        }
    }
    shift_sizes(&mut sheet.row_heights, at, -i64::from(n));
    if sheet.freeze_rows > at {
        sheet.freeze_rows = sheet.freeze_rows.saturating_sub(n).max(at);
    }
}

fn insert_cols(sheet: &mut Sheet, at: u32, n: u32) {
    for c in &mut sheet.cells {
        if c.c >= at {
            c.c += n;
        }
    }
    for m in &mut sheet.merges {
        if m.c1 >= at {
            m.c1 += n;
            m.c2 += n;
        } else if m.c2 >= at {
            m.c2 += n;
        }
    }
    for i in &mut sheet.images {
        if i.c >= at {
            i.c += n;
        }
    }
    shift_sizes(&mut sheet.col_widths, at, i64::from(n));
    if sheet.freeze_cols > at {
        sheet.freeze_cols += n;
    }
}

fn delete_cols(sheet: &mut Sheet, at: u32, n: u32) {
    let end = at + n;
    sheet.cells.retain(|c| c.c < at || c.c >= end);
    for c in &mut sheet.cells {
        if c.c >= end {
            c.c -= n;
        }
    }
    sheet.merges.retain_mut(|m| shrink(&mut m.c1, &mut m.c2, at, n) && (m.r1 != m.r2 || m.c1 != m.c2));
    sheet.images.retain(|i| i.c < at || i.c >= end);
    for i in &mut sheet.images {
        if i.c >= end {
            i.c -= n;
        }
    }
    shift_sizes(&mut sheet.col_widths, at, -i64::from(n));
    if sheet.freeze_cols > at {
        sheet.freeze_cols = sheet.freeze_cols.saturating_sub(n).max(at);
    }
}

/// Span [a, b] after deleting [at, at+n): false when it disappears.
fn shrink(a: &mut u32, b: &mut u32, at: u32, n: u32) -> bool {
    let end = at + n - 1;
    if *b < at {
        return true;
    }
    if *a > end {
        *a -= n;
        *b -= n;
        return true;
    }
    let keep_before = at.saturating_sub(*a);
    let keep_after = b.saturating_sub(end);
    if keep_before + keep_after == 0 {
        return false;
    }
    *a = (*a).min(at);
    *b = *a + keep_before + keep_after - 1;
    true
}

/// Display width estimate in px (Hangul / CJK = 2 units).
fn text_px(s: &str, fs: f64) -> f64 {
    let units: f64 = s
        .lines()
        .map(|l| l.chars().map(|c| if c.is_ascii() { 1.0 } else { 1.9 }).sum::<f64>())
        .fold(0.0, f64::max);
    units * 7.0 * fs / 11.0 + 14.0
}

fn autofit(sheet: &mut Sheet, cols: &[u32]) {
    for &c in cols {
        let in_merge = |r: u32| sheet.merges.iter().any(|m| m.contains(r, c) && m.c1 != m.c2);
        let w = sheet
            .cells
            .iter()
            .filter(|x| x.c == c && !x.v.is_empty() && !in_merge(x.r))
            .map(|x| {
                let st = x.s.as_ref();
                // Formatted numbers are wider (1200000 -> 1,200,000원); bold text a little.
                let shown = match st.and_then(|s| s.nf.as_deref()) {
                    Some(nf) if nf.contains(',') && x.v.parse::<f64>().is_ok() => format!("{}{}", x.v, ",".repeat(x.v.len() / 3)) + &nf.chars().filter(|c| !c.is_ascii()).collect::<String>(),
                    _ => x.v.clone(),
                };
                let bold = if st.is_some_and(|s| s.b) { 1.08 } else { 1.0 };
                text_px(&shown, st.and_then(|s| s.fs).unwrap_or(model::DEFAULT_FONT_PT)) * bold
            })
            .fold(0.0, f64::max);
        let current = sheet.col_widths.iter().find(|s| s.i == c).map_or(model::DEFAULT_COL_PX, |s| s.px);
        // Widen only: a column already wider (or the default) stays.
        if w <= current {
            continue;
        }
        set_size(&mut sheet.col_widths, c, w.min(480.0).round());
    }
}

fn set_size(v: &mut Vec<Size>, i: u32, px: f64) {
    v.retain(|s| s.i != i);
    v.push(Size { i, px });
    v.sort_by_key(|s| s.i);
}

// ---------- sheets ----------

fn sheet_index(wb: &Workbook, v: Option<&Value>, default: usize) -> R<usize> {
    match v {
        None | Some(Value::Null) => Ok(default.min(wb.sheets.len().saturating_sub(1))),
        Some(Value::Number(n)) => {
            let i = n.as_u64().filter(|&n| n >= 1).ok_or("sheet 번호는 1부터입니다.")? as usize - 1;
            if i < wb.sheets.len() { Ok(i) } else { Err(format!("시트 {}번이 없습니다 (시트 {}개).", i + 1, wb.sheets.len())) }
        }
        Some(Value::String(s)) => wb
            .sheets
            .iter()
            .position(|x| x.name == *s)
            .or_else(|| wb.sheets.iter().position(|x| x.name.eq_ignore_ascii_case(s)))
            .ok_or_else(|| {
                format!("시트를 찾을 수 없습니다: {s} (있는 시트: {})", wb.sheets.iter().map(|x| x.name.as_str()).collect::<Vec<_>>().join(", "))
            }),
        _ => Err("sheet는 이름 또는 1부터의 번호입니다.".into()),
    }
}

fn names(wb: &Workbook) -> Vec<String> {
    wb.sheets.iter().map(|s| s.name.clone()).collect()
}

// ---------- images ----------

fn new_image_id(wb: &Workbook) -> String {
    let used: Vec<&str> = wb.sheets.iter().flat_map(|s| s.images.iter().map(|i| i.id.as_str())).collect();
    (1..).map(|n| format!("img{n}")).find(|id| !used.contains(&id.as_str())).unwrap()
}

/// Picture from a file path or base64 data, sized to `width` / `height` px (aspect kept when one is given).
fn make_image(o: &Map<String, Value>, base: Option<&Path>, id: String, r: u32, c: u32) -> R<Image> {
    let bytes = if let Some(p) = o.get("path").and_then(|v| v.as_str()) {
        let mut path = std::path::PathBuf::from(p);
        if path.is_relative()
            && let Some(b) = base
        {
            path = b.join(path);
        }
        std::fs::read(&path).map_err(|e| format!("이미지를 읽을 수 없습니다: {} ({e})", path.display()))?
    } else if let Some(d) = o.get("data").and_then(|v| v.as_str()) {
        b64::decode(d).ok_or("data가 base64가 아닙니다.")?
    } else {
        return Err("image에는 path 또는 data(base64)가 필요합니다.".into());
    };
    if b64::image_kind(&bytes).is_none() {
        return Err("PNG, JPEG, GIF, BMP 이미지만 넣을 수 있습니다.".into());
    }
    let (pw, ph) = b64::image_size(&bytes).ok_or("이미지 크기를 알 수 없습니다.")?;
    let density = b64::png_density(&bytes);
    let (nw, nh) = (f64::from(pw) / density, f64::from(ph) / density);
    let (w, h) = match (o.get("width").and_then(|v| v.as_f64()), o.get("height").and_then(|v| v.as_f64())) {
        (Some(w), Some(h)) => (w, h),
        (Some(w), None) => (w, w * nh / nw),
        (None, Some(h)) => (h * nw / nh, h),
        // Default: natural size, at most 800 px wide.
        (None, None) => {
            let k = (800.0 / nw).min(1.0);
            (nw * k, nh * k)
        }
    };
    Ok(Image {
        id,
        r,
        c,
        dx: o.get("dx").and_then(|v| v.as_f64()).unwrap_or(0.0),
        dy: o.get("dy").and_then(|v| v.as_f64()).unwrap_or(0.0),
        w: w.round().max(1.0),
        h: h.round().max(1.0),
        data: b64::encode(&bytes),
        name: o.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string(),
    })
}

// ---------- apply ----------

/// Apply `ops` in order. On error nothing should be saved by the caller (the workbook may be
/// partly changed). `base` resolves relative image paths.
pub fn apply(wb: &mut Workbook, default_sheet: usize, ops: &[Value], base: Option<&Path>) -> R<Outcome> {
    if wb.sheets.is_empty() {
        wb.sheets.push(Sheet::new("Sheet1"));
    }
    let mut cur = default_sheet.min(wb.sheets.len() - 1);
    let mut log = vec![];
    for (n, op) in ops.iter().enumerate() {
        let o = op.as_object().ok_or_else(|| format!("ops[{n}]: 객체가 아닙니다."))?;
        let name = o.get("op").and_then(|v| v.as_str()).ok_or_else(|| format!("ops[{n}]: \"op\"가 없습니다."))?;
        let msg = apply_one(wb, &mut cur, name, o, base).map_err(|e| format!("ops[{n}] {name}: {e}"))?;
        if !msg.is_empty() {
            log.push(msg);
        }
    }
    for s in &mut wb.sheets {
        tidy(s);
    }
    Ok(Outcome { sheet: cur, log })
}

fn req<'a>(o: &'a Map<String, Value>, k: &str) -> R<&'a Value> {
    o.get(k).ok_or_else(|| format!("\"{k}\"가 필요합니다."))
}

fn req_str<'a>(o: &'a Map<String, Value>, k: &str) -> R<&'a str> {
    req(o, k)?.as_str().ok_or_else(|| format!("\"{k}\"는 문자열입니다."))
}

fn apply_one(wb: &mut Workbook, cur: &mut usize, op: &str, o: &Map<String, Value>, base: Option<&Path>) -> R<String> {
    // Sheet-level ops first.
    match op {
        "add_sheet" => {
            let want = o.get("name").and_then(|v| v.as_str()).unwrap_or("Sheet");
            let name = model::clean_sheet_name(want, &names(wb));
            let at = o.get("index").and_then(|v| v.as_u64()).map(|i| (i as usize).saturating_sub(1)).unwrap_or(wb.sheets.len()).min(wb.sheets.len());
            wb.sheets.insert(at, Sheet::new(name.clone()));
            *cur = at;
            return Ok(format!("시트 추가: {name}"));
        }
        "copy_sheet" => {
            let from = sheet_index(wb, o.get("sheet"), *cur)?;
            let mut s = wb.sheets[from].clone();
            let want = o.get("name").and_then(|v| v.as_str()).map(String::from).unwrap_or(format!("{} (2)", s.name));
            s.name = model::clean_sheet_name(&want, &names(wb));
            let name = s.name.clone();
            wb.sheets.insert(from + 1, s);
            *cur = from + 1;
            return Ok(format!("시트 복사: {name}"));
        }
        "rename_sheet" => {
            let i = sheet_index(wb, o.get("sheet"), *cur)?;
            let others: Vec<String> = wb.sheets.iter().enumerate().filter(|(j, _)| *j != i).map(|(_, s)| s.name.clone()).collect();
            wb.sheets[i].name = model::clean_sheet_name(req_str(o, "name")?, &others);
            *cur = i;
            return Ok(String::new());
        }
        "delete_sheet" => {
            let i = sheet_index(wb, o.get("sheet"), *cur)?;
            if wb.sheets.len() == 1 {
                return Err("마지막 시트는 지울 수 없습니다.".into());
            }
            let s = wb.sheets.remove(i);
            *cur = (*cur).min(wb.sheets.len() - 1);
            return Ok(format!("시트 삭제: {}", s.name));
        }
        "select_sheet" => {
            *cur = sheet_index(wb, Some(req(o, "sheet")?), *cur)?;
            return Ok(String::new());
        }
        _ => {}
    }

    if matches!(op, "box" | "line" | "rack") {
        let si = sheet_index(wb, o.get("sheet"), *cur)?;
        *cur = si;
        let source = match o.get("source") {
            Some(Value::Object(src)) if op == "rack" => {
                let from = sheet_index(wb, src.get("sheet"), si)?;
                let sh = &wb.sheets[from];
                let m = match src.get("range").and_then(|v| v.as_str()) {
                    Some(r) => range_ref(r, sh)?,
                    None => Range { r1: 0, c1: 0, r2: sh.used_rows().max(1) - 1, c2: sh.used_cols().max(1) - 1 },
                };
                let mut grid = vec![vec![String::new(); (m.c2 - m.c1 + 1) as usize]; (m.r2 - m.r1 + 1) as usize];
                for c in sh.cells.iter().filter(|c| m.contains(c.r, c.c)) {
                    grid[(c.r - m.r1) as usize][(c.c - m.c1) as usize] = c.v.clone();
                }
                // Header row = first row with text (titles above the table are skipped).
                let start = grid.iter().position(|r| r.iter().filter(|v| !v.is_empty()).count() >= 3).unwrap_or(0);
                Some(grid.split_off(start))
            }
            _ => None,
        };
        let (ops, msg) = crate::draw::expand(op, o, source)?;
        for x in &ops {
            let xo = x.as_object().ok_or("내부 오류: op")?;
            let name = xo.get("op").and_then(|v| v.as_str()).unwrap_or("");
            apply_one(wb, cur, name, xo, base)?;
        }
        return Ok(msg);
    }

    let si = sheet_index(wb, o.get("sheet"), *cur)?;
    *cur = si;
    let new_id = if op == "image" { new_image_id(wb) } else { String::new() };
    let sheet = &mut wb.sheets[si];
    match op {
        "set" => {
            let (r0, c0) = cell_ref(req_str(o, "at")?)?;
            let rows = match req(o, "values")? {
                Value::Array(a) if a.iter().all(|x| x.is_array()) => a.clone(),
                Value::Array(a) => vec![Value::Array(a.clone())], // one row
                v => vec![Value::Array(vec![v.clone()])],         // one value
            };
            let h = rows.len() as u32;
            let w = rows.iter().map(|r| r.as_array().map_or(0, |a| a.len())).max().unwrap_or(0) as u32;
            {
                let mut cells = Cells::new(sheet);
                for (i, row) in rows.iter().enumerate() {
                    for (j, v) in row.as_array().into_iter().flatten().enumerate() {
                        let Some(text) = value_text(v) else { continue };
                        let cell = cells.get(r0 + i as u32, c0 + j as u32);
                        if text.contains('\n') {
                            cell.s.get_or_insert_with(Style::default).wrap = true;
                        }
                        cell.v = text;
                    }
                }
            }
            if let (Some(Value::Object(p)), true) = (o.get("style"), h > 0 && w > 0) {
                style_range(sheet, Range { r1: r0, c1: c0, r2: r0 + h - 1, c2: c0 + w - 1 }, p)?;
            }
            Ok(String::new())
        }
        "table" => {
            let (r0, c0) = cell_ref(req_str(o, "at")?)?;
            let rows = req(o, "rows")?.as_array().ok_or("rows는 2차원 배열입니다.")?;
            let h = rows.len() as u32;
            let w = rows.iter().map(|r| r.as_array().map_or(0, |a| a.len())).max().unwrap_or(0) as u32;
            if h == 0 || w == 0 {
                return Err("rows가 비어 있습니다.".into());
            }
            {
                let mut cells = Cells::new(sheet);
                for (i, row) in rows.iter().enumerate() {
                    for (j, v) in row.as_array().into_iter().flatten().enumerate() {
                        if let Some(t) = value_text(v) {
                            cells.get(r0 + i as u32, c0 + j as u32).v = t;
                        }
                    }
                }
            }
            let all = Range { r1: r0, c1: c0, r2: r0 + h - 1, c2: c0 + w - 1 };
            let header = o.get("header").and_then(|v| v.as_bool()).unwrap_or(true);
            let border = o.get("border").cloned().unwrap_or(json!("all"));
            let mut body = Map::new();
            body.insert("border".into(), border);
            style_range(sheet, all, &body)?;
            if header {
                let mut hs: Map<String, Value> = json!({"b": true, "bg": "#D9E1F2", "align": "center"}).as_object().unwrap().clone();
                if let Some(Value::Object(x)) = o.get("headerStyle") {
                    hs.extend(x.clone());
                }
                style_range(sheet, Range { r2: r0, ..all }, &hs)?;
            }
            if let Some(Value::Object(fmts)) = o.get("formats") {
                // {"금액": "#,##0"} (header text, checked first: a header like "No" is also a
                // column name) or {"C": "#,##0"} (column letter inside the table).
                for (k, v) in fmts {
                    let by_header = rows.first().and_then(|r| r.as_array()).and_then(|r| r.iter().position(|h| value_text(h).as_deref() == Some(k.as_str())));
                    let col = by_header.map(|p| c0 + p as u32).or_else(|| col_index(k).filter(|c| (all.c1..=all.c2).contains(c)));
                    let Some(c) = col else { return Err(format!("formats: 표의 머리글이나 표 안의 열 문자가 아닙니다: {k}")) };
                    let mut p = Map::new();
                    p.insert("format".into(), v.clone());
                    let r1 = if header { r0 + 1 } else { r0 };
                    if r1 <= all.r2 {
                        style_range(sheet, Range { r1, c1: c, r2: all.r2, c2: c }, &p)?;
                    }
                }
            }
            if o.get("autofit").and_then(|v| v.as_bool()).unwrap_or(true) {
                autofit(sheet, &(all.c1..=all.c2).collect::<Vec<_>>());
            }
            Ok(format!("표 {} ({}행 × {}열)", range_text(&all), h, w))
        }
        "graph_paper" => {
            // Square cells over the range's columns and rows; "lines" adds light borders on
            // sides that have none, so the grid also prints.
            let m = range_ref(req_str(o, "range")?, sheet)?;
            let px = o.get("size").and_then(|v| v.as_f64()).unwrap_or(20.0).clamp(4.0, 200.0).round();
            if (m.c2 - m.c1) > 2000 || (m.r2 - m.r1) > 20000 {
                return Err(format!("범위가 너무 큽니다: {}", range_text(&m)));
            }
            for c in m.c1..=m.c2 {
                set_size(&mut sheet.col_widths, c, px);
            }
            for r in m.r1..=m.r2 {
                set_size(&mut sheet.row_heights, r, px);
            }
            if o.get("lines").and_then(|v| v.as_bool()).unwrap_or(false) {
                let merges = sheet.merges.clone();
                let mut cells = Cells::new(sheet);
                let line = || Some(Border { s: "thin".into(), c: Some("#D9D9D9".into()) });
                for r in m.r1..=m.r2 {
                    for c in m.c1..=m.c2 {
                        if merges.iter().any(|x| x.contains(r, c) && (x.r1 != r || x.c1 != c)) {
                            continue;
                        }
                        let st = cells.get(r, c).s.get_or_insert_with(Style::default);
                        for side in [&mut st.bt, &mut st.bb, &mut st.bl, &mut st.br] {
                            if side.is_none() {
                                *side = line();
                            }
                        }
                    }
                }
            }
            Ok(format!("모눈종이 {} ({}px 칸)", range_text(&m), px))
        }
        "style" => {
            let m = range_ref(req_str(o, "range")?, sheet)?;
            let p = req(o, "style")?.as_object().ok_or("style은 객체입니다.")?;
            style_range(sheet, m, p)?;
            Ok(String::new())
        }
        "merge" => {
            let m = range_ref(req_str(o, "range")?, sheet)?;
            if m.r1 == m.r2 && m.c1 == m.c2 {
                return Ok(String::new());
            }
            sheet.merges.retain(|x| !(x.r1 <= m.r2 && m.r1 <= x.r2 && x.c1 <= m.c2 && m.c1 <= x.c2));
            // Keep the top-left value (like Excel); other values in the area are dropped.
            sheet.cells.retain(|c| !m.contains(c.r, c.c) || (c.r == m.r1 && c.c == m.c1) || c.v.is_empty());
            sheet.merges.push(m);
            Ok(String::new())
        }
        "unmerge" => {
            let m = range_ref(req_str(o, "range")?, sheet)?;
            sheet.merges.retain(|x| !(x.r1 <= m.r2 && m.r1 <= x.r2 && x.c1 <= m.c2 && m.c1 <= x.c2));
            Ok(String::new())
        }
        "width" => {
            let cols = cols_of(req(o, "cols")?)?;
            match req(o, "px")? {
                Value::String(s) if s == "auto" => autofit(sheet, &cols),
                v => {
                    let px = v.as_f64().ok_or("px는 숫자 또는 \"auto\"입니다.")?.clamp(0.0, 2000.0);
                    for c in cols {
                        set_size(&mut sheet.col_widths, c, px);
                    }
                }
            }
            Ok(String::new())
        }
        "height" => {
            let px = req(o, "px")?.as_f64().ok_or("px는 숫자입니다.")?.clamp(0.0, 1000.0);
            for r in rows_of(req(o, "rows")?)? {
                set_size(&mut sheet.row_heights, r, px);
            }
            Ok(String::new())
        }
        "insert_rows" | "delete_rows" => {
            let at = rows_of(req(o, "at")?)?[0];
            let n = o.get("count").and_then(|v| v.as_u64()).unwrap_or(1).clamp(1, 100_000) as u32;
            if op == "insert_rows" { insert_rows(sheet, at, n) } else { delete_rows(sheet, at, n) }
            Ok(String::new())
        }
        "insert_cols" | "delete_cols" => {
            let at = cols_of(req(o, "at")?)?[0];
            let n = o.get("count").and_then(|v| v.as_u64()).unwrap_or(1).clamp(1, 16_384) as u32;
            if op == "insert_cols" { insert_cols(sheet, at, n) } else { delete_cols(sheet, at, n) }
            Ok(String::new())
        }
        "clear" => {
            let m = range_ref(req_str(o, "range")?, sheet)?;
            let what = o.get("what").and_then(|v| v.as_str()).unwrap_or("all");
            for c in sheet.cells.iter_mut().filter(|c| m.contains(c.r, c.c)) {
                match what {
                    "values" => c.v.clear(),
                    "styles" => c.s = None,
                    _ => {
                        c.v.clear();
                        c.s = None;
                    }
                }
            }
            if what == "all" {
                sheet.merges.retain(|x| !(x.r1 >= m.r1 && x.r2 <= m.r2 && x.c1 >= m.c1 && x.c2 <= m.c2));
                sheet.images.retain(|i| !m.contains(i.r, i.c));
            }
            Ok(String::new())
        }
        "replace" => {
            let find = req_str(o, "find")?;
            if find.is_empty() {
                return Err("find가 비어 있습니다.".into());
            }
            let with = o.get("replace").and_then(value_text).unwrap_or_default();
            let m = match o.get("range").and_then(|v| v.as_str()) {
                Some(r) => Some(range_ref(r, sheet)?),
                None => None,
            };
            let mut n = 0;
            for c in sheet.cells.iter_mut().filter(|c| m.is_none_or(|m| m.contains(c.r, c.c))) {
                if c.v.contains(find) {
                    c.v = c.v.replace(find, &with);
                    n += 1;
                }
            }
            Ok(format!("바꾸기 {n}칸"))
        }
        "freeze" => {
            match req(o, "at")? {
                Value::String(s) if s == "none" => (sheet.freeze_rows, sheet.freeze_cols) = (0, 0),
                Value::String(s) => (sheet.freeze_rows, sheet.freeze_cols) = cell_ref(s)?,
                _ => return Err("at은 \"B3\" 또는 \"none\"입니다.".into()),
            }
            Ok(String::new())
        }
        "print" => {
            if let Some(v) = o.get("landscape").and_then(|v| v.as_bool()) {
                sheet.print.landscape = v;
            }
            if let Some(v) = o.get("fitWidth").and_then(|v| v.as_bool()) {
                sheet.print.fit_width = v;
            }
            if let Some(v) = o.get("center").and_then(|v| v.as_bool()) {
                sheet.print.center = v;
            }
            Ok(String::new())
        }
        "image" => {
            let (r, c) = cell_ref(req_str(o, "at")?)?;
            let img = make_image(o, base, new_id, r, c)?;
            let msg = format!("이미지 {} ({}×{}px) at {}{}", img.id, img.w, img.h, model::col_name(c), r + 1);
            sheet.images.push(img);
            Ok(msg)
        }
        "delete_image" => {
            let id = req_str(o, "id")?;
            let before = sheet.images.len();
            sheet.images.retain(|i| i.id != id && i.name != id);
            if before == sheet.images.len() {
                return Err(format!("이미지를 찾을 수 없습니다: {id}"));
            }
            Ok(String::new())
        }
        "move_image" => {
            let id = req_str(o, "id")?;
            let img = sheet.images.iter_mut().find(|i| i.id == id || i.name == id).ok_or_else(|| format!("이미지를 찾을 수 없습니다: {id}"))?;
            if let Some(at) = o.get("at").and_then(|v| v.as_str()) {
                (img.r, img.c) = cell_ref(at)?;
                (img.dx, img.dy) = (0.0, 0.0);
            }
            let k = img.h / img.w.max(1.0);
            if let Some(w) = o.get("width").and_then(|v| v.as_f64()) {
                img.w = w;
                img.h = o.get("height").and_then(|v| v.as_f64()).unwrap_or((w * k).round());
            } else if let Some(h) = o.get("height").and_then(|v| v.as_f64()) {
                img.w = (h / k).round();
                img.h = h;
            }
            Ok(String::new())
        }
        other => Err(format!(
            "알 수 없는 op: {other} (set, table, style, merge, unmerge, width, height, insert_rows, delete_rows, insert_cols, delete_cols, clear, replace, freeze, print, image, move_image, delete_image, add_sheet, copy_sheet, rename_sheet, delete_sheet, select_sheet)"
        )),
    }
}

// ---------- read view ----------

pub struct ViewOpts<'a> {
    pub sheet: Option<&'a Value>,
    pub range: Option<&'a str>,
    pub styles: bool,
    pub max_cells: usize,
}

/// Compact JSON of a workbook for an agent: sheet list, then the chosen sheet's values as rows
/// (A1-anchored), merges, sizes, images (without data) and optionally styles.
pub fn view(wb: &Workbook, default_sheet: usize, o: &ViewOpts) -> R<Value> {
    let si = sheet_index(wb, o.sheet, default_sheet)?;
    let sheet = &wb.sheets[si];
    let used = Range { r1: 0, c1: 0, r2: sheet.used_rows().max(1) - 1, c2: sheet.used_cols().max(1) - 1 };
    let mut m = match o.range {
        Some(r) => range_ref(r, sheet)?,
        None => used,
    };
    let mut truncated = false;
    let width = (m.c2 - m.c1 + 1) as usize;
    let max_rows = (o.max_cells / width.max(1)).max(1);
    if (m.r2 - m.r1 + 1) as usize > max_rows {
        m.r2 = m.r1 + max_rows as u32 - 1;
        truncated = true;
    }
    let by: HashMap<(u32, u32), &Cell> = sheet.cells.iter().map(|c| ((c.r, c.c), c)).collect();
    let mut rows = vec![];
    for r in m.r1..=m.r2 {
        let mut row: Vec<Value> = (m.c1..=m.c2).map(|c| Value::String(by.get(&(r, c)).map(|x| x.v.clone()).unwrap_or_default())).collect();
        while row.last().is_some_and(|v| v.as_str() == Some("")) {
            row.pop();
        }
        rows.push(Value::Array(row));
    }
    while rows.last().is_some_and(|r| r.as_array().is_some_and(|a| a.is_empty())) && rows.len() > 1 {
        rows.pop();
    }
    let inside = |x: &Range| x.r1 <= m.r2 && m.r1 <= x.r2 && x.c1 <= m.c2 && m.c1 <= x.c2;
    let mut out = json!({
        "sheets": wb.sheets.iter().enumerate().map(|(i, s)| json!({
            "index": i + 1,
            "name": s.name,
            "used": if s.cells.is_empty() && s.merges.is_empty() { Value::Null } else {
                Value::String(range_text(&Range { r1: 0, c1: 0, r2: s.used_rows().max(1) - 1, c2: s.used_cols().max(1) - 1 }))
            },
            "images": s.images.len(),
        })).collect::<Vec<_>>(),
        "sheet": sheet.name,
        "range": range_text(&m),
        "rows": rows,
    });
    let obj = out.as_object_mut().unwrap();
    if truncated {
        obj.insert("truncated".into(), json!(format!("행이 많아 {}행까지만 보냈습니다. range로 나머지를 읽으세요.", m.r2 + 1)));
    }
    let merges: Vec<String> = sheet.merges.iter().filter(|x| inside(x)).map(range_text).collect();
    if !merges.is_empty() {
        obj.insert("merges".into(), json!(merges));
    }
    let widths: Map<String, Value> =
        sheet.col_widths.iter().filter(|s| s.i >= m.c1 && s.i <= m.c2).map(|s| (model::col_name(s.i), json!(s.px))).collect();
    if !widths.is_empty() {
        obj.insert("colWidths".into(), Value::Object(widths));
    }
    let heights: Map<String, Value> =
        sheet.row_heights.iter().filter(|s| s.i >= m.r1 && s.i <= m.r2).map(|s| ((s.i + 1).to_string(), json!(s.px))).collect();
    if !heights.is_empty() {
        obj.insert("rowHeights".into(), Value::Object(heights));
    }
    if sheet.freeze_rows > 0 || sheet.freeze_cols > 0 {
        obj.insert("freeze".into(), json!(format!("{}{}", model::col_name(sheet.freeze_cols), sheet.freeze_rows + 1)));
    }
    if !sheet.images.is_empty() {
        obj.insert(
            "images".into(),
            json!(sheet.images.iter().map(|i| json!({"id": i.id, "at": format!("{}{}", model::col_name(i.c), i.r + 1), "w": i.w, "h": i.h, "name": i.name})).collect::<Vec<_>>()),
        );
    }
    if o.styles {
        let mut st = Map::new();
        for c in sheet.cells.iter().filter(|c| m.contains(c.r, c.c)) {
            if let Some(s) = &c.s {
                st.insert(format!("{}{}", model::col_name(c.c), c.r + 1), serde_json::to_value(s).unwrap_or(Value::Null));
            }
        }
        obj.insert("styles".into(), Value::Object(st));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(wb: &mut Workbook, ops: Value) -> Outcome {
        apply(wb, 0, ops.as_array().unwrap(), None).unwrap()
    }

    #[test]
    fn builds_a_form() {
        let mut wb = Workbook { sheets: vec![Sheet::new("S")] };
        run(
            &mut wb,
            json!([
                {"op":"set","at":"A1","values":[["서버 신청서"]],"style":{"b":true,"size":16}},
                {"op":"merge","range":"A1:D1"},
                {"op":"table","at":"A3","rows":[["서버","CPU","금액"],["web01",8,1200000],["db01",16,"2500000"]],"formats":{"금액":"#,##0"}},
                {"op":"style","range":"A1:D1","style":{"align":"center","border":"outline","borderStyle":"medium"}},
                {"op":"width","cols":"D","px":150},
                {"op":"height","rows":1,"px":40},
                {"op":"freeze","at":"A4"},
                {"op":"insert_rows","at":2,"count":1}
            ]),
        );
        let s = &wb.sheets[0];
        let get = |r: u32, c: u32| s.cells.iter().find(|x| x.r == r && x.c == c).unwrap();
        assert_eq!(get(0, 0).v, "서버 신청서");
        assert!(s.used_cols() <= 4, "formats must not reach outside the table");
        assert_eq!(get(0, 0).s.as_ref().unwrap().fs, Some(16.0));
        assert_eq!(s.merges, vec![Range { r1: 0, c1: 0, r2: 0, c2: 3 }]);
        // Table moved down by the inserted row: header at row 4 (index 3).
        assert_eq!(get(3, 0).v, "서버");
        assert!(get(3, 0).s.as_ref().unwrap().b);
        assert_eq!(get(4, 1).v, "8");
        assert_eq!(get(5, 2).s.as_ref().unwrap().nf.as_deref(), Some("#,##0"));
        assert_eq!(get(5, 2).s.as_ref().unwrap().bb.as_ref().unwrap().s, "thin");
        assert_eq!(get(0, 3).s.as_ref().unwrap().br.as_ref().unwrap().s, "medium");
        assert_eq!(s.freeze_rows, 4);
        assert!(s.col_widths.iter().any(|x| x.i == 3 && x.px == 150.0));
        // xlsx round trip keeps it.
        let bytes = crate::xlsx_write::to_bytes(&wb).unwrap();
        let back = crate::xlsx_read::read(std::io::Cursor::new(bytes)).unwrap();
        assert_eq!(back.sheets[0].merges, wb.sheets[0].merges);
    }

    #[test]
    fn formats_prefer_header_over_column_letter() {
        let mut wb = Workbook { sheets: vec![Sheet::new("S")] };
        let rows = json!([["No", "금액"], [1, 1000]]);
        run(&mut wb, json!([{"op":"table","at":"A1","rows":rows,"formats":{"No":"0","B":"#,##0"}}]));
        let s = &wb.sheets[0];
        assert_eq!(s.used_cols(), 2);
        let nf = |c: u32| s.cells.iter().find(|x| x.r == 1 && x.c == c).and_then(|x| x.s.as_ref()).and_then(|st| st.nf.clone());
        assert_eq!(nf(0).as_deref(), Some("0"));
        assert_eq!(nf(1).as_deref(), Some("#,##0"));
        let err = apply(&mut wb, 0, json!([{"op":"table","at":"A5","rows":rows,"formats":{"Z":"0"}}]).as_array().unwrap(), None);
        assert!(err.is_err());
    }

    #[test]
    fn draws_racks_from_a_ledger() {
        let mut wb = Workbook { sheets: vec![Sheet::new("대장")] };
        run(
            &mut wb,
            json!([
                {"op":"set","at":"A1","values":"서버 대장"},
                {"op":"table","at":"A3","rows":[
                    ["랙","위치(U)","호스트명","모델","구분","상태"],
                    ["R1","41-42","web01","R650","서버","운영"],
                    ["R1","1","sw01","C9300","L2 스위치","교체예정"],
                    ["R2","10-15","gpu01","XE9680","GPU 서버","운영"],
                    ["R2","-","ups","APC","UPS","운영"]
                ]},
                {"op":"add_sheet","name":"실장도"},
                {"op":"box","range":"B1:F1","text":"랙 실장도","fill":"#DEEBF7"},
                {"op":"rack","at":"B3","source":{"sheet":"대장"},"units":42}
            ]),
        );
        let s = &wb.sheets[1];
        let text = |r: u32, c: u32| s.cells.iter().find(|x| x.r == r && x.c == c).map(|x| x.v.clone()).unwrap_or_default();
        // Rack header at B3 (row 2), U42 at row 3. web01 spans U42..U41 -> rows 3..4 in column C.
        assert_eq!(text(2, 1), "R1");
        assert_eq!(text(3, 1), "42");
        assert_eq!(text(3, 2), "web01 · R650");
        assert!(s.merges.contains(&Range { r1: 3, c1: 2, r2: 4, c2: 2 }));
        // Status is appended, U1 is the last row (3 + 41 = 44).
        assert_eq!(text(44, 2), "sw01 · C9300 [교체예정]");
        // Second rack three columns to the right; gpu01 U15..U10 -> rows 30..35.
        assert_eq!(text(2, 4), "R2");
        assert!(s.merges.contains(&Range { r1: 30, c1: 5, r2: 35, c2: 5 }));
        // Box merged with its text.
        assert_eq!(text(0, 1), "랙 실장도");
        assert!(s.merges.contains(&Range { r1: 0, c1: 1, r2: 0, c2: 5 }));
        // Drawing again over the same place leaves the same result (cleared first).
        let before = s.clone();
        let out = apply(&mut wb, 1, json!([{"op":"rack","at":"B3","source":{"sheet":"대장"}}]).as_array().unwrap(), None).unwrap();
        assert!(out.log[0].contains("ups(R2)"), "{:?}", out.log);
        assert_eq!(wb.sheets[1].merges.len(), before.merges.len());
    }

    #[test]
    fn graph_paper_squares_and_keeps_borders() {
        let mut wb = Workbook { sheets: vec![Sheet::new("S")] };
        run(&mut wb, json!([
            {"op":"style","range":"B2","style":{"border":"all","borderStyle":"medium"}},
            {"op":"graph_paper","range":"A1:C3","size":18,"lines":true}
        ]));
        let s = &wb.sheets[0];
        assert!(s.col_widths.iter().filter(|w| w.i <= 2).all(|w| w.px == 18.0) && s.col_widths.len() == 3);
        assert!(s.row_heights.iter().all(|h| h.px == 18.0) && s.row_heights.len() == 3);
        let st = |r: u32, c: u32| s.cells.iter().find(|x| x.r == r && x.c == c).unwrap().s.clone().unwrap();
        assert_eq!(st(1, 1).bt.unwrap().s, "medium"); // existing border kept
        assert_eq!(st(0, 0).bb.unwrap().c.as_deref(), Some("#D9D9D9"));
    }

    #[test]
    fn sheets_and_errors() {
        let mut wb = Workbook { sheets: vec![Sheet::new("A")] };
        let out = run(&mut wb, json!([{"op":"add_sheet","name":"B"},{"op":"set","at":"B2","values":"x"}]));
        assert_eq!(out.sheet, 1);
        assert_eq!(wb.sheets[1].cells[0].v, "x");
        let err = apply(&mut wb, 0, json!([{"op":"set","at":"ZZ"}]).as_array().unwrap(), None).err().unwrap();
        assert!(err.contains("ops[0] set"), "{err}");
        let err = apply(&mut wb, 0, json!([{"op":"style","range":"A1","style":{"colour":"red"}}]).as_array().unwrap(), None).err().unwrap();
        assert!(err.contains("알 수 없는 스타일 키"), "{err}");
    }

    #[test]
    fn view_is_compact() {
        let mut wb = Workbook { sheets: vec![Sheet::new("S")] };
        run(&mut wb, json!([{"op":"table","at":"B2","rows":[["a","b"],["1","2"]]},{"op":"merge","range":"B5:C5"}]));
        let v = view(&wb, 0, &ViewOpts { sheet: None, range: None, styles: false, max_cells: 1000 }).unwrap();
        assert_eq!(v["range"], "A1:C5");
        assert_eq!(v["rows"][1], json!(["", "a", "b"]));
        assert_eq!(v["merges"], json!(["B5:C5"]));
        let v = view(&wb, 0, &ViewOpts { sheet: None, range: Some("B2:C3"), styles: true, max_cells: 1000 }).unwrap();
        assert_eq!(v["rows"], json!([["a", "b"], ["1", "2"]]));
        assert!(v["styles"]["B2"]["b"].as_bool().unwrap());
    }

    #[test]
    fn delete_rows_shrinks_merges() {
        let mut wb = Workbook { sheets: vec![Sheet::new("S")] };
        run(&mut wb, json!([{"op":"merge","range":"A2:A6"},{"op":"delete_rows","at":3,"count":2}]));
        assert_eq!(wb.sheets[0].merges, vec![Range { r1: 1, c1: 0, r2: 3, c2: 0 }]);
    }
}
