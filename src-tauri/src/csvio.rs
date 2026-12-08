//! CSV / TSV / JSON tables: sheet import-export and data for template generation.

use std::path::Path;

use crate::error::{AppError, AppResult};
use crate::model::{Cell, Range, Sheet};

/// Bytes -> text: UTF-8 (with or without BOM), UTF-16 with BOM, else CP949 (Korean Excel's "CSV").
pub fn decode(bytes: &[u8]) -> String {
    if let Some(rest) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(rest).into_owned();
    }
    if let Some((enc, bom)) = encoding_rs::Encoding::for_bom(bytes) {
        return enc.decode_without_bom_handling(&bytes[bom..]).0.into_owned();
    }
    match std::str::from_utf8(bytes) {
        Ok(s) => s.to_string(),
        Err(_) => encoding_rs::EUC_KR.decode(bytes).0.into_owned(),
    }
}

fn delimiter_for(text: &str, path: Option<&Path>) -> u8 {
    if let Some(ext) = path.and_then(|p| p.extension()).and_then(|e| e.to_str())
        && (ext.eq_ignore_ascii_case("tsv") || ext.eq_ignore_ascii_case("txt")) {
            return b'\t';
        }
    let first = text.lines().next().unwrap_or("");
    let tabs = first.matches('\t').count();
    let commas = first.matches(',').count();
    let semis = first.matches(';').count();
    if tabs > 0 && tabs >= commas {
        b'\t'
    } else if semis > commas {
        b';'
    } else {
        b','
    }
}

pub fn parse_delimited(text: &str, delim: u8) -> Vec<Vec<String>> {
    let mut rdr = csv::ReaderBuilder::new()
        .has_headers(false)
        .flexible(true)
        .delimiter(delim)
        .from_reader(text.as_bytes());
    let mut rows = vec![];
    for rec in rdr.records().flatten() {
        rows.push(rec.iter().map(|s| s.to_string()).collect::<Vec<_>>());
    }
    // Drop trailing fully-empty rows.
    while rows.last().is_some_and(|r| r.iter().all(|c| c.is_empty())) {
        rows.pop();
    }
    rows
}

/// Table text for template data: JSON array of objects, or CSV / TSV (header in the first row).
pub fn parse_table_text(text: &str) -> AppResult<Vec<Vec<String>>> {
    let t = text.trim_start_matches('\u{feff}').trim();
    if t.is_empty() {
        return Ok(vec![]);
    }
    if t.starts_with('[') || t.starts_with('{') {
        return json_table(t);
    }
    Ok(parse_delimited(t, delimiter_for(t, None)))
}

fn json_table(t: &str) -> AppResult<Vec<Vec<String>>> {
    let v: serde_json::Value =
        serde_json::from_str(t).map_err(|e| AppError::new("JSON 형식이 올바르지 않습니다.", e))?;
    // `{ "items": [...] }` or any object holding a single array: use that array.
    let arr = match &v {
        serde_json::Value::Array(a) => a.clone(),
        serde_json::Value::Object(o) => o
            .values()
            .find_map(|x| x.as_array().cloned())
            .unwrap_or_else(|| vec![v.clone()]),
        _ => return Err(AppError::new("JSON은 객체 배열이어야 합니다.", "not an array")),
    };
    let mut header: Vec<String> = vec![];
    for item in &arr {
        if let Some(o) = item.as_object() {
            for k in o.keys() {
                if !header.contains(k) {
                    header.push(k.clone());
                }
            }
        }
    }
    let text = |x: &serde_json::Value| match x {
        serde_json::Value::Null => String::new(),
        serde_json::Value::String(s) => s.clone(),
        serde_json::Value::Array(a) => a
            .iter()
            .map(|e| e.as_str().map(String::from).unwrap_or_else(|| e.to_string()))
            .collect::<Vec<_>>()
            .join(", "),
        other => other.to_string(),
    };
    let mut rows = vec![header.clone()];
    for item in &arr {
        let Some(o) = item.as_object() else { continue };
        rows.push(header.iter().map(|k| o.get(k).map(text).unwrap_or_default()).collect());
    }
    Ok(rows)
}

pub fn read_text_file(path: &Path) -> AppResult<String> {
    let bytes =
        std::fs::read(path).map_err(|e| AppError::new("파일을 열 수 없습니다.", format!("{}: {e}", path.display())))?;
    Ok(decode(&bytes))
}

pub fn open_csv(path: &Path) -> AppResult<Sheet> {
    let text = read_text_file(path)?;
    let rows = parse_delimited(&text, delimiter_for(&text, Some(path)));
    let name = path.file_stem().and_then(|s| s.to_str()).unwrap_or("Sheet1");
    Ok(rows_to_sheet(name, &rows))
}

pub fn rows_to_sheet(name: &str, rows: &[Vec<String>]) -> Sheet {
    let mut sheet = Sheet::new(name);
    for (r, row) in rows.iter().enumerate() {
        for (c, v) in row.iter().enumerate() {
            if !v.is_empty() {
                sheet.cells.push(Cell { r: r as u32, c: c as u32, v: v.clone(), s: None });
            }
        }
    }
    sheet
}

/// Sheet values as rows (merged areas: value in the top-left cell only).
pub fn sheet_to_rows(sheet: &Sheet) -> Vec<Vec<String>> {
    let rows = sheet.used_rows() as usize;
    let cols = sheet.used_cols() as usize;
    let mut out = vec![vec![String::new(); cols]; rows];
    let hidden = |r: u32, c: u32, m: &Range| m.contains(r, c) && (r, c) != (m.r1, m.c1);
    for c in &sheet.cells {
        if sheet.merges.iter().any(|m| hidden(c.r, c.c, m)) {
            continue;
        }
        out[c.r as usize][c.c as usize] = c.v.clone();
    }
    // Trailing empty rows / columns (styled-only cells).
    while out.last().is_some_and(|r| r.iter().all(|c| c.is_empty())) {
        out.pop();
    }
    let width = out.iter().map(|r| r.iter().rposition(|c| !c.is_empty()).map_or(0, |i| i + 1)).max().unwrap_or(0);
    for r in &mut out {
        r.truncate(width);
    }
    out
}

/// UTF-8 with BOM and CRLF so Excel (Korean Windows) opens it without broken Hangul.
pub fn save_csv(sheet: &Sheet, path: &Path) -> AppResult<()> {
    let tsv = path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("tsv"));
    let mut wtr = csv::WriterBuilder::new()
        .delimiter(if tsv { b'\t' } else { b',' })
        .terminator(csv::Terminator::CRLF)
        .flexible(true)
        .from_writer(vec![0xEF, 0xBB, 0xBF]);
    for row in sheet_to_rows(sheet) {
        wtr.write_record(&row).map_err(|e| AppError::new("CSV를 만들지 못했습니다.", e))?;
    }
    let bytes = wtr.into_inner().map_err(|e| AppError::new("CSV를 만들지 못했습니다.", e))?;
    std::fs::write(path, bytes).map_err(|e| {
        AppError::new("파일을 저장할 수 없습니다. 다른 프로그램에서 열려 있으면 닫고 다시 시도하세요.", e)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_cp949() {
        let (bytes, _, _) = encoding_rs::EUC_KR.encode("이름,부서\n홍길동,인프라팀");
        let text = decode(&bytes);
        assert_eq!(parse_table_text(&text).unwrap()[1], vec!["홍길동", "인프라팀"]);
    }

    #[test]
    fn tsv_and_json() {
        let t = parse_table_text("a\tb\n1\t\"x\ty\"").unwrap();
        assert_eq!(t, vec![vec!["a", "b"], vec!["1", "x\ty"]]);
        let j = parse_table_text(r#"[{"서버명":"web01","IP":"10.0.0.1"},{"서버명":"db01","CPU":8}]"#).unwrap();
        assert_eq!(j[0], vec!["서버명", "IP", "CPU"]);
        assert_eq!(j[2], vec!["db01", "", "8"]);
        let wrapped = parse_table_text(r#"{"items":[{"a":1}]}"#).unwrap();
        assert_eq!(wrapped, vec![vec!["a"], vec!["1"]]);
    }

    #[test]
    fn rows_skip_merged_and_trailing() {
        let mut s = rows_to_sheet("t", &[vec!["a".into(), "b".into()], vec!["c".into(), "".into()]]);
        s.cells.push(Cell { r: 0, c: 1, v: "hidden".into(), s: None });
        s.merges.push(Range { r1: 0, c1: 0, r2: 0, c2: 1 });
        s.cells.push(Cell { r: 5, c: 5, v: String::new(), s: Some(Default::default()) });
        assert_eq!(sheet_to_rows(&s), vec![vec!["a".to_string()], vec!["c".to_string()]]);
    }
}
