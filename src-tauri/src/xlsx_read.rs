//! .xlsx -> Workbook. Reads the OOXML parts directly (zip + roxmltree) so cell styles,
//! merges, column widths and row heights come along. Formulas keep their cached value.

use std::collections::HashMap;
use std::io::{Read, Seek};
use std::path::Path;

use roxmltree::{Document, Node};

use crate::error::{AppError, AppResult};
use crate::model::{self, Border, Cell, PrintSetup, Range, Sheet, Size, Style, Workbook};

const NS_MAIN: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const NS_REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
/// Guard against huge or malicious files.
const MAX_CELLS: usize = 2_000_000;

pub fn open(path: &Path) -> AppResult<Workbook> {
    let file = std::fs::File::open(path)
        .map_err(|e| AppError::new("파일을 열 수 없습니다.", format!("{}: {e}", path.display())))?;
    read(file)
}

pub fn read<R: Read + Seek>(reader: R) -> AppResult<Workbook> {
    let bad = |e: &dyn std::fmt::Display| AppError::new("엑셀(xlsx) 파일 형식이 아니거나 손상된 파일입니다.", e);
    let mut zip = zip::ZipArchive::new(reader).map_err(|e| bad(&e))?;
    let mut part = |name: &str| -> Option<String> {
        let name = name.trim_start_matches('/');
        let mut f = zip.by_name(name).ok()?;
        let mut s = String::new();
        f.read_to_string(&mut s).ok()?;
        Some(s)
    };

    let workbook_xml = part("xl/workbook.xml").ok_or_else(|| bad(&"no xl/workbook.xml"))?;
    let rels_xml = part("xl/_rels/workbook.xml.rels").unwrap_or_default();
    let shared_xml = part("xl/sharedStrings.xml");
    let styles_xml = part("xl/styles.xml");
    let theme_xml = part("xl/theme/theme1.xml");

    let theme = theme_xml.as_deref().map(parse_theme).unwrap_or_default();
    let shared = shared_xml.as_deref().map(parse_shared).transpose().map_err(|e| bad(&e))?.unwrap_or_default();
    let styles = match styles_xml.as_deref() {
        Some(x) => parse_styles(x, &theme).map_err(|e| bad(&e))?,
        None => Styles { xfs: vec![], mdw: 7.0 },
    };
    let rels = parse_rels(&rels_xml);

    let wdoc = Document::parse(&workbook_xml).map_err(|e| bad(&e))?;
    let date1904 = wdoc
        .descendants()
        .find(|n| n.has_tag_name((NS_MAIN, "workbookPr")))
        .and_then(|n| n.attribute("date1904"))
        .is_some_and(|v| v == "1" || v == "true");
    let mut sheets = vec![];
    let mut sheet_paths = vec![];
    for sn in wdoc.descendants().filter(|n| n.has_tag_name((NS_MAIN, "sheet"))) {
        let name = sn.attribute("name").unwrap_or("Sheet").to_string();
        let Some(target) = sn.attribute((NS_REL, "id")).and_then(|id| rels.get(id)) else { continue };
        let path = if let Some(abs) = target.strip_prefix('/') { abs.to_string() } else { format!("xl/{target}") };
        let Some(xml) = part(&path) else { continue };
        let sheet = parse_sheet(&name, &xml, &shared, &styles, date1904).map_err(|e| bad(&e))?;
        sheets.push(sheet);
        sheet_paths.push(path);
    }
    for (sheet, path) in sheets.iter_mut().zip(&sheet_paths) {
        sheet.images = read_images(&mut zip, path);
    }
    if sheets.is_empty() {
        sheets.push(Sheet::new("Sheet1"));
    }
    Ok(Workbook { sheets })
}

fn part_bytes<R: Read + Seek>(zip: &mut zip::ZipArchive<R>, name: &str) -> Option<Vec<u8>> {
    let mut f = zip.by_name(name.trim_start_matches('/')).ok()?;
    let mut out = vec![];
    f.read_to_end(&mut out).ok()?;
    Some(out)
}

/// `xl/worksheets` + `../drawings/drawing1.xml` -> `xl/drawings/drawing1.xml`.
fn resolve(base_dir: &str, target: &str) -> String {
    if let Some(abs) = target.strip_prefix('/') {
        return abs.to_string();
    }
    let mut parts: Vec<&str> = base_dir.split('/').filter(|p| !p.is_empty()).collect();
    for seg in target.split('/') {
        match seg {
            ".." => {
                parts.pop();
            }
            "." | "" => {}
            s => parts.push(s),
        }
    }
    parts.join("/")
}

fn rels_path(part: &str) -> (String, String) {
    let (dir, file) = part.rsplit_once('/').unwrap_or(("", part));
    (dir.to_string(), format!("{dir}/_rels/{file}.rels"))
}

const NS_XDR: &str = "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing";
const NS_A: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const EMU_PER_PX: f64 = 9525.0;

/// Pictures of a worksheet: sheet rels -> drawing part -> anchors + media.
fn read_images<R: Read + Seek>(zip: &mut zip::ZipArchive<R>, sheet_path: &str) -> Vec<model::Image> {
    let mut out = vec![];
    let (sheet_dir, sheet_rels) = rels_path(sheet_path);
    let Some(rels) = part_bytes(zip, &sheet_rels).and_then(|b| String::from_utf8(b).ok()) else { return out };
    let Ok(rdoc) = Document::parse(&rels) else { return out };
    let drawings: Vec<String> = rdoc
        .descendants()
        .filter(|n| n.attribute("Type").is_some_and(|t| t.ends_with("/drawing")))
        .filter_map(|n| n.attribute("Target").map(|t| resolve(&sheet_dir, t)))
        .collect();
    for drawing in drawings {
        let Some(xml) = part_bytes(zip, &drawing).and_then(|b| String::from_utf8(b).ok()) else { continue };
        let (ddir, drels) = rels_path(&drawing);
        let media = part_bytes(zip, &drels)
            .and_then(|b| String::from_utf8(b).ok())
            .map(|x| parse_rels(&x))
            .unwrap_or_default();
        let Ok(doc) = Document::parse(&xml) else { continue };
        for anchor in doc.root_element().children().filter(|n| n.is_element()) {
            let Some(pic) = anchor.children().find(|n| n.has_tag_name((NS_XDR, "pic"))) else { continue };
            let Some(embed) = pic
                .descendants()
                .find(|n| n.has_tag_name((NS_A, "blip")))
                .and_then(|b| b.attribute((NS_REL, "embed")))
            else {
                continue;
            };
            let Some(target) = media.get(embed) else { continue };
            let Some(bytes) = part_bytes(zip, &resolve(&ddir, target)) else { continue };
            let num = |n: Option<Node>, tag: &str| -> f64 {
                n.and_then(|n| n.children().find(|c| c.has_tag_name((NS_XDR, tag))))
                    .and_then(|c| c.text())
                    .and_then(|t| t.trim().parse().ok())
                    .unwrap_or(0.0)
            };
            let from = anchor.children().find(|n| n.has_tag_name((NS_XDR, "from")));
            let ext = pic
                .descendants()
                .find(|n| n.has_tag_name((NS_A, "ext")) && n.parent().is_some_and(|p| p.has_tag_name((NS_A, "xfrm"))))
                .or_else(|| anchor.children().find(|n| n.has_tag_name((NS_XDR, "ext"))));
            let emu = |a: &str| ext.and_then(|e| e.attribute(a)).and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0);
            let (mut w, mut h) = (emu("cx") / EMU_PER_PX, emu("cy") / EMU_PER_PX);
            if w <= 0.0 || h <= 0.0 {
                let (pw, ph) = crate::b64::image_size(&bytes).unwrap_or((100, 100));
                (w, h) = (f64::from(pw), f64::from(ph));
            }
            let name = pic
                .descendants()
                .find(|n| n.has_tag_name((NS_XDR, "cNvPr")))
                .and_then(|n| n.attribute("descr").or(n.attribute("name")))
                .unwrap_or("")
                .to_string();
            out.push(model::Image {
                id: format!("img{}", out.len() + 1),
                r: num(from, "row") as u32,
                c: num(from, "col") as u32,
                dx: (num(from, "colOff") / EMU_PER_PX).round(),
                dy: (num(from, "rowOff") / EMU_PER_PX).round(),
                w: w.round(),
                h: h.round(),
                data: crate::b64::encode(&bytes),
                name,
            });
        }
    }
    out
}

fn attr_u32(n: Node, a: &str) -> Option<u32> {
    n.attribute(a).and_then(|v| v.parse().ok())
}

fn attr_f64(n: Node, a: &str) -> Option<f64> {
    n.attribute(a).and_then(|v| v.parse().ok())
}

fn attr_bool(n: Node, a: &str) -> bool {
    matches!(n.attribute(a), Some("1") | Some("true"))
}

fn child<'a, 'i>(n: Node<'a, 'i>, tag: &str) -> Option<Node<'a, 'i>> {
    n.children().find(|c| c.has_tag_name((NS_MAIN, tag)))
}

fn parse_rels(xml: &str) -> HashMap<String, String> {
    let Ok(doc) = Document::parse(xml) else { return HashMap::new() };
    doc.descendants()
        .filter(|n| n.tag_name().name() == "Relationship")
        .filter_map(|n| Some((n.attribute("Id")?.to_string(), n.attribute("Target")?.to_string())))
        .collect()
}

/// Text of an `<si>` / `<is>`: plain `<t>` or rich-text runs `<r><t>`; phonetic `<rPh>` skipped.
fn rich_text(n: Node) -> String {
    let mut s = String::new();
    for d in n.descendants() {
        if d.has_tag_name((NS_MAIN, "t")) && !d.ancestors().any(|a| a.has_tag_name((NS_MAIN, "rPh"))) {
            s.push_str(d.text().unwrap_or(""));
        }
    }
    s
}

fn parse_shared(xml: &str) -> Result<Vec<String>, roxmltree::Error> {
    let doc = Document::parse(xml)?;
    Ok(doc
        .root_element()
        .children()
        .filter(|n| n.has_tag_name((NS_MAIN, "si")))
        .map(rich_text)
        .collect())
}

// ---------- theme & colors ----------

/// Theme colors in Excel's index order: lt1, dk1, lt2, dk2, accent1..6, hlink, folHlink.
fn parse_theme(xml: &str) -> Vec<String> {
    let Ok(doc) = Document::parse(xml) else { return vec![] };
    let Some(scheme) = doc.descendants().find(|n| n.tag_name().name() == "clrScheme") else { return vec![] };
    let get = |name: &str| -> String {
        scheme
            .children()
            .find(|n| n.tag_name().name() == name)
            .and_then(|n| n.children().find(|c| c.is_element()))
            .and_then(|c| c.attribute("lastClr").or_else(|| c.attribute("val")))
            .map(|v| format!("#{}", v.to_ascii_uppercase()))
            .unwrap_or_else(|| "#000000".into())
    };
    ["lt1", "dk1", "lt2", "dk2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"]
        .iter()
        .map(|n| get(n))
        .collect()
}

/// Excel's legacy indexed palette (indexes 0..63).
const INDEXED: [u32; 64] = [
    0x000000, 0xFFFFFF, 0xFF0000, 0x00FF00, 0x0000FF, 0xFFFF00, 0xFF00FF, 0x00FFFF, 0x000000, 0xFFFFFF, 0xFF0000,
    0x00FF00, 0x0000FF, 0xFFFF00, 0xFF00FF, 0x00FFFF, 0x800000, 0x008000, 0x000080, 0x808000, 0x800080, 0x008080,
    0xC0C0C0, 0x808080, 0x9999FF, 0x993366, 0xFFFFCC, 0xCCFFFF, 0x660066, 0xFF8080, 0x0066CC, 0xCCCCFF, 0x000080,
    0xFF00FF, 0xFFFF00, 0x00FFFF, 0x800080, 0x800000, 0x008080, 0x0000FF, 0x00CCFF, 0xCCFFFF, 0xCCFFCC, 0xFFFF99,
    0x99CCFF, 0xFF99CC, 0xCC99FF, 0xFFCC99, 0x3366FF, 0x33CCCC, 0x99CC00, 0xFFCC00, 0xFF9900, 0xFF6600, 0x666699,
    0x969696, 0x003366, 0x339966, 0x003300, 0x333300, 0x993300, 0x993366, 0x333399, 0x333333,
];

/// `<color rgb="FFRRGGBB"/>`, `theme="n" tint="x"`, `indexed="n"`. `auto` / system colors -> None.
fn parse_color(n: Node, theme: &[String]) -> Option<String> {
    if let Some(rgb) = n.attribute("rgb") {
        let h = rgb.trim();
        let h = if h.len() == 8 { &h[2..] } else { h };
        if h.len() == 6 && h.chars().all(|c| c.is_ascii_hexdigit()) {
            return Some(format!("#{}", h.to_ascii_uppercase()));
        }
        return None;
    }
    let tint = attr_f64(n, "tint").unwrap_or(0.0);
    if let Some(t) = attr_u32(n, "theme") {
        let base = theme.get(t as usize).cloned().or_else(|| default_theme_color(t))?;
        return Some(apply_tint(&base, tint));
    }
    if let Some(i) = attr_u32(n, "indexed") {
        let c = *INDEXED.get(i as usize)?;
        return Some(apply_tint(&format!("#{c:06X}"), tint));
    }
    None
}

fn default_theme_color(t: u32) -> Option<String> {
    // Office 2013-2022 theme, used when the file has no theme part.
    let c = [
        "#FFFFFF", "#000000", "#E7E6E6", "#44546A", "#4472C4", "#ED7D31", "#A5A5A5", "#FFC000", "#5B9BD5", "#70AD47",
        "#0563C1", "#954F72",
    ];
    c.get(t as usize).map(|s| s.to_string())
}

/// Excel tint: lighten (tint > 0) or darken (tint < 0) in HSL luminance.
fn apply_tint(hex: &str, tint: f64) -> String {
    if tint == 0.0 {
        return hex.to_string();
    }
    let v = u32::from_str_radix(hex.trim_start_matches('#'), 16).unwrap_or(0);
    let (r, g, b) = (((v >> 16) & 255) as f64 / 255.0, ((v >> 8) & 255) as f64 / 255.0, (v & 255) as f64 / 255.0);
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let mut l = (max + min) / 2.0;
    let d = max - min;
    let (h, s) = if d == 0.0 {
        (0.0, 0.0)
    } else {
        let s = if l > 0.5 { d / (2.0 - max - min) } else { d / (max + min) };
        let h = if max == r {
            (g - b) / d + if g < b { 6.0 } else { 0.0 }
        } else if max == g {
            (b - r) / d + 2.0
        } else {
            (r - g) / d + 4.0
        };
        (h / 6.0, s)
    };
    l = if tint < 0.0 { l * (1.0 + tint) } else { l * (1.0 - tint) + tint };
    let hue = |p: f64, q: f64, mut t: f64| {
        if t < 0.0 {
            t += 1.0;
        }
        if t > 1.0 {
            t -= 1.0;
        }
        if t < 1.0 / 6.0 {
            p + (q - p) * 6.0 * t
        } else if t < 0.5 {
            q
        } else if t < 2.0 / 3.0 {
            p + (q - p) * (2.0 / 3.0 - t) * 6.0
        } else {
            p
        }
    };
    let (r, g, b) = if s == 0.0 {
        (l, l, l)
    } else {
        let q = if l < 0.5 { l * (1.0 + s) } else { l + s - l * s };
        let p = 2.0 * l - q;
        (hue(p, q, h + 1.0 / 3.0), hue(p, q, h), hue(p, q, h - 1.0 / 3.0))
    };
    let to = |x: f64| (x * 255.0).round().clamp(0.0, 255.0) as u32;
    format!("#{:02X}{:02X}{:02X}", to(r), to(g), to(b))
}

// ---------- styles ----------

#[derive(Default, Clone)]
struct Font {
    b: bool,
    i: bool,
    u: bool,
    st: bool,
    name: Option<String>,
    sz: Option<f64>,
    color: Option<String>,
}

struct Styles {
    /// cellXfs index -> style (None = default look) and whether its number format is a date.
    xfs: Vec<(Option<Style>, bool)>,
    /// Pixels per character of the workbook's default font (column widths are in characters).
    mdw: f64,
}

/// Excel's "maximum digit width" of the Normal font, in pixels at 96 dpi.
fn max_digit_width(name: Option<&str>, sz: Option<f64>) -> f64 {
    let sz = sz.unwrap_or(11.0);
    let name = name.unwrap_or("");
    let korean = ["맑은", "Malgun", "나눔", "Nanum"].iter().any(|k| name.contains(k));
    let w = if korean { sz * 0.73 } else { sz * 0.64 };
    w.round().clamp(5.0, 20.0)
}

fn parse_styles(xml: &str, theme: &[String]) -> Result<Styles, roxmltree::Error> {
    let doc = Document::parse(xml)?;
    let root = doc.root_element();

    let mut numfmts: HashMap<u32, String> = HashMap::new();
    if let Some(nf) = child(root, "numFmts") {
        for n in nf.children().filter(|n| n.has_tag_name((NS_MAIN, "numFmt"))) {
            if let (Some(id), Some(code)) = (attr_u32(n, "numFmtId"), n.attribute("formatCode")) {
                numfmts.insert(id, code.to_string());
            }
        }
    }

    let fonts: Vec<Font> = child(root, "fonts")
        .map(|f| {
            f.children()
                .filter(|n| n.has_tag_name((NS_MAIN, "font")))
                .map(|n| {
                    let mut font = Font::default();
                    for c in n.children().filter(|c| c.is_element()) {
                        let val = c.attribute("val");
                        match c.tag_name().name() {
                            "b" => font.b = val.is_none_or(|v| v != "0" && v != "false"),
                            "i" => font.i = val.is_none_or(|v| v != "0" && v != "false"),
                            "u" => font.u = val != Some("none"),
                            "strike" => font.st = val.is_none_or(|v| v != "0" && v != "false"),
                            "sz" => font.sz = val.and_then(|v| v.parse().ok()),
                            "name" => font.name = val.map(String::from),
                            "color" => font.color = parse_color(c, theme),
                            _ => {}
                        }
                    }
                    font
                })
                .collect()
        })
        .unwrap_or_default();
    let base_font = fonts.first().cloned().unwrap_or_default();

    let fills: Vec<Option<String>> = child(root, "fills")
        .map(|f| {
            f.children()
                .filter(|n| n.has_tag_name((NS_MAIN, "fill")))
                .map(|n| {
                    let pf = child(n, "patternFill")?;
                    let pattern = pf.attribute("patternType").unwrap_or("none");
                    if pattern == "none" {
                        return None;
                    }
                    let fg = child(pf, "fgColor").and_then(|c| parse_color(c, theme));
                    if pattern == "solid" { fg } else { fg.or_else(|| child(pf, "bgColor").and_then(|c| parse_color(c, theme))) }
                })
                .collect()
        })
        .unwrap_or_default();

    type Sides = [Option<Border>; 4]; // top right bottom left
    let borders: Vec<Sides> = child(root, "borders")
        .map(|f| {
            f.children()
                .filter(|n| n.has_tag_name((NS_MAIN, "border")))
                .map(|n| {
                    let side = |tag: &str| -> Option<Border> {
                        let s = child(n, tag)?;
                        let style = s.attribute("style")?;
                        if style == "none" {
                            return None;
                        }
                        let kind = match style {
                            "medium" | "mediumDashed" | "mediumDashDot" | "mediumDashDotDot" | "slantDashDot" => "medium",
                            "thick" => "thick",
                            "dashed" | "dashDot" | "dashDotDot" => "dashed",
                            "dotted" => "dotted",
                            "double" => "double",
                            "hair" => "hair",
                            _ => "thin",
                        };
                        let c = child(s, "color").and_then(|c| parse_color(c, theme)).filter(|c| c != "#000000");
                        Some(Border { s: kind.into(), c })
                    };
                    let left = side("left").or_else(|| side("start"));
                    let right = side("right").or_else(|| side("end"));
                    [side("top"), right, side("bottom"), left]
                })
                .collect()
        })
        .unwrap_or_default();

    let mut xfs = vec![];
    if let Some(cx) = child(root, "cellXfs") {
        for xf in cx.children().filter(|n| n.has_tag_name((NS_MAIN, "xf"))) {
            let mut s = Style::default();
            let font = attr_u32(xf, "fontId").and_then(|i| fonts.get(i as usize)).cloned().unwrap_or_default();
            s.b = font.b;
            s.i = font.i;
            s.u = font.u;
            s.st = font.st;
            if font.name.is_some() && font.name != base_font.name {
                s.fnm = font.name.clone();
            }
            s.fs = font.sz.filter(|sz| (sz - model::DEFAULT_FONT_PT).abs() > 0.01);
            s.fc = font.color.filter(|c| c != "#000000");
            s.bg = attr_u32(xf, "fillId").and_then(|i| fills.get(i as usize).cloned().flatten());
            if let Some(b) = attr_u32(xf, "borderId").and_then(|i| borders.get(i as usize)) {
                s.bt = b[0].clone();
                s.br = b[1].clone();
                s.bb = b[2].clone();
                s.bl = b[3].clone();
            }
            if let Some(al) = child(xf, "alignment") {
                s.ha = match al.attribute("horizontal") {
                    Some("left") => Some("left".into()),
                    Some("center") | Some("centerContinuous") | Some("distributed") => Some("center".into()),
                    Some("right") => Some("right".into()),
                    _ => None,
                };
                s.va = match al.attribute("vertical") {
                    Some("top") => Some("top".into()),
                    Some("center") | Some("distributed") | Some("justify") => Some("middle".into()),
                    _ => None,
                };
                s.wrap = attr_bool(al, "wrapText");
            }
            let fmt_id = attr_u32(xf, "numFmtId").unwrap_or(0);
            let code = numfmts.get(&fmt_id).cloned().or_else(|| builtin_numfmt(fmt_id).map(String::from));
            let is_date = is_date_format(fmt_id, code.as_deref());
            if !is_date {
                s.nf = code.filter(|c| c != "General");
            }
            xfs.push((if s.is_empty() { None } else { Some(s) }, is_date));
        }
    }
    Ok(Styles { xfs, mdw: max_digit_width(base_font.name.as_deref(), base_font.sz) })
}

fn builtin_numfmt(id: u32) -> Option<&'static str> {
    Some(match id {
        1 => "0",
        2 => "0.00",
        3 => "#,##0",
        4 => "#,##0.00",
        9 => "0%",
        10 => "0.00%",
        11 => "0.00E+00",
        49 => "@",
        _ => return None,
    })
}

fn is_date_format(id: u32, code: Option<&str>) -> bool {
    if (14..=22).contains(&id) || (27..=36).contains(&id) || (45..=47).contains(&id) || (50..=58).contains(&id) {
        return true;
    }
    let Some(code) = code else { return false };
    // Strip quoted text, escapes and [color]/[$-locale] parts, then look for date tokens.
    let mut plain = String::new();
    let mut chars = code.chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '"' => {
                for c in chars.by_ref() {
                    if c == '"' {
                        break;
                    }
                }
            }
            '\\' | '_' | '*' => {
                chars.next();
            }
            '[' => {
                let mut inner = String::new();
                for c in chars.by_ref() {
                    if c == ']' {
                        break;
                    }
                    inner.push(c);
                }
                // [h], [mm], [ss] elapsed time counts as a date/time format.
                if inner.chars().all(|c| matches!(c, 'h' | 'H' | 'm' | 'M' | 's' | 'S')) && !inner.is_empty() {
                    plain.push('h');
                }
            }
            _ => plain.push(ch),
        }
    }
    let lower = plain.to_ascii_lowercase();
    lower.contains('y') || lower.contains('d') || lower.contains('h') || lower.contains("mm") || lower.contains('m') && !lower.contains('0') && !lower.contains('#')
}

/// Serial date -> `YYYY-MM-DD` (and ` HH:MM` when it has a time part).
pub fn serial_to_text(serial: f64, date1904: bool) -> String {
    use time::{Date, Duration, Month};
    let days = serial.floor() as i64;
    let secs = ((serial - serial.floor()) * 86400.0).round() as i64;
    let time = format!("{:02}:{:02}", secs / 3600, (secs % 3600) / 60);
    if days == 0 && !date1904 {
        return if secs > 0 { time } else { "1900-01-00".into() };
    }
    let date = if date1904 {
        Date::from_calendar_date(1904, Month::January, 1).ok().and_then(|d| d.checked_add(Duration::days(days)))
    } else if days == 60 {
        return "1900-02-29".into(); // Excel's fake leap day
    } else if days < 60 {
        Date::from_calendar_date(1899, Month::December, 31).ok().and_then(|d| d.checked_add(Duration::days(days)))
    } else {
        Date::from_calendar_date(1899, Month::December, 30).ok().and_then(|d| d.checked_add(Duration::days(days)))
    };
    let Some(date) = date else { return serial.to_string() };
    let d = format!("{:04}-{:02}-{:02}", date.year(), date.month() as u8, date.day());
    if secs > 0 { format!("{d} {time}") } else { d }
}

// ---------- sheet ----------

fn parse_sheet(name: &str, xml: &str, shared: &[String], styles: &Styles, date1904: bool) -> Result<Sheet, String> {
    let doc = Document::parse(xml).map_err(|e| e.to_string())?;
    let root = doc.root_element();
    let mut sheet = Sheet::new(name);

    // Default row height (pt) for rows without ht.
    let fmt = child(root, "sheetFormatPr");
    let default_row_pt = fmt.and_then(|f| attr_f64(f, "defaultRowHeight")).unwrap_or(15.0);
    let default_row_px = (default_row_pt * 4.0 / 3.0).round();

    if let Some(cols) = child(root, "cols") {
        for col in cols.children().filter(|n| n.has_tag_name((NS_MAIN, "col"))) {
            let (Some(min), Some(max)) = (attr_u32(col, "min"), attr_u32(col, "max")) else { continue };
            let px = if attr_bool(col, "hidden") {
                0.0
            } else if let Some(w) = attr_f64(col, "width") {
                chars_to_px(w, styles.mdw)
            } else {
                continue;
            };
            if (px - model::DEFAULT_COL_PX).abs() < 0.5 {
                continue;
            }
            // `max` is often 16384 for "the rest of the columns": cap it.
            for i in min.max(1)..=max.min(min + 255).min(16384) {
                sheet.col_widths.push(Size { i: i - 1, px });
            }
        }
    }

    if let Some(data) = child(root, "sheetData") {
        let mut next_row = 0u32;
        for row in data.children().filter(|n| n.has_tag_name((NS_MAIN, "row"))) {
            let r = attr_u32(row, "r").map(|r| r - 1).unwrap_or(next_row);
            next_row = r + 1;
            let ht = if attr_bool(row, "hidden") {
                Some(0.0)
            } else {
                attr_f64(row, "ht").map(|pt| (pt * 4.0 / 3.0).round())
            };
            if let Some(px) = ht {
                if (px - model::DEFAULT_ROW_PX).abs() >= 1.0 || attr_bool(row, "customHeight") {
                    sheet.row_heights.push(Size { i: r, px });
                }
            } else if (default_row_px - model::DEFAULT_ROW_PX).abs() >= 1.0 {
                sheet.row_heights.push(Size { i: r, px: default_row_px });
            }
            let mut next_col = 0u32;
            for c in row.children().filter(|n| n.has_tag_name((NS_MAIN, "c"))) {
                let (cr, cc) = c.attribute("r").and_then(model::parse_ref).unwrap_or((r, next_col));
                next_col = cc + 1;
                let (style, is_date) = attr_u32(c, "s")
                    .and_then(|i| styles.xfs.get(i as usize).cloned())
                    .unwrap_or((None, false));
                let v = child(c, "v").and_then(|n| n.text()).unwrap_or("");
                let value = match c.attribute("t") {
                    Some("s") => v.parse::<usize>().ok().and_then(|i| shared.get(i)).cloned().unwrap_or_default(),
                    Some("inlineStr") => child(c, "is").map(rich_text).unwrap_or_default(),
                    Some("b") => if v == "1" { "TRUE".into() } else { "FALSE".into() },
                    Some("e") => v.to_string(),
                    Some("str") => v.to_string(),
                    _ => {
                        if is_date && !v.is_empty() {
                            v.parse::<f64>().map(|n| serial_to_text(n, date1904)).unwrap_or_else(|_| v.into())
                        } else {
                            normalize_number(v)
                        }
                    }
                };
                if value.is_empty() && style.is_none() {
                    continue;
                }
                sheet.cells.push(Cell { r: cr, c: cc, v: value, s: style });
                if sheet.cells.len() > MAX_CELLS {
                    return Err(format!("too many cells (> {MAX_CELLS})"));
                }
            }
        }
    }

    if let Some(mc) = child(root, "mergeCells") {
        for m in mc.children().filter(|n| n.has_tag_name((NS_MAIN, "mergeCell"))) {
            let Some(rf) = m.attribute("ref") else { continue };
            let mut parts = rf.split(':');
            let (Some(a), Some(b)) = (parts.next().and_then(model::parse_ref), parts.next().and_then(model::parse_ref)) else {
                continue;
            };
            sheet.merges.push(Range { r1: a.0.min(b.0), c1: a.1.min(b.1), r2: a.0.max(b.0), c2: a.1.max(b.1) });
        }
    }
    fold_merge_borders(&mut sheet);

    if let Some(pane) = root.descendants().find(|n| n.has_tag_name((NS_MAIN, "pane")))
        && matches!(pane.attribute("state"), Some("frozen") | Some("frozenSplit")) {
            sheet.freeze_cols = attr_f64(pane, "xSplit").unwrap_or(0.0) as u32;
            sheet.freeze_rows = attr_f64(pane, "ySplit").unwrap_or(0.0) as u32;
        }
    let mut print = PrintSetup::default();
    if let Some(ps) = child(root, "pageSetup") {
        print.landscape = ps.attribute("orientation") == Some("landscape");
        let fit = root
            .descendants()
            .find(|n| n.has_tag_name((NS_MAIN, "pageSetUpPr")))
            .is_some_and(|n| attr_bool(n, "fitToPage"));
        print.fit_width = fit && attr_u32(ps, "fitToWidth").unwrap_or(1) == 1;
    }
    if let Some(po) = child(root, "printOptions") {
        print.center = attr_bool(po, "horizontalCentered");
    }
    sheet.print = print;
    sheet.sort_cells();
    Ok(sheet)
}

/// Numbers as Excel shows them by default: `1.0` -> `1`, float noise trimmed (`0.30000000000000004` -> `0.3`).
fn normalize_number(v: &str) -> String {
    match v.parse::<f64>() {
        Ok(n) if n.is_finite() && n.fract() == 0.0 && n.abs() < 1e15 => format!("{}", n as i64),
        Ok(n) if n.is_finite() => {
            // 15 significant digits like Excel, then the shortest text for that value.
            let p: f64 = format!("{n:.14e}").parse().unwrap_or(n);
            let out = format!("{p}");
            if out.len() > 20 { v.to_string() } else { out }
        }
        _ => v.to_string(),
    }
}

/// In the model a merged area is drawn with its top-left cell's style: carry the right / bottom
/// edge borders (set on other cells in Excel) onto it, and drop the hidden cells inside.
fn fold_merge_borders(sheet: &mut Sheet) {
    if sheet.merges.is_empty() {
        return;
    }
    let mut idx: HashMap<(u32, u32), usize> = HashMap::new();
    for (i, c) in sheet.cells.iter().enumerate() {
        idx.insert((c.r, c.c), i);
    }
    let mut drop = vec![false; sheet.cells.len()];
    for m in sheet.merges.clone() {
        let style_at = |r: u32, c: u32| idx.get(&(r, c)).and_then(|&i| sheet.cells[i].s.clone());
        let right = style_at(m.r1, m.c2).and_then(|s| s.br);
        let bottom = style_at(m.r2, m.c1).and_then(|s| s.bb);
        let top_i = match idx.get(&(m.r1, m.c1)) {
            Some(&i) => i,
            None => {
                sheet.cells.push(Cell { r: m.r1, c: m.c1, v: String::new(), s: None });
                drop.push(false);
                let i = sheet.cells.len() - 1;
                idx.insert((m.r1, m.c1), i);
                i
            }
        };
        let s = sheet.cells[top_i].s.get_or_insert_with(Style::default);
        if s.br.is_none() {
            s.br = right;
        }
        if s.bb.is_none() {
            s.bb = bottom;
        }
        if s.is_empty() {
            sheet.cells[top_i].s = None;
        }
        for (&(r, c), &i) in &idx {
            if m.contains(r, c) && (r, c) != (m.r1, m.c1) {
                drop[i] = true;
            }
        }
    }
    let mut k = 0;
    sheet.cells.retain(|_| {
        let keep = !drop[k];
        k += 1;
        keep
    });
}

/// Excel column width (characters, padding included) -> pixels.
fn chars_to_px(w: f64, mdw: f64) -> f64 {
    if w <= 0.0 {
        return 0.0;
    }
    (w * mdw).round().min(2000.0)
}

#[cfg(test)]
mod image_tests {
    use super::*;

    // 2×1 PNG (red, blue).
    const PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAEElEQVR4nGP4z8DAwMDAAAAO/wH/2GZ6bQAAAABJRU5ErkJggg==";

    #[test]
    fn images_roundtrip() {
        let mut sheet = Sheet::new("S");
        sheet.cells.push(Cell { r: 0, c: 0, v: "x".into(), s: None });
        sheet.images.push(model::Image {
            id: "a".into(),
            r: 2,
            c: 1,
            dx: 5.0,
            dy: 3.0,
            w: 200.0,
            h: 100.0,
            data: PNG.into(),
            name: "캡처".into(),
        });
        let bytes = crate::xlsx_write::to_bytes(&Workbook { sheets: vec![sheet] }).unwrap();
        let wb = read(std::io::Cursor::new(bytes)).unwrap();
        let img = &wb.sheets[0].images[0];
        assert_eq!((img.r, img.c, img.dx, img.dy, img.w, img.h), (2, 1, 5.0, 3.0, 200.0, 100.0));
        assert_eq!(crate::b64::decode(&img.data).unwrap(), crate::b64::decode(PNG).unwrap());
        assert_eq!(img.name, "캡처");
        assert_eq!(crate::b64::image_size(&crate::b64::decode(PNG).unwrap()), Some((2, 1)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates() {
        assert_eq!(serial_to_text(45000.0, false), "2023-03-15");
        assert_eq!(serial_to_text(1.0, false), "1900-01-01");
        assert_eq!(serial_to_text(61.0, false), "1900-03-01");
        assert_eq!(serial_to_text(45000.5, false), "2023-03-15 12:00");
        assert_eq!(serial_to_text(0.25, false), "06:00");
        assert!(is_date_format(14, None));
        assert!(is_date_format(200, Some("yyyy-mm-dd")));
        assert!(is_date_format(200, Some("[$-412]yyyy\"년\" m\"월\" d\"일\"")));
        assert!(!is_date_format(200, Some("#,##0")));
        assert!(!is_date_format(200, Some("[Red]#,##0")));
        assert!(!is_date_format(200, Some("0.00%")));
    }

    #[test]
    fn numbers() {
        assert_eq!(normalize_number("1.0"), "1");
        assert_eq!(normalize_number("0.30000000000000004"), "0.3");
        assert_eq!(normalize_number("1234.5"), "1234.5");
        assert_eq!(normalize_number("abc"), "abc");
    }

    #[test]
    fn tint() {
        assert_eq!(apply_tint("#000000", 0.5), "#808080");
        assert_eq!(apply_tint("#FFFFFF", -0.5), "#808080");
        assert_eq!(apply_tint("#4472C4", 0.0), "#4472C4");
    }
}

#[cfg(test)]
mod roundtrip {
    use crate::model::*;

    #[test]
    fn styles_values_sizes_survive() {
        let mut s = Sheet::new("보고서");
        let st = Style {
            b: true,
            i: true,
            fs: Some(14.0),
            fc: Some("#C00000".into()),
            bg: Some("#DDEBF7".into()),
            ha: Some("center".into()),
            va: Some("middle".into()),
            wrap: true,
            bt: Some(Border::thin()),
            bb: Some(Border { s: "medium".into(), c: Some("#FF0000".into()) }),
            ..Default::default()
        };
        s.cells = vec![
            Cell { r: 0, c: 0, v: "제목".into(), s: Some(st.clone()) },
            Cell { r: 1, c: 0, v: "1234.5".into(), s: Some(Style { nf: Some("#,##0.0".into()), ..Default::default() }) },
            Cell { r: 1, c: 1, v: "007".into(), s: None },
            Cell { r: 2, c: 2, v: "줄1\n줄2".into(), s: None },
        ];
        s.merges = vec![Range { r1: 0, c1: 0, r2: 0, c2: 2 }];
        s.col_widths = vec![Size { i: 0, px: 150.0 }];
        s.row_heights = vec![Size { i: 0, px: 40.0 }];
        s.freeze_rows = 1;
        s.print = PrintSetup { landscape: true, fit_width: true, center: true };
        let bytes = crate::xlsx_write::to_bytes(&Workbook { sheets: vec![s.clone()] }).unwrap();
        let back = crate::xlsx_read::read(std::io::Cursor::new(bytes)).unwrap().sheets.remove(0);
        assert_eq!(back.name, "보고서");
        let get = |r, c| back.cells.iter().find(|x| x.r == r && x.c == c).unwrap();
        assert_eq!(get(0, 0).v, "제목");
        assert_eq!(get(0, 0).s.as_ref().unwrap(), &st);
        assert_eq!(get(1, 0).v, "1234.5");
        assert_eq!(get(1, 0).s.as_ref().unwrap().nf.as_deref(), Some("#,##0.0"));
        assert_eq!(get(1, 1).v, "007");
        assert_eq!(get(2, 2).v, "줄1\n줄2");
        assert_eq!(back.merges, s.merges);
        assert_eq!(back.col_widths, s.col_widths);
        assert_eq!(back.row_heights, s.row_heights);
        assert_eq!(back.freeze_rows, 1);
        assert_eq!(back.print, s.print);
    }
}
