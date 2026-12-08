//! Workbook -> .xlsx with rust_xlsxwriter: values, styles, merges, sizes, freeze panes, print setup.

use std::collections::HashMap;
use std::path::Path;

use rust_xlsxwriter::{
    Color, Format, FormatAlign, FormatBorder, FormatPattern, FormatUnderline, Image as XImage, Workbook as XWorkbook,
};

use crate::error::{AppError, AppResult};
use crate::model::{self, Border, Range, Sheet, Style, Workbook};

pub fn save(wb: &Workbook, path: &Path) -> AppResult<()> {
    let bytes = to_bytes(wb)?;
    std::fs::write(path, bytes).map_err(|e| {
        let msg = if e.kind() == std::io::ErrorKind::PermissionDenied {
            "파일을 저장할 수 없습니다. 엑셀에서 열려 있으면 닫고 다시 시도하세요."
        } else {
            "파일을 저장할 수 없습니다."
        };
        AppError::new(msg, format!("{}: {e}", path.display()))
    })
}

pub fn to_bytes(wb: &Workbook) -> AppResult<Vec<u8>> {
    let err = |e: rust_xlsxwriter::XlsxError| AppError::new("엑셀 파일을 만들지 못했습니다.", e);
    let mut x = XWorkbook::new();
    let default = Format::new()
        .set_font_name(model::DEFAULT_FONT)
        .set_font_size(model::DEFAULT_FONT_PT);
    x.set_default_format(&default, model::DEFAULT_ROW_PX as u32, model::DEFAULT_COL_PX as u32)
        .map_err(err)?;

    let mut taken: Vec<String> = vec![];
    let sheets: Vec<&Sheet> = if wb.sheets.is_empty() { vec![] } else { wb.sheets.iter().collect() };
    let empty = Sheet::new("Sheet1");
    let sheets = if sheets.is_empty() { vec![&empty] } else { sheets };

    for sheet in sheets {
        let name = model::clean_sheet_name(&sheet.name, &taken);
        taken.push(name.clone());
        let ws = x.add_worksheet();
        ws.set_name(&name).map_err(err)?;

        for s in &sheet.col_widths {
            ws.set_column_width_pixels(s.i as u16, s.px.round().max(0.0) as u32).map_err(err)?;
        }
        for s in &sheet.row_heights {
            ws.set_row_height_pixels(s.i, s.px.round().max(0.0) as u32).map_err(err)?;
        }

        let mut by_pos: HashMap<(u32, u32), &model::Cell> = HashMap::new();
        for c in &sheet.cells {
            by_pos.insert((c.r, c.c), c);
        }
        let in_merge = |r: u32, c: u32| sheet.merges.iter().any(|m| m.contains(r, c));

        for c in &sheet.cells {
            if in_merge(c.r, c.c) {
                continue;
            }
            let fmt = to_format(c.s.as_ref());
            let (row, col) = (c.r, c.c as u16);
            match number_value(&c.v, c.s.as_ref()) {
                Some(n) => ws.write_number_with_format(row, col, n, &fmt).map(|_| ()),
                None if c.v.is_empty() => ws.write_blank(row, col, &fmt).map(|_| ()),
                None => ws.write_string_with_format(row, col, &c.v, &fmt).map(|_| ()),
            }
            .map_err(err)?;
        }

        for m in &sheet.merges {
            if m.r1 == m.r2 && m.c1 == m.c2 {
                continue;
            }
            let top_left = by_pos.get(&(m.r1, m.c1));
            let style = merged_style(sheet, *m, &by_pos);
            let fmt = to_format(style.as_ref());
            let text = top_left.map(|c| c.v.as_str()).unwrap_or("");
            ws.merge_range(m.r1, m.c1 as u16, m.r2, m.c2 as u16, "", &fmt).map_err(err)?;
            // Numbers in a merged area stay numbers.
            match number_value(text, style.as_ref()) {
                Some(n) => ws.write_number_with_format(m.r1, m.c1 as u16, n, &fmt).map(|_| ()),
                None if !text.is_empty() => ws.write_string_with_format(m.r1, m.c1 as u16, text, &fmt).map(|_| ()),
                None => Ok(()),
            }
            .map_err(err)?;
        }

        for img in &sheet.images {
            let Some(bytes) = crate::b64::decode(&img.data) else { continue };
            // Unsupported or broken pictures are skipped rather than failing the whole save.
            let Ok(mut pic) = XImage::new_from_buffer(&bytes) else { continue };
            pic = pic.set_scale_to_size(img.w.max(1.0), img.h.max(1.0), false);
            if !img.name.is_empty() {
                pic = pic.set_alt_text(&img.name);
            }
            ws.insert_image_with_offset(img.r, img.c as u16, &pic, img.dx.max(0.0) as u32, img.dy.max(0.0) as u32)
                .map_err(err)?;
        }

        if sheet.freeze_rows > 0 || sheet.freeze_cols > 0 {
            ws.set_freeze_panes(sheet.freeze_rows, sheet.freeze_cols as u16).map_err(err)?;
        }
        ws.set_paper_size(9); // A4
        if sheet.print.landscape {
            ws.set_landscape();
        }
        if sheet.print.fit_width {
            ws.set_print_fit_to_pages(1, 0);
        }
        if sheet.print.center {
            ws.set_print_center_horizontally(true);
        }
    }

    x.save_to_buffer().map_err(err)
}

/// A merged area takes the top-left cell's style; its outer border comes from the edge cells
/// (Excel draws a merged border from the cells on each edge).
fn merged_style(_sheet: &Sheet, m: Range, by_pos: &HashMap<(u32, u32), &model::Cell>) -> Option<Style> {
    let get = |r: u32, c: u32| by_pos.get(&(r, c)).and_then(|c| c.s.clone());
    let mut s = get(m.r1, m.c1).unwrap_or_default();
    if s.br.is_none() {
        s.br = get(m.r1, m.c2).and_then(|x| x.br);
    }
    if s.bb.is_none() {
        s.bb = get(m.r2, m.c1).and_then(|x| x.bb);
    }
    if s.is_empty() { None } else { Some(s) }
}

/// Text that looks like a plain number is written as a number (so sums work in Excel),
/// except values that would lose information: leading zeros (`007`), `+82...`, very long digits.
/// A cell with the text format `@` always stays text.
pub fn number_value(v: &str, style: Option<&Style>) -> Option<f64> {
    if style.and_then(|s| s.nf.as_deref()) == Some("@") {
        return None;
    }
    let t = v.trim();
    if t.is_empty() || t != v || t.starts_with('+') || t.len() > 15 {
        return None;
    }
    let digits = t.trim_start_matches('-');
    if digits.is_empty() || !digits.chars().all(|c| c.is_ascii_digit() || c == '.') {
        return None;
    }
    if digits.len() > 1 && digits.starts_with('0') && !digits.starts_with("0.") {
        return None;
    }
    if digits.starts_with('.') || digits.ends_with('.') || digits.matches('.').count() > 1 {
        return None;
    }
    t.parse::<f64>().ok().filter(|n| n.is_finite())
}

fn color(hex: &str) -> Option<Color> {
    let h = hex.trim().trim_start_matches('#');
    if h.len() != 6 {
        return None;
    }
    u32::from_str_radix(h, 16).ok().map(Color::RGB)
}

fn border_kind(b: &Border) -> FormatBorder {
    match b.s.as_str() {
        "medium" => FormatBorder::Medium,
        "thick" => FormatBorder::Thick,
        "dashed" => FormatBorder::Dashed,
        "dotted" => FormatBorder::Dotted,
        "double" => FormatBorder::Double,
        "hair" => FormatBorder::Hair,
        _ => FormatBorder::Thin,
    }
}

pub fn to_format(s: Option<&Style>) -> Format {
    let mut f = Format::new()
        .set_font_name(model::DEFAULT_FONT)
        .set_font_size(model::DEFAULT_FONT_PT);
    let Some(s) = s else { return f };
    if s.b {
        f = f.set_bold();
    }
    if s.i {
        f = f.set_italic();
    }
    if s.u {
        f = f.set_underline(FormatUnderline::Single);
    }
    if s.st {
        f = f.set_font_strikethrough();
    }
    if let Some(n) = &s.fnm {
        f = f.set_font_name(n);
    }
    if let Some(sz) = s.fs {
        f = f.set_font_size(sz);
    }
    if let Some(c) = s.fc.as_deref().and_then(color) {
        f = f.set_font_color(c);
    }
    if let Some(c) = s.bg.as_deref().and_then(color) {
        f = f.set_pattern(FormatPattern::Solid).set_background_color(c);
    }
    match s.ha.as_deref() {
        Some("left") => f = f.set_align(FormatAlign::Left),
        Some("center") => f = f.set_align(FormatAlign::Center),
        Some("right") => f = f.set_align(FormatAlign::Right),
        _ => {}
    }
    match s.va.as_deref() {
        Some("top") => f = f.set_align(FormatAlign::Top),
        Some("middle") => f = f.set_align(FormatAlign::VerticalCenter),
        _ => {}
    }
    if s.wrap {
        f = f.set_text_wrap();
    }
    if let Some(nf) = &s.nf {
        f = f.set_num_format(nf);
    }
    if let Some(b) = &s.bt {
        f = f.set_border_top(border_kind(b));
        if let Some(c) = b.c.as_deref().and_then(color) {
            f = f.set_border_top_color(c);
        }
    }
    if let Some(b) = &s.bb {
        f = f.set_border_bottom(border_kind(b));
        if let Some(c) = b.c.as_deref().and_then(color) {
            f = f.set_border_bottom_color(c);
        }
    }
    if let Some(b) = &s.bl {
        f = f.set_border_left(border_kind(b));
        if let Some(c) = b.c.as_deref().and_then(color) {
            f = f.set_border_left_color(c);
        }
    }
    if let Some(b) = &s.br {
        f = f.set_border_right(border_kind(b));
        if let Some(c) = b.c.as_deref().and_then(color) {
            f = f.set_border_right_color(c);
        }
    }
    f
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_vs_text() {
        assert_eq!(number_value("123", None), Some(123.0));
        assert_eq!(number_value("-1.5", None), Some(-1.5));
        assert_eq!(number_value("0.25", None), Some(0.25));
        assert_eq!(number_value("0", None), Some(0.0));
        assert_eq!(number_value("007", None), None);
        assert_eq!(number_value("010-1234-5678", None), None);
        assert_eq!(number_value("10.0.0.1", None), None);
        assert_eq!(number_value("+821012345678", None), None);
        assert_eq!(number_value("1,000", None), None);
        assert_eq!(number_value(" 12", None), None);
        assert_eq!(number_value("1234567890123456", None), None);
        let text = Style { nf: Some("@".into()), ..Default::default() };
        assert_eq!(number_value("123", Some(&text)), None);
    }
}
