//! Workbook model shared with the frontend (JSON, camelCase).
//!
//! Sizes are in screen pixels (column width, row height); font size in points.
//! Only values are stored (no formulas): imported formulas keep their cached result.

use serde::{Deserialize, Serialize};

pub const DEFAULT_COL_PX: f64 = 72.0;
pub const DEFAULT_ROW_PX: f64 = 22.0;
pub const DEFAULT_FONT: &str = "맑은 고딕";
pub const DEFAULT_FONT_PT: f64 = 11.0;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Workbook {
    pub sheets: Vec<Sheet>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Sheet {
    pub name: String,
    #[serde(default)]
    pub cells: Vec<Cell>,
    #[serde(default)]
    pub merges: Vec<Range>,
    /// Columns / rows with a non-default size.
    #[serde(default)]
    pub col_widths: Vec<Size>,
    #[serde(default)]
    pub row_heights: Vec<Size>,
    #[serde(default)]
    pub freeze_rows: u32,
    #[serde(default)]
    pub freeze_cols: u32,
    #[serde(default)]
    pub print: PrintSetup,
    /// Pictures floating over the cells (screenshots, logos).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<Image>,
}

/// A picture anchored at a cell's top-left corner plus an offset, drawn at w × h screen pixels.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Image {
    /// Stable id within the document (`img1`, a random id from the app).
    #[serde(default)]
    pub id: String,
    pub r: u32,
    pub c: u32,
    #[serde(default)]
    pub dx: f64,
    #[serde(default)]
    pub dy: f64,
    pub w: f64,
    pub h: f64,
    /// Base64 PNG / JPEG / GIF / BMP bytes. Empty = "unchanged" in app-bridge round trips.
    #[serde(default)]
    pub data: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub name: String,
}

impl Default for Sheet {
    fn default() -> Self {
        Self::new("Sheet1")
    }
}

impl Sheet {
    pub fn new(name: impl Into<String>) -> Self {
        Self {
            name: name.into(),
            cells: vec![],
            merges: vec![],
            col_widths: vec![],
            row_heights: vec![],
            freeze_rows: 0,
            freeze_cols: 0,
            print: PrintSetup::default(),
            images: vec![],
        }
    }

    /// One past the last used row / column (0 when empty).
    pub fn used_rows(&self) -> u32 {
        let c = self.cells.iter().map(|c| c.r + 1).max().unwrap_or(0);
        let m = self.merges.iter().map(|m| m.r2 + 1).max().unwrap_or(0);
        c.max(m)
    }

    pub fn used_cols(&self) -> u32 {
        let c = self.cells.iter().map(|c| c.c + 1).max().unwrap_or(0);
        let m = self.merges.iter().map(|m| m.c2 + 1).max().unwrap_or(0);
        c.max(m)
    }

    pub fn sort_cells(&mut self) {
        self.cells.sort_by_key(|c| (c.r, c.c));
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PrintSetup {
    #[serde(default)]
    pub landscape: bool,
    /// Fit all columns on one page width.
    #[serde(default)]
    pub fit_width: bool,
    #[serde(default)]
    pub center: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Cell {
    pub r: u32,
    pub c: u32,
    #[serde(default)]
    pub v: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub s: Option<Style>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub struct Range {
    pub r1: u32,
    pub c1: u32,
    pub r2: u32,
    pub c2: u32,
}

impl Range {
    pub fn contains(&self, r: u32, c: u32) -> bool {
        r >= self.r1 && r <= self.r2 && c >= self.c1 && c <= self.c2
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct Size {
    pub i: u32,
    pub px: f64,
}

/// Every field optional: `None` = default. Colors are `#RRGGBB`.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Style {
    #[serde(default, skip_serializing_if = "is_false")]
    pub b: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub i: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub u: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub st: bool,
    /// Font name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fnm: Option<String>,
    /// Font size, pt.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fs: Option<f64>,
    /// Font color.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fc: Option<String>,
    /// Fill color.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bg: Option<String>,
    /// left | center | right
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ha: Option<String>,
    /// top | middle | bottom (default bottom like Excel; the UI shows middle for new sheets)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub va: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub wrap: bool,
    /// Number format code (e.g. `#,##0`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nf: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bt: Option<Border>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub br: Option<Border>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bb: Option<Border>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bl: Option<Border>,
}

impl Style {
    pub fn is_empty(&self) -> bool {
        *self == Style::default()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Border {
    /// thin | medium | thick | dashed | dotted | double | hair
    pub s: String,
    /// `#RRGGBB`, None = black.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub c: Option<String>,
}

impl Border {
    pub fn thin() -> Self {
        Self { s: "thin".into(), c: None }
    }
    pub fn medium() -> Self {
        Self { s: "medium".into(), c: None }
    }
}

fn is_false(b: &bool) -> bool {
    !*b
}

/// Excel sheet name rules: 1..=31 chars, none of `[]:*?/\`, unique (case-insensitive).
pub fn clean_sheet_name(name: &str, taken: &[String]) -> String {
    let mut base: String = name
        .chars()
        .map(|ch| if "[]:*?/\\".contains(ch) { '_' } else { ch })
        .collect::<String>()
        .trim()
        .trim_matches('\'')
        .to_string();
    if base.is_empty() {
        base = "Sheet".into();
    }
    let cut = |s: &str, n: usize| s.chars().take(n).collect::<String>();
    base = cut(&base, 31);
    let is_taken = |n: &str| taken.iter().any(|t| t.eq_ignore_ascii_case(n));
    if !is_taken(&base) {
        return base;
    }
    for k in 2.. {
        let suffix = format!(" ({k})");
        let cand = format!("{}{}", cut(&base, 31 - suffix.chars().count()), suffix);
        if !is_taken(&cand) {
            return cand;
        }
    }
    unreachable!()
}

/// `A`, `B`, ... `AA` for a 0-based column.
pub fn col_name(mut c: u32) -> String {
    let mut s = Vec::new();
    loop {
        s.push(b'A' + (c % 26) as u8);
        if c < 26 {
            break;
        }
        c = c / 26 - 1;
    }
    s.reverse();
    String::from_utf8(s).unwrap()
}

/// `B3` -> (row 2, col 1).
pub fn parse_ref(s: &str) -> Option<(u32, u32)> {
    let s = s.trim().trim_start_matches('$');
    let letters: String = s.chars().take_while(|c| c.is_ascii_alphabetic()).collect();
    if letters.is_empty() {
        return None;
    }
    let rest = s[letters.len()..].trim_start_matches('$');
    let row: u32 = rest.parse().ok()?;
    let mut col: u32 = 0;
    for ch in letters.chars() {
        col = col * 26 + (ch.to_ascii_uppercase() as u32 - 'A' as u32 + 1);
    }
    Some((row.checked_sub(1)?, col - 1))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refs_round_trip() {
        assert_eq!(col_name(0), "A");
        assert_eq!(col_name(25), "Z");
        assert_eq!(col_name(26), "AA");
        assert_eq!(col_name(701), "ZZ");
        assert_eq!(col_name(702), "AAA");
        assert_eq!(parse_ref("B3"), Some((2, 1)));
        assert_eq!(parse_ref("$AA$10"), Some((9, 26)));
        assert_eq!(parse_ref("A0"), None);
    }

    #[test]
    fn sheet_names() {
        let taken = vec!["Sheet1".to_string()];
        assert_eq!(clean_sheet_name("a/b", &taken), "a_b");
        assert_eq!(clean_sheet_name("sheet1", &taken), "sheet1 (2)");
        assert_eq!(clean_sheet_name("", &[]), "Sheet");
        let long = "가".repeat(40);
        assert_eq!(clean_sheet_name(&long, &[]).chars().count(), 31);
    }
}
