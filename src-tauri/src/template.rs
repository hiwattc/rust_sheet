//! Template engine: any sheet with placeholders is a template.
//!
//! - `{{신청자}}`            a field, filled from the form.
//! - `{{신청일|오늘}}`       a field with a default (`오늘` / `today` = today's date, `지금` / `now` = date and time).
//! - `{{@서버명}}`           a table column: the row holding it is repeated once per data row,
//!   and the value comes from the data column with that header.
//! - `{{@#}}` / `{{@번호}}`   (in a repeated row, with no such data column) 1, 2, 3, ...
//! - `{{오늘}}` `{{지금}}`    filled automatically.
//!
//! Data rows (CSV / TSV / JSON) can also make one sheet per row (`per_row`): their columns fill
//! the fields of the same name.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::model::{Range, Sheet, Size};

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TemplateInfo {
    /// Fields in first-seen order (reading order).
    pub fields: Vec<Field>,
    /// Table columns used by repeated rows.
    pub columns: Vec<String>,
    /// 0-based rows that repeat per data row.
    pub repeat_rows: Vec<u32>,
    /// Where each table column sits (same order as `columns`).
    #[serde(default)]
    pub column_specs: Vec<ColumnSpec>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ColumnSpec {
    pub name: String,
    /// Cell of the placeholder in the repeated row (`B15`).
    pub cell: String,
    /// Header text above it on the form (`서버명(호스트명)`).
    pub label: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Field {
    pub name: String,
    pub default: String,
    /// Used in a cell that wraps or spans several rows: the form shows a multi-line box.
    pub multiline: bool,
    /// Cells holding the placeholder (`C5`, ...).
    #[serde(default)]
    pub cells: Vec<String>,
    /// Label text to the left of the first cell on the form (`신청자`).
    #[serde(default)]
    pub label: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateRequest {
    pub template: Sheet,
    /// Base name for the new sheet(s).
    pub name: String,
    #[serde(default)]
    pub values: HashMap<String, String>,
    /// Data rows, first row = header.
    #[serde(default)]
    pub table: Vec<Vec<String>>,
    /// Repeated rows are padded to at least this many rows.
    #[serde(default)]
    pub min_rows: u32,
    /// One sheet per data row instead of one sheet with a table.
    #[serde(default)]
    pub per_row: bool,
    /// per_row: the column that names each sheet (else `name 1`, `name 2`, ...).
    #[serde(default)]
    pub name_column: Option<String>,
    /// `YYYY-MM-DD` and `YYYY-MM-DD HH:MM` from the caller's clock.
    pub today: String,
    pub now: String,
}

#[derive(Debug, Clone, PartialEq)]
enum Token {
    Field(String, String),
    Column(String),
}

/// Placeholders in a cell text, with byte ranges.
fn tokens(text: &str) -> Vec<(usize, usize, Token)> {
    let mut out = vec![];
    let mut i = 0;
    while let Some(start) = text[i..].find("{{").map(|p| p + i) {
        let Some(end) = text[start + 2..].find("}}").map(|p| p + start + 2) else { break };
        let inner = text[start + 2..end].trim();
        if !inner.is_empty() && !inner.contains("{{") {
            let tok = if let Some(col) = inner.strip_prefix('@') {
                Token::Column(col.trim().to_string())
            } else {
                let (name, def) = match inner.split_once('|') {
                    Some((n, d)) => (n.trim(), d.trim()),
                    None => (inner, ""),
                };
                Token::Field(name.to_string(), def.to_string())
            };
            out.push((start, end + 2, tok));
            i = end + 2;
        } else {
            i = start + 2;
        }
    }
    out
}

fn is_auto(name: &str) -> bool {
    matches!(name, "오늘" | "today" | "지금" | "now")
}

fn is_index(col: &str) -> bool {
    matches!(col, "#" | "번호" | "순번" | "No" | "no" | "NO")
}

fn key(s: &str) -> String {
    s.chars().filter(|c| !c.is_whitespace()).collect::<String>().to_lowercase()
}

/// Plain text (not a placeholder) of the visible cell at (r, c).
fn text_at(sheet: &Sheet, r: u32, c: u32) -> Option<String> {
    let (r, c) = sheet.merges.iter().find(|m| m.contains(r, c)).map(|m| (m.r1, m.c1)).unwrap_or((r, c));
    let v = &sheet.cells.iter().find(|x| x.r == r && x.c == c)?.v;
    let t = v.trim();
    (!t.is_empty() && !t.contains("{{")).then(|| t.replace('\n', " "))
}

/// Label to the left on the same row (skipping empty cells and the cell's own merge).
fn label_left(sheet: &Sheet, r: u32, c: u32) -> String {
    let mut cc = c;
    while cc > 0 {
        cc -= 1;
        if sheet.merges.iter().any(|m| m.contains(r, cc) && m.contains(r, c)) {
            continue;
        }
        if let Some(t) = text_at(sheet, r, cc) {
            return t;
        }
        if sheet.cells.iter().any(|x| x.r == r && x.c == cc && x.v.contains("{{")) {
            break;
        }
    }
    String::new()
}

/// Header above a repeated-row cell (up to 3 rows).
fn label_above(sheet: &Sheet, r: u32, c: u32) -> String {
    (1..=3u32).filter(|d| *d <= r).find_map(|d| text_at(sheet, r - d, c)).unwrap_or_default()
}

fn cell_ref(r: u32, c: u32) -> String {
    format!("{}{}", crate::model::col_name(c), r + 1)
}

pub fn scan(sheet: &Sheet) -> TemplateInfo {
    let mut info = TemplateInfo::default();
    let mut cells: Vec<_> = sheet.cells.iter().collect();
    cells.sort_by_key(|c| (c.r, c.c));
    for cell in cells {
        let multiline = cell.s.as_ref().is_some_and(|s| s.wrap)
            || sheet.merges.iter().any(|m| m.r1 == cell.r && m.c1 == cell.c && m.r2 > m.r1);
        for (_, _, t) in tokens(&cell.v) {
            match t {
                Token::Field(name, default) => {
                    if is_auto(&name) {
                        continue;
                    }
                    let at = cell_ref(cell.r, cell.c);
                    if let Some(f) = info.fields.iter_mut().find(|f| f.name == name) {
                        if f.default.is_empty() {
                            f.default = default;
                        }
                        f.multiline |= multiline;
                        if !f.cells.contains(&at) {
                            f.cells.push(at);
                        }
                    } else {
                        // Label: text before the placeholder in the same cell ("문서번호: {{..}}"),
                        // else the label to the left, else the heading above.
                        let prefix = cell.v.split("{{").next().unwrap_or("").trim().trim_end_matches([':', '：']).trim();
                        let mut label = if prefix.is_empty() { label_left(sheet, cell.r, cell.c) } else { prefix.to_string() };
                        if label.is_empty() {
                            label = label_above(sheet, cell.r, cell.c);
                        }
                        info.fields.push(Field { name, default, multiline, cells: vec![at], label });
                    }
                }
                Token::Column(col) => {
                    if !info.repeat_rows.contains(&cell.r) {
                        info.repeat_rows.push(cell.r);
                    }
                    if !info.columns.contains(&col) {
                        info.column_specs.push(ColumnSpec {
                            name: col.clone(),
                            cell: cell_ref(cell.r, cell.c),
                            label: label_above(sheet, cell.r, cell.c),
                        });
                        info.columns.push(col);
                    }
                }
            }
        }
    }
    info.repeat_rows.sort();
    info
}

/// Field default as shown in the form (`오늘` -> today's date).
pub fn resolve_default(default: &str, today: &str, now: &str) -> String {
    match default {
        "오늘" | "today" => today.to_string(),
        "지금" | "now" => now.to_string(),
        d => d.to_string(),
    }
}

/// Replace placeholders in one text. `row` = the data row for column placeholders.
fn render(text: &str, values: &dyn Fn(&str, &str) -> String, row: Option<&dyn Fn(&str) -> String>) -> String {
    let toks = tokens(text);
    if toks.is_empty() {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len());
    let mut last = 0;
    for (s, e, t) in toks {
        out.push_str(&text[last..s]);
        match t {
            Token::Field(name, def) => out.push_str(&values(&name, &def)),
            Token::Column(col) => {
                if let Some(row) = row {
                    out.push_str(&row(&col));
                }
            }
        }
        last = e;
    }
    out.push_str(&text[last..]);
    out
}

pub fn generate(req: &GenerateRequest) -> Vec<Sheet> {
    let (header, data) = match req.table.split_first() {
        Some((h, d)) => (h.clone(), d.to_vec()),
        None => (vec![], vec![]),
    };
    let col_of = |name: &str| header.iter().position(|h| key(h) == key(name));

    if req.per_row && !data.is_empty() {
        let name_col = req.name_column.as_deref().and_then(col_of);
        return data
            .iter()
            .enumerate()
            .map(|(i, row)| {
                let mut values = req.values.clone();
                for (c, h) in header.iter().enumerate() {
                    let v = row.get(c).cloned().unwrap_or_default();
                    // A data column fills the field with the same name (spaces / case ignored).
                    let field = scan_field_names(&req.template).into_iter().find(|f| key(f) == key(h));
                    values.insert(field.unwrap_or_else(|| h.clone()), v);
                }
                let mut sheet = fill(&req.template, &values, &[], &[], req.min_rows, &req.today, &req.now);
                sheet.name = match name_col.and_then(|c| row.get(c)).filter(|v| !v.trim().is_empty()) {
                    Some(v) => v.trim().to_string(),
                    None => format!("{} {}", req.name, i + 1),
                };
                sheet
            })
            .collect();
    }

    let mut sheet = fill(&req.template, &req.values, &header, &data, req.min_rows, &req.today, &req.now);
    sheet.name = req.name.clone();
    vec![sheet]
}

fn scan_field_names(sheet: &Sheet) -> Vec<String> {
    scan(sheet).fields.into_iter().map(|f| f.name).collect()
}

/// Fill one sheet: repeat the table rows for `data`, then replace fields everywhere.
pub fn fill(
    template: &Sheet,
    values: &HashMap<String, String>,
    header: &[String],
    data: &[Vec<String>],
    min_rows: u32,
    today: &str,
    now: &str,
) -> Sheet {
    let mut sheet = template.clone();
    let info = scan(template);
    let n = (data.len() as u32).max(min_rows).max(1);

    // Bottom-up so inserting rows does not move the rows still to do.
    for &rr in info.repeat_rows.iter().rev() {
        repeat_row(&mut sheet, rr, n, header, data);
    }

    let lookup = |name: &str, def: &str| -> String {
        if let Some(v) = values.get(name) {
            return v.clone();
        }
        match name {
            "오늘" | "today" => today.to_string(),
            "지금" | "now" => now.to_string(),
            _ => resolve_default(def, today, now),
        }
    };
    for cell in &mut sheet.cells {
        if cell.v.contains("{{") {
            cell.v = render(&cell.v, &lookup, None);
        }
    }
    sheet
}

fn repeat_row(sheet: &mut Sheet, rr: u32, n: u32, header: &[String], data: &[Vec<String>]) {
    let extra = n - 1;
    let template_cells: Vec<_> = sheet.cells.iter().filter(|c| c.r == rr).cloned().collect();
    let row_merges: Vec<Range> = sheet.merges.iter().filter(|m| m.r1 == rr && m.r2 == rr).copied().collect();
    let height = sheet.row_heights.iter().find(|s| s.i == rr).map(|s| s.px);

    if extra > 0 {
        for c in &mut sheet.cells {
            if c.r > rr {
                c.r += extra;
            }
        }
        for m in &mut sheet.merges {
            if m.r1 > rr {
                m.r1 += extra;
                m.r2 += extra;
            } else if m.r2 >= rr && m.r2 > m.r1 {
                m.r2 += extra; // a taller block covering the row grows with it
            }
        }
        for s in &mut sheet.row_heights {
            if s.i > rr {
                s.i += extra;
            }
        }
    }
    sheet.cells.retain(|c| c.r != rr);
    sheet.merges.retain(|m| !(m.r1 == rr && m.r2 == rr));

    let col_index = |name: &str| header.iter().position(|h| key(h) == key(name));
    for k in 0..n {
        let r = rr + k;
        let row = data.get(k as usize);
        let cell_value = |col: &str| -> String {
            match (row, col_index(col)) {
                (Some(row), Some(i)) => row.get(i).cloned().unwrap_or_default(),
                (Some(_), None) if is_index(col) => (k + 1).to_string(),
                _ => String::new(),
            }
        };
        for tc in &template_cells {
            let mut c = tc.clone();
            c.r = r;
            if c.v.contains("{{@") {
                // Only column placeholders here; fields stay for the second pass.
                c.v = render_columns(&c.v, &cell_value);
            }
            sheet.cells.push(c);
        }
        for m in &row_merges {
            sheet.merges.push(Range { r1: r, r2: r, c1: m.c1, c2: m.c2 });
        }
        if let Some(px) = height
            && k > 0 {
                sheet.row_heights.push(Size { i: r, px });
            }
    }
    sheet.sort_cells();
}

fn render_columns(text: &str, value: &dyn Fn(&str) -> String) -> String {
    let mut out = String::with_capacity(text.len());
    let mut last = 0;
    for (s, e, t) in tokens(text) {
        if let Token::Column(col) = t {
            out.push_str(&text[last..s]);
            out.push_str(&value(&col));
            last = e;
        }
    }
    out.push_str(&text[last..]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Cell;

    fn cell(r: u32, c: u32, v: &str) -> Cell {
        Cell { r, c, v: v.into(), s: None }
    }

    fn tpl() -> Sheet {
        let mut s = Sheet::new("t");
        s.cells = vec![
            cell(0, 0, "신청자: {{신청자}}"),
            cell(0, 1, "{{신청일|오늘}}"),
            cell(1, 0, "번호"),
            cell(1, 1, "서버명"),
            cell(2, 0, "{{@#}}"),
            cell(2, 1, "{{@서버명}}"),
            cell(2, 2, "{{@ IP }}"),
            cell(3, 0, "합계 {{오늘}}"),
        ];
        s.merges = vec![Range { r1: 2, c1: 2, r2: 2, c2: 3 }, Range { r1: 3, c1: 0, r2: 3, c2: 3 }];
        s.row_heights = vec![Size { i: 2, px: 30.0 }, Size { i: 3, px: 50.0 }];
        s
    }

    #[test]
    fn scans() {
        let info = scan(&tpl());
        let names: Vec<_> = info.fields.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(names, vec!["신청자", "신청일"]);
        assert_eq!(info.fields[1].default, "오늘");
        assert_eq!(info.columns, vec!["#", "서버명", "IP"]);
        assert_eq!(info.repeat_rows, vec![2]);
        assert_eq!(info.fields[0].cells, vec!["A1"]);
        assert_eq!(info.column_specs[1].cell, "B3");
        assert_eq!(info.column_specs[1].label, "서버명");
    }

    #[test]
    fn fills_table() {
        let values = HashMap::from([("신청자".to_string(), "홍길동".to_string())]);
        let header = vec!["서버 명".to_string(), "ip".to_string()];
        let data = vec![vec!["web01".into(), "10.0.0.1".into()], vec!["db01".into(), "10.0.0.2".into()]];
        let s = fill(&tpl(), &values, &header, &data, 3, "2026-12-09", "2026-12-09 10:00");
        let get = |r, c| s.cells.iter().find(|x| x.r == r && x.c == c).map(|x| x.v.clone()).unwrap_or_default();
        assert_eq!(get(0, 0), "신청자: 홍길동");
        assert_eq!(get(0, 1), "2026-12-09");
        assert_eq!((get(2, 0), get(2, 1), get(2, 2)), ("1".into(), "web01".into(), "10.0.0.1".into()));
        assert_eq!((get(3, 0), get(3, 1)), ("2".into(), "db01".into()));
        assert_eq!((get(4, 0), get(4, 1)), ("".into(), "".into())); // padded to min_rows
        assert_eq!(get(5, 0), "합계 2026-12-09");
        assert!(s.merges.contains(&Range { r1: 4, c1: 2, r2: 4, c2: 3 }));
        assert!(s.merges.contains(&Range { r1: 5, c1: 0, r2: 5, c2: 3 }));
        assert!(s.row_heights.contains(&Size { i: 4, px: 30.0 }));
        assert!(s.row_heights.contains(&Size { i: 5, px: 50.0 }));
    }

    #[test]
    fn per_row_sheets() {
        let req = GenerateRequest {
            template: tpl(),
            name: "신청서".into(),
            table: vec![vec!["신청자".into()], vec!["김철수".into()], vec!["".into()]],
            per_row: true,
            name_column: Some("신청자".into()),
            today: "2026-12-09".into(),
            now: "2026-12-09 10:00".into(),
            ..Default::default()
        };
        let sheets = generate(&req);
        assert_eq!(sheets.len(), 2);
        assert_eq!(sheets[0].name, "김철수");
        assert_eq!(sheets[1].name, "신청서 2");
        assert!(sheets[0].cells.iter().any(|c| c.v == "신청자: 김철수"));
    }

    #[test]
    fn leaves_odd_braces() {
        assert_eq!(tokens("{{ }} {{a").len(), 0);
        let v = |_: &str, _: &str| "X".to_string();
        assert_eq!(render("a {{b}} c {{d|e}}", &v, None), "a X c X");
    }
}
