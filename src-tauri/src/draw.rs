//! Drawing ops built from cells: `box`, `line` and `rack` (rack elevation).
//!
//! Each op expands into plain sheet ops (set / merge / style / width / height / clear), so
//! drawings are ordinary cells: they survive xlsx export, can be edited by hand, and are undone
//! like any other edit. `sheet_ops::apply` calls [`expand`] and applies the result.

use std::collections::BTreeMap;

use serde_json::{Map, Value, json};

use crate::model::col_name;
use crate::sheet_ops::{cell_ref, value_text};

type R<T> = Result<T, String>;

const INK: &str = "#262626";

fn a1(r: u32, c: u32) -> String {
    format!("{}{}", col_name(c), r + 1)
}

fn rng(r1: u32, c1: u32, r2: u32, c2: u32) -> String {
    if r1 == r2 && c1 == c2 { a1(r1, c1) } else { format!("{}:{}", a1(r1, c1), a1(r2, c2)) }
}

fn s<'a>(o: &'a Map<String, Value>, k: &str) -> Option<&'a str> {
    o.get(k).and_then(|v| v.as_str())
}

fn line_style(v: Option<&str>, default: &str) -> R<String> {
    let st = v.unwrap_or(default);
    if ["thin", "medium", "thick", "dashed", "dotted", "double", "hair", "none"].contains(&st) {
        Ok(st.to_string())
    } else {
        Err(format!("선 모양은 thin|medium|thick|dashed|dotted|double|none: {st}"))
    }
}

/// Expand a drawing op into plain ops. `source` holds the rows of `rack`'s source range
/// (first row = headers), read by the caller from the workbook.
pub fn expand(op: &str, o: &Map<String, Value>, source: Option<Vec<Vec<String>>>) -> R<(Vec<Value>, String)> {
    match op {
        "box" => boxed(o).map(|v| (v, String::new())),
        "line" => line(o).map(|v| (v, String::new())),
        "rack" => rack(o, source),
        _ => Err(format!("알 수 없는 그리기 op: {op}")),
    }
}

// ---------- box ----------

/// `{"op":"box","range":"B3:H5","text":"fw-01\n방화벽","fill":"#FF8F8F","color":"#000000",
///   "bold":true,"size":9,"line":"medium","lineColor":"#262626","align":"center","style":{..}}`
fn boxed(o: &Map<String, Value>) -> R<Vec<Value>> {
    let range = s(o, "range").ok_or("\"range\"가 필요합니다 (예: B3:H5).")?;
    let (a, b) = range.split_once(':').unwrap_or((range, range));
    let (r1, c1) = cell_ref(a)?;
    let (r2, c2) = cell_ref(b)?;
    let (r1, r2, c1, c2) = (r1.min(r2), r1.max(r2), c1.min(c2), c1.max(c2));
    let area = rng(r1, c1, r2, c2);
    let mut st = Map::new();
    st.insert("bold".into(), o.get("bold").cloned().unwrap_or(json!(true)));
    st.insert("size".into(), o.get("size").cloned().unwrap_or(json!(9)));
    st.insert("wrap".into(), json!(true));
    st.insert("align".into(), o.get("align").cloned().unwrap_or(json!("center")));
    st.insert("valign".into(), o.get("valign").cloned().unwrap_or(json!("middle")));
    if let Some(v) = o.get("fill").or_else(|| o.get("bg")) {
        st.insert("bg".into(), v.clone());
    }
    if let Some(v) = o.get("color") {
        st.insert("color".into(), v.clone());
    }
    let ls = line_style(s(o, "line"), "medium")?;
    if ls != "none" {
        st.insert("border".into(), json!("outline"));
        st.insert("borderStyle".into(), json!(ls));
        st.insert("borderColor".into(), json!(s(o, "lineColor").unwrap_or(INK)));
    }
    if let Some(Value::Object(extra)) = o.get("style") {
        st.extend(extra.clone());
    }
    let mut ops = vec![json!({"op": "unmerge", "range": area})];
    if let Some(t) = o.get("text").and_then(value_text) {
        ops.push(json!({"op": "set", "at": a1(r1, c1), "values": t}));
    }
    if r1 != r2 || c1 != c2 {
        ops.push(json!({"op": "merge", "range": area}));
    }
    ops.push(json!({"op": "style", "range": area, "style": st}));
    Ok(ops)
}

// ---------- line ----------

/// Lines run on cell edges. A point `F9` is the **bottom-left corner** of cell F9, so a line
/// leaving the bottom of a box in rows 7–9 starts at row 9, and one ending on top of a box that
/// starts in row 13 ends at row 12. Vertical segments use the left edge of the column,
/// horizontal ones the bottom edge of the row.
///
/// `{"op":"line","path":["F9","F12","M12"],"style":"medium","color":"#262626"}` or
/// `{"op":"line","from":"F9","to":"M12"}` (not aligned: down first, then across).
fn line(o: &Map<String, Value>) -> R<Vec<Value>> {
    let mut pts: Vec<(u32, u32)> = vec![];
    if let Some(Value::Array(p)) = o.get("path") {
        for v in p {
            pts.push(cell_ref(v.as_str().ok_or("path는 셀 주소 배열입니다.")?)?);
        }
    } else {
        let a = cell_ref(s(o, "from").ok_or("\"path\" 또는 \"from\"/\"to\"가 필요합니다.")?)?;
        let b = cell_ref(s(o, "to").ok_or("\"to\"가 필요합니다.")?)?;
        pts.push(a);
        if a.0 != b.0 && a.1 != b.1 {
            pts.push((b.0, a.1));
        }
        pts.push(b);
    }
    if pts.len() < 2 {
        return Err("점이 두 개 이상 필요합니다.".into());
    }
    let st = line_style(s(o, "style"), "medium")?;
    if st == "none" {
        return Err("선을 지우려면 style op의 \"border\":\"none\"을 쓰세요.".into());
    }
    let color = s(o, "color").unwrap_or(INK);
    let mut ops = vec![];
    for w in pts.windows(2) {
        let ((ra, ca), (rb, cb)) = (w[0], w[1]);
        let (style, range) = if ca == cb && ra != rb {
            // Vertical: from the bottom of row min to the bottom of row max -> rows min+1..=max.
            ("left", rng(ra.min(rb) + 1, ca, ra.max(rb), ca))
        } else if ra == rb && ca != cb {
            // Horizontal: from the left of col min to the left of col max -> cols min..max-1.
            ("bottom", rng(ra, ca.min(cb), ra, ca.max(cb) - 1))
        } else if ra == rb {
            continue;
        } else {
            return Err(format!("path의 이웃한 두 점은 같은 행이나 같은 열이어야 합니다: {} → {}", a1(ra, ca), a1(rb, cb)));
        };
        ops.push(json!({"op": "style", "range": range, "style": {"border": style, "borderStyle": st, "borderColor": color}}));
    }
    Ok(ops)
}

// ---------- rack ----------

/// Default fill by device type keyword.
fn type_color(t: &str) -> &'static str {
    let t = t.to_lowercase();
    let has = |ks: &[&str]| ks.iter().any(|k| t.contains(k));
    if has(&["gpu"]) {
        "#C5A3DE"
    } else if has(&["db", "데이터베이스"]) {
        "#A9D18E"
    } else if has(&["스토리지", "storage", "nas", "san"]) {
        "#FFD966"
    } else if has(&["스위치", "switch", "라우터", "router", "l2", "l3", "네트워크"]) {
        "#F4B183"
    } else if has(&["방화벽", "보안", "firewall", "waf", "ips", "utm"]) {
        "#FF8F8F"
    } else if has(&["ups", "전원", "pdu", "power"]) {
        "#BFBFBF"
    } else if has(&["패치", "patch", "케이블"]) {
        "#E7E6E6"
    } else {
        "#9DC3E6"
    }
}

/// Text colour for a status that needs attention; None for normal states.
fn status_color(st: &str) -> Option<&'static str> {
    let l = st.trim().to_lowercase();
    if ["", "운영", "정상", "사용", "사용중", "가동", "가동중", "active", "running", "ok", "online", "normal"].contains(&l.as_str()) {
        return None;
    }
    Some(if l.contains("점검") || l.contains("maint") || l.contains("대기") {
        "#BF8F00"
    } else if l.contains("폐기") || l.contains("retire") || l.contains("미사용") {
        "#595959"
    } else {
        "#C00000"
    })
}

/// "web01 · R650 [교체예정]"
fn label_of(d: &Dev) -> String {
    let mut t = if d.detail.is_empty() { d.name.clone() } else { format!("{} · {}", d.name, d.detail) };
    if status_color(&d.status).is_some() {
        t.push_str(&format!(" [{}]", d.status));
    }
    t
}

/// Rough text width in px (CJK full width, Latin ~0.58em), bold-ish for safety.
fn text_px(t: &str, pt: f64) -> f64 {
    let em = pt * 96.0 / 72.0;
    t.chars().map(|c| if c as u32 >= 0x1100 { em } else if c == ' ' { em * 0.3 } else { em * 0.6 }).sum()
}

#[derive(Clone, Debug)]
struct Dev {
    rack: String,
    top: u32,
    bottom: u32,
    name: String,
    detail: String,
    kind: String,
    status: String,
    color: Option<String>,
}

/// "38-39", "42", 38, "U38~U39" -> (top, bottom)
fn parse_u(v: &str) -> Option<(u32, u32)> {
    let nums: Vec<u32> = v.split(|c: char| !c.is_ascii_digit()).filter(|x| !x.is_empty()).filter_map(|x| x.parse().ok()).collect();
    match nums.as_slice() {
        [a] if *a > 0 => Some((*a, *a)),
        [a, b, ..] if *a > 0 && *b > 0 => Some(((*a).max(*b), (*a).min(*b))),
        _ => None,
    }
}

const COLS: [(&str, &[&str]); 6] = [
    ("rack", &["랙", "rack", "랙번호", "랙 번호"]),
    ("u", &["위치(u)", "u", "위치", "u위치", "u 위치", "unit", "units"]),
    ("name", &["호스트명", "장비명", "hostname", "host", "name", "이름"]),
    ("detail", &["모델", "model", "모델명"]),
    ("type", &["구분", "유형", "종류", "type"]),
    ("status", &["상태", "status"]),
];

fn devices_from_rows(rows: &[Vec<String>], o: &Map<String, Value>) -> R<Vec<(Option<Dev>, String)>> {
    let header: Vec<String> = rows.first().cloned().unwrap_or_default();
    let norm = |x: &str| x.trim().to_lowercase();
    let custom = o.get("columns").and_then(|v| v.as_object());
    let mut idx: BTreeMap<&str, Option<usize>> = BTreeMap::new();
    for (key, names) in COLS {
        let want: Vec<String> = match custom.and_then(|m| m.get(key)).and_then(|v| v.as_str()) {
            Some(x) => vec![norm(x)],
            None => names.iter().map(|x| x.to_string()).collect(),
        };
        idx.insert(key, header.iter().position(|h| want.contains(&norm(h))));
    }
    for k in ["rack", "u", "name"] {
        if idx[k].is_none() {
            return Err(format!(
                "원본 머리글에서 '{}' 열을 찾지 못했습니다. columns로 지정하세요 (예: {{\"{k}\":\"{}\"}}). 머리글: {}",
                k,
                COLS.iter().find(|(x, _)| *x == k).map(|(_, n)| n[0]).unwrap_or(k),
                header.join(", ")
            ));
        }
    }
    let get = |row: &Vec<String>, k: &str| idx[k].and_then(|i| row.get(i)).cloned().unwrap_or_default().trim().to_string();
    let mut out = vec![];
    for row in rows.iter().skip(1) {
        let (rack, u, name) = (get(row, "rack"), get(row, "u"), get(row, "name"));
        if rack.is_empty() && name.is_empty() {
            continue;
        }
        let label = format!("{name}({rack})");
        out.push((
            parse_u(&u).map(|(top, bottom)| Dev {
                rack,
                top,
                bottom,
                name,
                detail: get(row, "detail"),
                kind: get(row, "type"),
                status: get(row, "status"),
                color: None,
            }),
            label,
        ));
    }
    Ok(out)
}

fn devices_from_json(list: &[Value]) -> R<Vec<(Option<Dev>, String)>> {
    let mut out = vec![];
    for (i, v) in list.iter().enumerate() {
        let o = v.as_object().ok_or_else(|| format!("devices[{i}]는 객체입니다."))?;
        let g = |k: &str| o.get(k).and_then(value_text).unwrap_or_default();
        let (rack, name) = (g("rack"), g("name"));
        if rack.is_empty() {
            return Err(format!("devices[{i}]: rack이 필요합니다."));
        }
        let label = format!("{name}({rack})");
        out.push((
            parse_u(&g("u")).map(|(top, bottom)| Dev {
                rack,
                top,
                bottom,
                name,
                detail: g("detail"),
                kind: g("type"),
                status: g("status"),
                color: o.get("color").and_then(|v| v.as_str()).map(String::from),
            }),
            label,
        ));
    }
    Ok(out)
}

/// Rack elevation(s), front view, U numbers from the top.
///
/// `{"op":"rack","at":"B4",
///   "source":{"sheet":"장비 대장","range":"A4:Q40"},   // header row first; or "devices":[...]
///   "columns":{"rack":"랙","u":"위치(U)","name":"호스트명","detail":"모델","type":"구분","status":"상태"},
///   "racks":["A-01","A-02"], "titles":{"A-01":"WEB / WAS"}, "units":42, "perRow":4,
///   "uHeight":15, "width":150, "legend":true, "colors":{"서버":"#9DC3E6"}, "clear":true}`
fn rack(o: &Map<String, Value>, source: Option<Vec<Vec<String>>>) -> R<(Vec<Value>, String)> {
    let (r0, c0) = cell_ref(s(o, "at").unwrap_or("B4"))?;
    let units = o.get("units").and_then(|v| v.as_u64()).unwrap_or(42).clamp(1, 60) as u32;
    let per_row = o.get("perRow").and_then(|v| v.as_u64()).unwrap_or(4).clamp(1, 20) as u32;
    let u_h = o.get("uHeight").and_then(|v| v.as_f64()).unwrap_or(15.0).clamp(8.0, 60.0);
    let fixed_width = o.get("width").and_then(|v| v.as_f64()).map(|w| w.clamp(60.0, 600.0));
    let colors = o.get("colors").and_then(|v| v.as_object());
    let titles = o.get("titles").and_then(|v| v.as_object());

    let all = match (o.get("devices"), source) {
        (Some(Value::Array(list)), _) => devices_from_json(list)?,
        (_, Some(rows)) => devices_from_rows(&rows, o)?,
        _ => return Err("\"source\"(장비 목록 범위) 또는 \"devices\"가 필요합니다.".into()),
    };
    let mut skipped: Vec<String> = all.iter().filter(|(d, _)| d.is_none()).map(|(_, l)| l.clone()).collect();
    let devs: Vec<Dev> = all.into_iter().filter_map(|(d, _)| d).collect();
    let racks: Vec<String> = match o.get("racks") {
        Some(Value::Array(v)) => v.iter().filter_map(value_text).collect(),
        _ => {
            let mut v: Vec<String> = devs.iter().map(|d| d.rack.clone()).collect();
            v.sort();
            v.dedup();
            v
        }
    };
    if racks.is_empty() {
        return Err("그릴 랙이 없습니다 (U 위치가 있는 장비가 없음).".into());
    }

    // Rack width: given, or wide enough for the longest label (8pt) within 150..320px.
    let width = fixed_width.unwrap_or_else(|| {
        let longest = devs.iter().filter(|d| racks.contains(&d.rack)).map(|d| text_px(&label_of(d), 8.0)).fold(0.0, f64::max);
        (longest + 14.0).clamp(150.0, 320.0).ceil()
    });
    let block_h = 1 + units + 2; // header + units + 2 gap rows
    let blocks = (racks.len() as u32).div_ceil(per_row);
    let legend_c = c0 + per_row.min(racks.len() as u32) * 3;
    let last_r = r0 + (blocks - 1) * block_h + units; // U1 row of the last block
    let mut ops = vec![];
    if o.get("clear").and_then(|v| v.as_bool()).unwrap_or(true) {
        let area = rng(r0, c0, last_r, legend_c);
        ops.push(json!({"op": "unmerge", "range": area}));
        ops.push(json!({"op": "clear", "range": area}));
    }

    let mut drawn = 0;
    let mut used_types: Vec<String> = vec![];
    let mut warn: Vec<String> = vec![];
    for (i, name) in racks.iter().enumerate() {
        let (b, p) = (i as u32 / per_row, i as u32 % per_row);
        let hr = r0 + b * block_h;
        let (first, last) = (hr + 1, hr + units);
        let (uc, bc) = (c0 + p * 3, c0 + p * 3 + 1);
        let title = titles.and_then(|t| t.get(name)).and_then(value_text);
        let head = match &title {
            Some(t) if !t.is_empty() => format!("{name}\n{t}"),
            _ => name.clone(),
        };
        ops.extend([
            json!({"op": "width", "cols": col_name(uc), "px": 24}),
            json!({"op": "width", "cols": col_name(bc), "px": width}),
            json!({"op": "width", "cols": col_name(bc + 1), "px": 22}),
            json!({"op": "height", "rows": hr + 1, "px": if title.is_some() { 34 } else { 24 }}),
            json!({"op": "height", "rows": format!("{}:{}", first + 1, last + 1), "px": u_h}),
            json!({"op": "set", "at": a1(hr, uc), "values": head}),
            json!({"op": "merge", "range": rng(hr, uc, hr, bc)}),
            json!({"op": "style", "range": rng(hr, uc, hr, bc), "style": {"bg": INK, "color": "#FFFFFF", "b": true, "align": "center", "valign": "middle", "wrap": true, "size": 10}}),
            json!({"op": "set", "at": a1(first, uc), "values": (1..=units).rev().map(|u| json!([u])).collect::<Vec<_>>(),
                   "style": {"size": 7, "color": "#7F7F7F", "align": "center", "valign": "middle", "bg": "#D9D9D9"}}),
            json!({"op": "style", "range": rng(first, bc, last, bc), "style": {"bg": "#F7F7F7", "border": "all", "borderStyle": "thin", "borderColor": "#D0D0D0"}}),
        ]);
        let mut taken: Vec<(u32, u32, &str)> = vec![];
        for d in devs.iter().filter(|d| &d.rack == name) {
            if d.top > units {
                warn.push(format!("{}: U{}가 {}U 랙을 넘음", d.name, d.top, units));
                continue;
            }
            if let Some((_, _, other)) = taken.iter().find(|(t, bt, _)| d.top >= *bt && d.bottom <= *t) {
                warn.push(format!("{}와 {} U 위치 겹침", d.name, other));
            }
            taken.push((d.top, d.bottom, &d.name));
            let (ra, rb) = (first + units - d.top, first + units - d.bottom);
            let fill = d
                .color
                .clone()
                .or_else(|| colors.and_then(|c| c.get(&d.kind)).and_then(|v| v.as_str()).map(String::from))
                .unwrap_or_else(|| type_color(&d.kind).to_string());
            let text = label_of(d);
            let mut st = json!({"bg": fill, "size": 8, "align": "center", "valign": "middle", "border": "outline", "borderStyle": "medium", "borderColor": "#404040"});
            if let Some(c) = status_color(&d.status) {
                st["color"] = json!(c);
                st["b"] = json!(true);
            }
            ops.push(json!({"op": "set", "at": a1(ra, bc), "values": text}));
            if rb > ra {
                ops.push(json!({"op": "merge", "range": rng(ra, bc, rb, bc)}));
            }
            ops.push(json!({"op": "style", "range": rng(ra, bc, rb, bc), "style": st}));
            if !used_types.contains(&d.kind) {
                used_types.push(d.kind.clone());
            }
            drawn += 1;
        }
        // Frame last so it wins over device borders.
        ops.push(json!({"op": "style", "range": rng(hr, uc, last, bc), "style": {"border": "outline", "borderStyle": "thick", "borderColor": INK}}));
        ops.push(json!({"op": "style", "range": rng(first, uc, last, uc), "style": {"border": "right", "borderStyle": "medium", "borderColor": INK}}));
    }
    // Devices whose rack was not drawn.
    for d in devs.iter().filter(|d| !racks.contains(&d.rack)) {
        skipped.push(format!("{}({})", d.name, d.rack));
    }

    if o.get("legend").and_then(|v| v.as_bool()).unwrap_or(true) && !used_types.is_empty() {
        let lc = legend_c;
        ops.push(json!({"op": "width", "cols": col_name(lc), "px": 130}));
        ops.push(json!({"op": "set", "at": a1(r0, lc), "values": "범례", "style": {"b": true, "size": 10, "valign": "middle"}}));
        let mut r = r0 + 1;
        for t in &used_types {
            let fill = colors.and_then(|c| c.get(t)).and_then(|v| v.as_str()).map(String::from).unwrap_or_else(|| type_color(t).to_string());
            let label = if t.is_empty() { "(구분 없음)" } else { t };
            ops.push(json!({"op": "set", "at": a1(r, lc), "values": label,
                "style": {"bg": fill, "size": 8, "align": "center", "valign": "middle", "border": "outline", "borderStyle": "thin", "borderColor": "#404040"}}));
            r += 1;
        }
        ops.push(json!({"op": "set", "at": a1(r + 1, lc), "values": [["글자색: 주황 점검 · 빨강 교체/장애"], ["회색 폐기 · [ ] 안은 상태"]], "style": {"size": 8, "color": "#595959"}}));
    }

    let mut msg = format!("랙 {}개, 장비 {}대 ({}~{})", racks.len(), drawn, a1(r0, c0), a1(last_r, legend_c));
    if !skipped.is_empty() {
        msg.push_str(&format!(". U 위치가 없거나 랙을 그리지 않아 뺀 장비: {}", skipped.join(", ")));
    }
    if !warn.is_empty() {
        msg.push_str(&format!(". 확인 필요: {}", warn.join(", ")));
    }
    Ok((ops, msg))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn u_positions() {
        assert_eq!(parse_u("38-39"), Some((39, 38)));
        assert_eq!(parse_u("42"), Some((42, 42)));
        assert_eq!(parse_u("U10~U11"), Some((11, 10)));
        assert_eq!(parse_u("-"), None);
    }

    #[test]
    fn line_segments_on_edges() {
        let o = json!({"path": ["F9", "F12", "M12"]});
        let ops = line(o.as_object().unwrap()).unwrap();
        assert_eq!(ops[0]["range"], "F10:F12");
        assert_eq!(ops[0]["style"]["border"], "left");
        assert_eq!(ops[1]["range"], "F12:L12");
        assert_eq!(ops[1]["style"]["border"], "bottom");
        let bad = json!({"path": ["A1", "C3"]});
        assert!(line(bad.as_object().unwrap()).is_err());
    }

    #[test]
    fn status_and_type_colors() {
        assert_eq!(status_color("운영"), None);
        assert_eq!(status_color("점검중"), Some("#BF8F00"));
        assert_eq!(status_color("교체예정"), Some("#C00000"));
        assert_eq!(status_color("폐기예정"), Some("#595959"));
        assert_eq!(type_color("GPU 서버"), "#C5A3DE");
        assert_eq!(type_color("L3 스위치"), "#F4B183");
        assert_eq!(type_color("서버"), "#9DC3E6");
    }
}
