//! Tauri commands (IPC surface used by src/ipc.ts).

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::error::{AppError, AppResult};
use crate::model::{Sheet, Workbook};
use crate::template::{self, GenerateRequest, TemplateInfo};
use crate::{builtin, csvio, xlsx_read, xlsx_write};

fn ext(path: &Path) -> String {
    path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase()
}

/// Open .xlsx (all sheets) or .csv / .tsv / .txt (one sheet).
pub fn open_any(path: &Path) -> AppResult<Workbook> {
    match ext(path).as_str() {
        "xlsx" | "xlsm" => xlsx_read::open(path),
        "csv" | "tsv" | "txt" => Ok(Workbook { sheets: vec![csvio::open_csv(path)?] }),
        "xls" => Err(AppError::new(
            "예전 엑셀 형식(.xls)은 열 수 없습니다. 엑셀에서 .xlsx로 저장한 뒤 여세요.",
            path.display(),
        )),
        e => Err(AppError::new("xlsx, csv 파일만 열 수 있습니다.", format!("extension {e}"))),
    }
}

#[tauri::command]
pub fn open_file(path: PathBuf) -> AppResult<Workbook> {
    open_any(&path)
}

/// .xlsx: whole workbook. .csv / .tsv: the given sheet only.
#[tauri::command]
pub fn save_file(path: PathBuf, workbook: Workbook, sheet: usize) -> AppResult<()> {
    match ext(&path).as_str() {
        "csv" | "tsv" | "txt" => {
            let s = workbook.sheets.get(sheet).ok_or_else(|| AppError::new("저장할 시트가 없습니다.", sheet))?;
            csvio::save_csv(s, &path)
        }
        _ => xlsx_write::save(&workbook, &path),
    }
}

/// Data rows for template generation from a file: first sheet of an .xlsx, CSV / TSV, or JSON.
#[tauri::command]
pub fn read_table_file(path: PathBuf) -> AppResult<Vec<Vec<String>>> {
    match ext(&path).as_str() {
        "xlsx" | "xlsm" => {
            let wb = xlsx_read::open(&path)?;
            Ok(wb.sheets.first().map(csvio::sheet_to_rows).unwrap_or_default())
        }
        _ => csvio::parse_table_text(&csvio::read_text_file(&path)?),
    }
}

#[tauri::command]
pub fn parse_table(text: String) -> AppResult<Vec<Vec<String>>> {
    csvio::parse_table_text(&text)
}

#[tauri::command]
pub fn scan_template(sheet: Sheet) -> TemplateInfo {
    template::scan(&sheet)
}

#[tauri::command]
pub fn generate(req: GenerateRequest) -> Vec<Sheet> {
    template::generate(&req)
}

// ---------- template library ----------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateEntry {
    pub id: String,
    pub name: String,
    pub description: String,
    pub builtin: bool,
    /// Gallery group (built-in only; user templates: "").
    #[serde(default)]
    pub category: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredTemplate {
    name: String,
    #[serde(default)]
    description: String,
    sheet: Sheet,
}

fn templates_dir(app: &AppHandle) -> AppResult<PathBuf> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| AppError::new("앱 데이터 폴더를 찾을 수 없습니다.", e))?
        .join("templates");
    std::fs::create_dir_all(&dir).map_err(|e| AppError::new("템플릿 폴더를 만들 수 없습니다.", e))?;
    Ok(dir)
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

#[tauri::command]
pub fn list_templates(app: AppHandle) -> AppResult<Vec<TemplateEntry>> {
    let mut out: Vec<TemplateEntry> = builtin::LIST
        .iter()
        .map(|b| TemplateEntry {
            id: b.id.into(),
            name: b.name.into(),
            description: b.description.into(),
            builtin: true,
            category: b.category.into(),
        })
        .collect();
    let dir = templates_dir(&app)?;
    let mut user = vec![];
    if let Ok(rd) = std::fs::read_dir(&dir) {
        for e in rd.flatten() {
            let p = e.path();
            if ext(&p) != "json" {
                continue;
            }
            let Some(id) = p.file_stem().and_then(|s| s.to_str()).map(String::from) else { continue };
            let Ok(text) = std::fs::read_to_string(&p) else { continue };
            match serde_json::from_str::<StoredTemplate>(&text) {
                Ok(t) => user.push(TemplateEntry {
                    id,
                    name: t.name,
                    description: t.description,
                    builtin: false,
                    category: String::new(),
                }),
                Err(err) => tracing::warn!(path = %p.display(), %err, "skip broken template"),
            }
        }
    }
    user.sort_by(|a, b| a.name.cmp(&b.name));
    out.extend(user);
    Ok(out)
}

#[tauri::command]
pub fn load_template(app: AppHandle, id: String) -> AppResult<Sheet> {
    if let Some(s) = builtin::get(&id) {
        return Ok(s);
    }
    if !valid_id(&id) {
        return Err(AppError::new("템플릿을 찾을 수 없습니다.", id));
    }
    let p = templates_dir(&app)?.join(format!("{id}.json"));
    let text = std::fs::read_to_string(&p).map_err(|e| AppError::new("템플릿을 찾을 수 없습니다.", e))?;
    let t: StoredTemplate = serde_json::from_str(&text).map_err(|e| AppError::new("템플릿 파일이 손상되었습니다.", e))?;
    Ok(t.sheet)
}

/// Save (id = None: new) a user template.
#[tauri::command]
pub fn save_template(
    app: AppHandle,
    id: Option<String>,
    name: String,
    description: String,
    sheet: Sheet,
) -> AppResult<TemplateEntry> {
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err(AppError::new("템플릿 이름을 입력하세요.", "empty name"));
    }
    let id = match id.filter(|i| valid_id(i) && builtin::get(i).is_none()) {
        Some(i) => i,
        None => {
            let ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0);
            format!("user-{ms}")
        }
    };
    let stored = StoredTemplate { name: name.clone(), description: description.clone(), sheet };
    let json = serde_json::to_string_pretty(&stored).map_err(|e| AppError::new("템플릿을 저장하지 못했습니다.", e))?;
    let p = templates_dir(&app)?.join(format!("{id}.json"));
    std::fs::write(&p, json).map_err(|e| AppError::new("템플릿을 저장하지 못했습니다.", e))?;
    Ok(TemplateEntry { id, name, description, builtin: false, category: String::new() })
}

#[tauri::command]
pub fn delete_template(app: AppHandle, id: String) -> AppResult<()> {
    if builtin::get(&id).is_some() || !valid_id(&id) {
        return Err(AppError::new("기본 템플릿은 지울 수 없습니다.", id));
    }
    let p = templates_dir(&app)?.join(format!("{id}.json"));
    std::fs::remove_file(&p).map_err(|e| AppError::new("템플릿을 지우지 못했습니다.", e))
}

/// Example table data for a built-in form (rows, first = column names).
#[tauri::command]
pub fn builtin_sample(id: String) -> AppResult<Option<Vec<Vec<String>>>> {
    builtin::sample(&id).map(csvio::parse_table_text).transpose()
}

/// A sheet documenting a template (fields, cells, labels, table columns, example values).
#[tauri::command]
pub fn template_spec(name: String, sheet: Sheet, sample: Option<Vec<Vec<String>>>) -> Sheet {
    builtin::spec_sheet(&name, &sheet, sample.as_deref())
}

/// Picture file -> {data (base64), w, h} at screen size (Retina screenshots halved).
#[tauri::command]
pub fn read_image(path: String) -> AppResult<serde_json::Value> {
    let bytes = std::fs::read(&path).map_err(|e| AppError::new("이미지를 열 수 없습니다.", format!("{path}: {e}")))?;
    if crate::b64::image_kind(&bytes).is_none() {
        return Err(AppError::new("PNG, JPEG, GIF, BMP 이미지만 넣을 수 있습니다.", path));
    }
    let (w, h) = crate::b64::image_size(&bytes).unwrap_or((200, 100));
    let k = crate::b64::png_density(&bytes);
    let name = std::path::Path::new(&path).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    Ok(serde_json::json!({"data": crate::b64::encode(&bytes), "w": (f64::from(w) / k).round(), "h": (f64::from(h) / k).round(), "name": name}))
}

/// Where `rustsheet-mcp` is (next to the app executable) and whether the app bridge is up.
#[tauri::command]
pub fn mcp_info(app: AppHandle) -> serde_json::Value {
    let exe = std::env::current_exe().ok();
    let name = if cfg!(windows) { "rustsheet-mcp.exe" } else { "rustsheet-mcp" };
    let server = exe.as_ref().and_then(|e| e.parent()).map(|d| d.join(name));
    let bridge = crate::bridge::info_path(&app).and_then(|p| std::fs::read_to_string(p).ok()).is_some();
    serde_json::json!({
        "server": server.as_ref().map(|p| p.display().to_string()),
        "exists": server.as_ref().is_some_and(|p| p.exists()),
        "bridge": bridge,
    })
}

/// File given on the command line ("Open with" / double-click), if any.
#[tauri::command]
pub fn startup_file() -> Option<String> {
    std::env::args().skip(1).find(|a| {
        let p = Path::new(a);
        matches!(ext(p).as_str(), "xlsx" | "xlsm" | "csv" | "tsv") && p.exists()
    })
}
