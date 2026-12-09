//! rustsheet-mcp: MCP server (stdio, JSON-RPC 2.0) for Claude Code and other MCP clients.
//!
//! File tools work on .xlsx / .csv without the app. `app_*` tools edit the document open in the
//! RustSheet app live (through the local app bridge), so the user watches the sheet being built
//! and can undo each call with Ctrl+Z.
//!
//!   claude mcp add rustsheet -- /Applications/RustSheet.app/Contents/MacOS/rustsheet-mcp

use std::collections::HashMap;
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};

use rustsheet_lib::bridge::{self, Client};
use rustsheet_lib::model::{Sheet, Workbook};
use rustsheet_lib::sheet_ops::{self, ViewOpts};
use rustsheet_lib::{builtin, csvio, template, xlsx_read, xlsx_write};
use serde_json::{Map, Value, json};

const PROTOCOL: &str = "2025-06-18";

const INSTRUCTIONS: &str = "RustSheet: 엑셀(xlsx) 양식·보고서를 만들고 고치는 도구.
- 사용자가 RustSheet 앱을 열어 두었으면 app_* 도구를 쓰세요: 화면에 바로 보이고 Ctrl+Z로 되돌릴 수 있습니다. 파일만 다룰 때는 read_workbook / create_workbook / edit_workbook.
- 빠르게: 한 번의 edit 호출에 ops를 여러 개(수십 개도 가능) 넣으세요. 표는 op \"table\" 하나로 머리글 서식·테두리·열 너비까지 됩니다.
- 신청서·보고서는 먼저 list_templates로 기본 양식을 확인하고 generate_from_template을 쓰면 가장 빠릅니다.
- 큰 편집(수백 개 op)은 스크립트로 JSON 파일을 만들어 ops_file로 넘기세요. 도면은 box / line / rack op로 (좌표 계산 불필요).
- 만든 뒤에는 app_screenshot으로 화면을 확인하세요.
- 셀 주소는 A1 형식, 행 번호는 1부터, 색은 #RRGGBB, 크기는 px(열 기본 72, 행 기본 22), 글꼴 크기는 pt(기본 11, 맑은 고딕).";

const OPS_DOC: &str = r##"ops: 순서대로 적용되는 편집 목록. 공통: "sheet"(이름 또는 1부터 번호, 생략 시 현재 시트; add_sheet/select_sheet 뒤에는 그 시트).
- {"op":"set","at":"A1","values":[["a","b"],[1,2]],"style":{...}?}  2차원 값 (null=건너뜀, ""=지움). 값 하나/행 하나도 가능
- {"op":"table","at":"A3","rows":[["머리글",...],[...]],"header":true,"border":"all","formats":{"금액":"#,##0"},"headerStyle":{...},"autofit":true}  표 한 번에 (머리글 굵게·#D9E1F2 채우기·가운데, 테두리, 열 너비 자동)
- {"op":"style","range":"A1:D1","style":{"b":true,"i":true,"u":true,"size":14,"font":"맑은 고딕","color":"#C00000","bg":"#FFF2CC","align":"left|center|right","valign":"top|middle|bottom","wrap":true,"format":"#,##0|0.0%|@|yyyy-mm-dd","border":"all|outline|inner|none|top|bottom|left|right","borderStyle":"thin|medium|thick|dashed|dotted|double","borderColor":"#000000"}}  null이면 해당 서식 제거
- {"op":"merge","range":"A1:F1"} / {"op":"unmerge","range":"A1:F1"}  (병합 시 왼쪽 위 값만 남음)
- {"op":"width","cols":"A:C"|"B"|["A","D"],"px":120|"auto"} / {"op":"height","rows":1|"2:5","px":40}
- {"op":"insert_rows","at":5,"count":2} / delete_rows / {"op":"insert_cols","at":"C","count":1} / delete_cols
- {"op":"clear","range":"A1:D9","what":"all|values|styles"} / {"op":"replace","find":"{{이름}}","replace":"홍길동","range":"A1:H40"?}
- {"op":"graph_paper","range":"A1:AN60","size":20,"lines":false}  모눈종이: 범위의 열·행을 정사각형 칸으로 (lines=true면 테두리 없는 칸에 옅은 회색 선 → 인쇄에도 보임). 도면을 그리기 전에 먼저 깔면 좋음
- {"op":"freeze","at":"A4"|"none"} / {"op":"print","landscape":true,"fitWidth":true,"center":true}
- {"op":"image","at":"B20","path":"/abs/shot.png"|"data":"<base64>","width":480?,"height":?,"name":"캡처"?} / {"op":"move_image","id":"img1","at":"D3","width":300} / {"op":"delete_image","id":"img1"}
- {"op":"add_sheet","name":"요약","index":1?} / copy_sheet {"sheet","name"} / rename_sheet {"sheet"?,"name"} / delete_sheet {"sheet"} / select_sheet {"sheet"}
그리기 (셀로 그림: 엑셀에서도 그대로, 손으로 고칠 수 있음):
- {"op":"box","range":"B3:H5","text":"fw-01\n방화벽","fill":"#FF8F8F","color":"#000000","bold":true,"size":9,"line":"thin|medium|thick|dashed|double|none","lineColor":"#262626"}  병합+글자+채우기+테두리 상자
- {"op":"line","path":["F9","F12","M12"],"style":"medium|thin|thick|dashed|dotted|double","color":"#262626"} 또는 {"from":"F9","to":"M12"}(아래로 간 뒤 옆으로)  셀 경계선 위의 선. 점 F9 = F9 셀의 왼쪽 아래 모서리 → 세로선은 열의 왼쪽 경계, 가로선은 행의 아래 경계. 상자(7~9행) 아래에서 시작하면 9행, 13행에서 시작하는 상자 위에서 끝나면 12행
- {"op":"rack","at":"B4","source":{"sheet":"장비 대장","range":"A4:Q40"},"racks":["A-01",...]?,"titles":{"A-01":"WEB/WAS"}?,"units":42,"perRow":4,"uHeight":15,"width":150,"legend":true,"colors":{"서버":"#9DC3E6"}?,"columns":{"rack":"랙","u":"위치(U)","name":"호스트명","detail":"모델","type":"구분","status":"상태"}?}  장비 목록에서 랙 실장도(앞면, 42U)를 그림. 장비 목록 대신 "devices":[{"rack":"A-01","u":"38-39","name":"web01","detail":"R650","type":"서버","status":"운영","color"?}]. 같은 자리를 지우고 다시 그리므로 대장이 바뀌면 같은 op를 다시 보내면 됨. 구분으로 색(서버·DB·GPU·스토리지·스위치·보안·UPS), 상태로 글자색"##;

const OPS_FILE_DOC: &str = "ops를 담은 JSON 파일 경로 (배열 또는 {\"ops\":[...]}). 큰 편집은 스크립트로 파일을 만들어 넘기세요. ops와 같이 주면 파일 → ops 순서로 적용.";

fn tools() -> Value {
    let ops_schema = json!({"type": "array", "description": OPS_DOC, "items": {"type": "object"}});
    let read_props = json!({
        "sheet": {"description": "시트 이름 또는 1부터 번호 (생략: 첫 시트 / 앱에서는 현재 시트)"},
        "range": {"type": "string", "description": "A1:H30, A:C, 2:10 (생략: 사용 범위 전체)"},
        "styles": {"type": "boolean", "description": "셀 서식도 받기 (기본 false)"},
        "max_cells": {"type": "integer", "description": "최대 셀 수 (기본 4000)"}
    });
    let mut file_read = read_props.as_object().unwrap().clone();
    file_read.insert("path".into(), json!({"type": "string", "description": "xlsx / csv 경로"}));
    json!([
        {
            "name": "app_status",
            "description": "실행 중인 RustSheet 앱의 문서 상태: 파일 경로, 저장 여부, 시트 목록(사용 범위), 현재 시트, 선택 영역. 앱 작업 전에 먼저 호출하세요.",
            "inputSchema": {"type": "object", "properties": {}},
            "annotations": {"readOnlyHint": true}
        },
        {
            "name": "app_read",
            "description": "앱에 열린 문서의 값을 행 배열로 읽기 (병합·열 너비·이미지 포함, styles=true면 서식도). selection=true면 사용자가 선택한 영역을 읽습니다.",
            "inputSchema": {"type": "object", "properties": {
                "sheet": read_props["sheet"], "range": read_props["range"], "styles": read_props["styles"], "max_cells": read_props["max_cells"],
                "selection": {"type": "boolean", "description": "사용자가 화면에서 선택한 범위를 읽기"}
            }},
            "annotations": {"readOnlyHint": true}
        },
        {
            "name": "app_edit",
            "description": format!("앱에 열린 문서를 바로 편집 (사용자 화면에 즉시 반영, 시트마다 실행 취소 한 번으로 되돌림). 여러 ops를 한 번에 보내세요.\n{OPS_DOC}"),
            "inputSchema": {"type": "object", "properties": {
                "ops": ops_schema,
                "ops_file": {"type": "string", "description": OPS_FILE_DOC},
                "focus": {"type": "string", "description": "편집 후 화면에서 선택해 보여 줄 범위 (예: A1:F20)"}
            }}
        },
        {
            "name": "app_screenshot",
            "description": "앱에 열린 문서의 한 범위를 그림(PNG)으로 받아 결과를 눈으로 확인 (행·열 머리글 포함, 사용자 화면·선택은 그대로). 표·도면·서식을 만든 뒤 확인용으로 쓰세요.",
            "inputSchema": {"type": "object", "properties": {
                "sheet": {"description": "시트 이름 또는 1부터 번호 (생략: 현재 시트)"},
                "range": {"type": "string", "description": "A1:Q40 (생략: 사용 범위 전체, 그림 포함)"},
                "max_px": {"type": "integer", "description": "긴 변 최대 픽셀 (기본 1600, 400~4000)"},
                "save": {"type": "string", "description": "PNG를 이 경로에도 저장"}
            }},
            "annotations": {"readOnlyHint": true}
        },
        {
            "name": "app_save",
            "description": "앱의 문서를 xlsx로 저장. path를 주면 그 경로로 (다른 이름으로 저장), 생략하면 현재 파일에.",
            "inputSchema": {"type": "object", "properties": {"path": {"type": "string"}}}
        },
        {
            "name": "open_in_app",
            "description": "xlsx/csv 파일을 RustSheet 앱에서 열기 (앱이 꺼져 있으면 실행). path 생략 시 앱만 실행. 앱 문서에 저장 안 한 변경이 있으면 force=true가 필요합니다.",
            "inputSchema": {"type": "object", "properties": {"path": {"type": "string"}, "force": {"type": "boolean"}}}
        },
        {
            "name": "list_templates",
            "description": "기본 양식(서버 자원·권한·방화벽 신청서, 주간 보고, 장애 보고서 등 15종)과 사용자 템플릿 목록.",
            "inputSchema": {"type": "object", "properties": {}},
            "annotations": {"readOnlyHint": true}
        },
        {
            "name": "template_fields",
            "description": "양식의 입력 항목({{이름}}: 라벨·셀·기본값)과 표 열({{@열}})과 예시 데이터. generate_from_template 전에 확인하세요.",
            "inputSchema": {"type": "object", "required": ["template"], "properties": {"template": {"type": "string", "description": "양식 id(server-resource 등), 사용자 템플릿 이름, 또는 양식 xlsx 경로"}}},
            "annotations": {"readOnlyHint": true}
        },
        {
            "name": "generate_from_template",
            "description": "양식에 값과 표 데이터를 채워 시트를 만들기. output(xlsx 경로)에 저장하거나, to_app=true면 앱의 열린 문서에 시트로 추가합니다.",
            "inputSchema": {"type": "object", "required": ["template"], "properties": {
                "template": {"type": "string"},
                "values": {"type": "object", "description": "{\"신청자\":\"홍길동\",...} 입력 항목 값"},
                "table": {"type": "array", "items": {"type": "array"}, "description": "표 데이터, 첫 행은 열 이름 (template_fields의 columns와 같게)"},
                "table_file": {"type": "string", "description": "표 데이터 파일 (csv/xlsx/json) — table 대신"},
                "min_rows": {"type": "integer", "description": "표 행을 최소 이 수만큼 (빈 칸 포함)"},
                "per_row": {"type": "boolean", "description": "데이터 행마다 시트 하나씩"},
                "name_column": {"type": "string", "description": "per_row일 때 시트 이름으로 쓸 열"},
                "name": {"type": "string", "description": "새 시트 이름"},
                "output": {"type": "string", "description": "저장할 xlsx 경로"},
                "to_app": {"type": "boolean", "description": "앱 문서에 시트로 추가"}
            }}
        },
        {
            "name": "read_workbook",
            "description": "xlsx/csv 파일의 값을 행 배열로 읽기 (시트 목록·병합·열 너비·이미지 포함, styles=true면 서식도).",
            "inputSchema": {"type": "object", "required": ["path"], "properties": file_read},
            "annotations": {"readOnlyHint": true}
        },
        {
            "name": "create_workbook",
            "description": format!("새 xlsx 파일을 만들고 ops를 적용해 저장. 이미 있으면 overwrite=true 필요. open=true면 앱에서 엽니다.\n{OPS_DOC}"),
            "inputSchema": {"type": "object", "required": ["path"], "properties": {
                "path": {"type": "string"},
                "sheets": {"type": "array", "items": {"type": "string"}, "description": "시트 이름들 (기본 [\"Sheet1\"])"},
                "ops": ops_schema,
                "ops_file": {"type": "string", "description": OPS_FILE_DOC},
                "overwrite": {"type": "boolean"},
                "open": {"type": "boolean"}
            }}
        },
        {
            "name": "edit_workbook",
            "description": format!("기존 xlsx(또는 csv)를 열어 ops를 적용하고 저장 (output 생략 시 같은 파일, csv는 xlsx로). 오류가 나면 저장하지 않습니다.\n{OPS_DOC}"),
            "inputSchema": {"type": "object", "required": ["path"], "properties": {
                "path": {"type": "string"},
                "ops": ops_schema,
                "ops_file": {"type": "string", "description": OPS_FILE_DOC},
                "output": {"type": "string"},
                "open": {"type": "boolean"}
            }}
        },
        {
            "name": "convert_file",
            "description": "xlsx ↔ csv 변환 (csv는 엑셀 호환 UTF-8 BOM, 첫 시트).",
            "inputSchema": {"type": "object", "required": ["input", "output"], "properties": {"input": {"type": "string"}, "output": {"type": "string"}}}
        }
    ])
}

// ---------- helpers ----------

type R<T> = Result<T, String>;

fn arg<'a>(a: &'a Map<String, Value>, k: &str) -> Option<&'a Value> {
    a.get(k).filter(|v| !v.is_null())
}
fn arg_str<'a>(a: &'a Map<String, Value>, k: &str) -> Option<&'a str> {
    arg(a, k).and_then(|v| v.as_str())
}
fn need_str<'a>(a: &'a Map<String, Value>, k: &str) -> R<&'a str> {
    arg_str(a, k).ok_or_else(|| format!("\"{k}\"가 필요합니다."))
}
fn arg_bool(a: &Map<String, Value>, k: &str) -> bool {
    arg(a, k).and_then(|v| v.as_bool()).unwrap_or(false)
}

fn abs(p: &str) -> PathBuf {
    let p = PathBuf::from(p);
    if p.is_absolute() { p } else { std::env::current_dir().map(|d| d.join(&p)).unwrap_or(p) }
}

fn open_book(p: &Path) -> R<Workbook> {
    rustsheet_lib::open_any(p).map_err(|e| format!("{e} ({})", e.detail))
}

fn write_book(wb: &Workbook, p: &Path) -> R<()> {
    let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    if let Some(dir) = p.parent()
        && !dir.as_os_str().is_empty()
    {
        std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    if ext == "csv" || ext == "tsv" {
        csvio::save_csv(wb.sheets.first().ok_or("시트가 없습니다.")?, p).map_err(|e| e.to_string())
    } else {
        xlsx_write::save(wb, p).map_err(|e| e.to_string())
    }
}

fn ops_of(a: &Map<String, Value>) -> R<Vec<Value>> {
    let mut out = vec![];
    if let Some(f) = arg_str(a, "ops_file") {
        let p = abs(f);
        let t = std::fs::read_to_string(&p).map_err(|e| format!("ops_file을 읽지 못했습니다: {} ({e})", p.display()))?;
        let v: Value = serde_json::from_str(t.trim_start_matches('\u{feff}')).map_err(|e| format!("ops_file JSON 오류: {} ({e})", p.display()))?;
        match v {
            Value::Array(x) => out.extend(x),
            Value::Object(mut m) => match m.remove("ops") {
                Some(Value::Array(x)) => out.extend(x),
                _ => return Err("ops_file은 배열이거나 {\"ops\":[...]} 형식입니다.".into()),
            },
            _ => return Err("ops_file은 배열이거나 {\"ops\":[...]} 형식입니다.".into()),
        }
    }
    out.extend(ops_inline(a)?);
    Ok(out)
}

fn ops_inline(a: &Map<String, Value>) -> R<Vec<Value>> {
    match arg(a, "ops") {
        None => Ok(vec![]),
        Some(Value::Array(v)) => Ok(v.clone()),
        // Some clients send the array as a JSON string.
        Some(Value::String(s)) => serde_json::from_str(s).map_err(|e| format!("ops JSON 오류: {e}")),
        _ => Err("ops는 배열입니다.".into()),
    }
}

fn clock() -> (String, String) {
    let t = time::OffsetDateTime::now_local().unwrap_or_else(|_| time::OffsetDateTime::now_utc());
    let d = format!("{:04}-{:02}-{:02}", t.year(), t.month() as u8, t.day());
    (d.clone(), format!("{d} {:02}:{:02}", t.hour(), t.minute()))
}

fn user_templates() -> Vec<(String, String, String, Sheet)> {
    let mut out = vec![];
    let Some(dir) = bridge::app_data_dir().map(|d| d.join("templates")) else { return out };
    let Ok(rd) = std::fs::read_dir(dir) else { return out };
    for e in rd.flatten() {
        let p = e.path();
        if p.extension().and_then(|x| x.to_str()) != Some("json") {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(&p) else { continue };
        let Ok(v) = serde_json::from_str::<Value>(&text) else { continue };
        let Ok(sheet) = serde_json::from_value::<Sheet>(v["sheet"].clone()) else { continue };
        let id = p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
        out.push((id, v["name"].as_str().unwrap_or("").to_string(), v["description"].as_str().unwrap_or("").to_string(), sheet));
    }
    out
}

/// Built-in id, user template id / name, or a template file (xlsx / json).
fn load_template(spec: &str) -> R<(Sheet, String, Option<&'static str>)> {
    if let Some(s) = builtin::get(spec) {
        let b = builtin::LIST.iter().find(|b| b.id == spec).unwrap();
        return Ok((s, b.name.to_string(), Some(b.id)));
    }
    if let Some(b) = builtin::LIST.iter().find(|b| b.name == spec) {
        return Ok((builtin::get(b.id).unwrap(), b.name.to_string(), Some(b.id)));
    }
    if let Some((_, name, _, sheet)) = user_templates().into_iter().find(|(id, name, _, _)| id == spec || name == spec) {
        return Ok((sheet, name, None));
    }
    let p = abs(spec);
    if p.exists() {
        let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
        if ext == "json" {
            let text = std::fs::read_to_string(&p).map_err(|e| e.to_string())?;
            let v: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
            let s: Sheet = serde_json::from_value(v.get("sheet").cloned().unwrap_or(v.clone())).map_err(|e| e.to_string())?;
            let name = v["name"].as_str().map(String::from).unwrap_or(s.name.clone());
            return Ok((s, name, None));
        }
        let mut wb = open_book(&p)?;
        let s = wb.sheets.remove(0);
        let name = s.name.clone();
        return Ok((s, name, None));
    }
    Err(format!("양식을 찾을 수 없습니다: {spec} (list_templates로 확인)"))
}

fn text(v: impl Into<String>) -> Value {
    json!({"content": [{"type": "text", "text": v.into()}]})
}

fn json_text(v: &Value) -> Value {
    text(serde_json::to_string(v).unwrap_or_default())
}

// ---------- app ----------

struct App {
    client: Client,
}

impl App {
    fn connect() -> R<Self> {
        Ok(Self { client: Client::connect()? })
    }
    fn get(&mut self) -> R<(Workbook, usize, Value)> {
        let v = self.client.call("get", json!({}))?;
        let wb: Workbook = serde_json::from_value(json!({"sheets": v["sheets"]})).map_err(|e| format!("앱 문서 형식 오류: {e}"))?;
        let active = v["active"].as_u64().unwrap_or(0) as usize;
        Ok((wb, active, v))
    }
    fn put(&mut self, wb: &Workbook, active: usize, focus: Option<&str>) -> R<Value> {
        self.client.call("put", json!({"sheets": wb.sheets, "active": active, "focus": focus}))
    }
}

fn status_of(v: &Value, wb: &Workbook) -> Value {
    json!({
        "path": v["path"],
        "dirty": v["dirty"],
        "activeSheet": wb.sheets.get(v["active"].as_u64().unwrap_or(0) as usize).map(|s| s.name.clone()),
        "selection": v["selection"],
        "sheets": wb.sheets.iter().enumerate().map(|(i, s)| json!({
            "index": i + 1,
            "name": s.name,
            "used": if s.cells.is_empty() && s.merges.is_empty() { Value::Null } else {
                json!(sheet_ops::range_text(&rustsheet_lib::model::Range { r1: 0, c1: 0, r2: s.used_rows().max(1) - 1, c2: s.used_cols().max(1) - 1 }))
            },
            "images": s.images.len(),
        })).collect::<Vec<_>>(),
    })
}

/// Launch the app (sibling executable), optionally with a file.
fn launch_app(path: Option<&Path>) -> R<()> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let dir = exe.parent().ok_or("실행 파일 위치를 알 수 없습니다.")?;
    let name = if cfg!(windows) { "rustsheet.exe" } else { "rustsheet" };
    let app = dir.join(name);
    if cfg!(target_os = "macos")
        && let Some(bundle) = app.ancestors().find(|p| p.extension().is_some_and(|e| e == "app"))
    {
        let mut cmd = std::process::Command::new("open");
        cmd.arg("-a").arg(bundle);
        if let Some(p) = path {
            cmd.arg("--args").arg(p);
        }
        cmd.status().map_err(|e| format!("앱을 실행할 수 없습니다: {e}"))?;
        return Ok(());
    }
    if !app.exists() {
        return Err(format!("앱 실행 파일이 없습니다: {}", app.display()));
    }
    let mut cmd = std::process::Command::new(app);
    if let Some(p) = path {
        cmd.arg(p);
    }
    cmd.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    cmd.spawn().map_err(|e| format!("앱을 실행할 수 없습니다: {e}"))?;
    Ok(())
}

fn open_in_app(path: Option<&Path>, force: bool) -> R<String> {
    match App::connect() {
        Ok(mut app) => {
            let Some(p) = path else { return Ok("앱이 이미 실행 중입니다.".into()) };
            app.client.call("open", json!({"path": p, "force": force}))?;
            Ok(format!("앱에서 열었습니다: {}", p.display()))
        }
        Err(_) => {
            launch_app(path)?;
            // Wait for the bridge so the next app_* call works.
            for _ in 0..40 {
                std::thread::sleep(std::time::Duration::from_millis(250));
                if App::connect().is_ok() {
                    return Ok(match path {
                        Some(p) => format!("앱을 실행하고 열었습니다: {}", p.display()),
                        None => "앱을 실행했습니다.".into(),
                    });
                }
            }
            Ok("앱을 실행했습니다 (연결 대기 시간 초과 — 잠시 후 app_status로 확인하세요).".into())
        }
    }
}

// ---------- tools ----------

fn call(name: &str, a: &Map<String, Value>) -> R<Value> {
    match name {
        "app_status" => {
            let mut app = App::connect()?;
            let (wb, _, v) = app.get()?;
            Ok(json_text(&status_of(&v, &wb)))
        }
        "app_read" => {
            let mut app = App::connect()?;
            let (wb, active, v) = app.get()?;
            let sel = v["selectionRange"].as_str().map(String::from);
            let range = if arg_bool(a, "selection") { sel.as_deref() } else { arg_str(a, "range") };
            let view = sheet_ops::view(
                &wb,
                active,
                &ViewOpts {
                    sheet: arg(a, "sheet"),
                    range,
                    styles: arg_bool(a, "styles"),
                    max_cells: arg(a, "max_cells").and_then(|v| v.as_u64()).unwrap_or(4000) as usize,
                },
            )?;
            Ok(json_text(&view))
        }
        "app_edit" => {
            let ops = ops_of(a)?;
            if ops.is_empty() {
                return Err("ops 또는 ops_file이 필요합니다.".into());
            }
            let mut app = App::connect()?;
            let (mut wb, active, v) = app.get()?;
            let base = v["path"].as_str().map(|p| Path::new(p).parent().unwrap_or(Path::new("")).to_path_buf());
            let out = sheet_ops::apply(&mut wb, active, &ops, base.as_deref())?;
            app.put(&wb, out.sheet, arg_str(a, "focus"))?;
            let s = &wb.sheets[out.sheet];
            let mut msg = format!(
                "적용 {}개 op. 현재 시트 '{}' 사용 범위 {}.",
                ops.len(),
                s.name,
                sheet_ops::range_text(&rustsheet_lib::model::Range { r1: 0, c1: 0, r2: s.used_rows().max(1) - 1, c2: s.used_cols().max(1) - 1 })
            );
            if !out.log.is_empty() {
                msg.push_str(&format!(" {}", out.log.join("; ")));
            }
            msg.push_str(" (사용자는 Ctrl+Z로 되돌릴 수 있음, 저장은 app_save)");
            Ok(text(msg))
        }
        "app_screenshot" => {
            let mut app = App::connect()?;
            let (wb, active, _) = app.get()?;
            let sheet = match arg(a, "sheet") {
                None | Some(Value::Null) => active,
                Some(Value::Number(n)) => (n.as_u64().unwrap_or(1).max(1) - 1) as usize,
                Some(v) => {
                    let name = sheet_ops::value_text(v).unwrap_or_default();
                    match name.parse::<usize>() {
                        Ok(n) if !wb.sheets.iter().any(|s| s.name == name) => n.max(1) - 1,
                        _ => wb.sheets.iter().position(|s| s.name == name).ok_or_else(|| {
                            format!("시트가 없습니다: {name} (있는 시트: {})", wb.sheets.iter().map(|s| s.name.as_str()).collect::<Vec<_>>().join(", "))
                        })?,
                    }
                }
            };
            if sheet >= wb.sheets.len() {
                return Err(format!("시트 번호가 범위를 벗어났습니다: {} (시트 {}개)", sheet + 1, wb.sheets.len()));
            }
            let max_px = arg(a, "max_px").and_then(|v| v.as_u64()).unwrap_or(1600).clamp(400, 4000);
            let v = app.client.call("screenshot", json!({"sheet": sheet, "range": arg_str(a, "range"), "maxPx": max_px}))?;
            let png = v["png"].as_str().ok_or("앱이 그림을 보내지 않았습니다.")?;
            let mut note = format!(
                "시트 '{}' {} ({}×{}px, 행·열 머리글 포함)",
                wb.sheets[sheet].name,
                v["range"].as_str().unwrap_or(""),
                v["width"].as_u64().unwrap_or(0),
                v["height"].as_u64().unwrap_or(0)
            );
            if let Some(path) = arg_str(a, "save") {
                let p = abs(path);
                let bytes = rustsheet_lib::b64::decode(png).ok_or("PNG 디코딩 실패")?;
                std::fs::write(&p, bytes).map_err(|e| format!("PNG 저장 실패: {} ({e})", p.display()))?;
                note.push_str(&format!(", 저장: {}", p.display()));
            }
            Ok(json!({"content": [{"type": "image", "data": png, "mimeType": "image/png"}, {"type": "text", "text": note}]}))
        }
        "app_save" => {
            let mut app = App::connect()?;
            let path = arg_str(a, "path").map(abs);
            let v = app.client.call("save", json!({"path": path}))?;
            Ok(text(format!("저장했습니다: {}", v["path"].as_str().unwrap_or(""))))
        }
        "open_in_app" => {
            let p = arg_str(a, "path").map(abs);
            if let Some(p) = &p
                && !p.exists()
            {
                return Err(format!("파일이 없습니다: {}", p.display()));
            }
            Ok(text(open_in_app(p.as_deref(), arg_bool(a, "force"))?))
        }
        "list_templates" => {
            let mut v: Vec<Value> = builtin::LIST
                .iter()
                .map(|b| json!({"id": b.id, "name": b.name, "category": b.category, "description": b.description}))
                .collect();
            for (id, name, desc, _) in user_templates() {
                v.push(json!({"id": id, "name": name, "category": "내 템플릿", "description": desc}));
            }
            Ok(json_text(&json!(v)))
        }
        "template_fields" => {
            let (sheet, name, bid) = load_template(need_str(a, "template")?)?;
            let info = template::scan(&sheet);
            let sample = bid.and_then(builtin::sample).and_then(|t| csvio::parse_table_text(t).ok()).map(|rows| rows.into_iter().take(3).collect::<Vec<_>>());
            Ok(json_text(&json!({
                "name": name,
                "fields": info.fields.iter().map(|f| json!({"key": f.name, "label": f.label, "cells": f.cells, "default": f.default, "multiline": f.multiline})).collect::<Vec<_>>(),
                "columns": info.column_specs.iter().map(|c| json!({"key": c.name, "header": c.label, "cell": c.cell})).collect::<Vec<_>>(),
                "sampleTable": sample,
                "note": "values는 fields의 key로, table 첫 행은 columns의 key로 (번호/# 열은 자동). 기본값 '오늘'은 자동 채움."
            })))
        }
        "generate_from_template" => {
            let (sheet, tname, _) = load_template(need_str(a, "template")?)?;
            let mut values: HashMap<String, String> = HashMap::new();
            if let Some(Value::Object(m)) = arg(a, "values") {
                for (k, v) in m {
                    if let Some(t) = sheet_ops::value_text(v) {
                        values.insert(k.clone(), t);
                    }
                }
            }
            let mut table: Vec<Vec<String>> = match arg(a, "table") {
                Some(Value::Array(rows)) => rows
                    .iter()
                    .map(|r| r.as_array().map(|c| c.iter().map(|v| sheet_ops::value_text(v).unwrap_or_default()).collect()).unwrap_or_default())
                    .collect(),
                _ => vec![],
            };
            if let Some(f) = arg_str(a, "table_file") {
                let p = abs(f);
                let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
                table = if ext == "xlsx" || ext == "xlsm" {
                    xlsx_read::open(&p).map_err(|e| e.to_string())?.sheets.first().map(csvio::sheet_to_rows).unwrap_or_default()
                } else {
                    let t = csvio::read_text_file(&p).map_err(|e| e.to_string())?;
                    csvio::parse_table_text(&t).map_err(|e| e.to_string())?
                };
            }
            let (today, now) = clock();
            for f in template::scan(&sheet).fields {
                if !values.contains_key(&f.name) && !f.default.is_empty() {
                    values.insert(f.name.clone(), template::resolve_default(&f.default, &today, &now));
                }
            }
            let req = template::GenerateRequest {
                template: sheet,
                name: arg_str(a, "name").unwrap_or(&tname).to_string(),
                values,
                table,
                min_rows: arg(a, "min_rows").and_then(|v| v.as_u64()).unwrap_or(0) as u32,
                per_row: arg_bool(a, "per_row"),
                name_column: arg_str(a, "name_column").map(String::from),
                today,
                now,
            };
            let sheets = template::generate(&req);
            let names: Vec<String> = sheets.iter().map(|s| s.name.clone()).collect();
            let mut done = vec![];
            if arg_bool(a, "to_app") {
                let mut app = App::connect()?;
                let (mut wb, _, v) = app.get()?;
                let only_empty = wb.sheets.len() == 1 && wb.sheets[0].cells.is_empty() && wb.sheets[0].merges.is_empty() && v["dirty"] != json!(true);
                if only_empty {
                    wb.sheets.clear();
                }
                let first = wb.sheets.len();
                for mut s in sheets.clone() {
                    let taken: Vec<String> = wb.sheets.iter().map(|x| x.name.clone()).collect();
                    s.name = rustsheet_lib::model::clean_sheet_name(&s.name, &taken);
                    wb.sheets.push(s);
                }
                app.put(&wb, first, None)?;
                done.push("앱 문서에 시트로 추가".to_string());
            }
            if let Some(o) = arg_str(a, "output") {
                let p = abs(o);
                write_book(&Workbook { sheets }, &p)?;
                done.push(format!("저장: {}", p.display()));
            }
            if done.is_empty() {
                return Err("output(저장 경로) 또는 to_app=true가 필요합니다.".into());
            }
            Ok(text(format!("시트 {}개 생성 ({}). {}", names.len(), names.join(", "), done.join(" / "))))
        }
        "read_workbook" => {
            let wb = open_book(&abs(need_str(a, "path")?))?;
            let view = sheet_ops::view(
                &wb,
                0,
                &ViewOpts {
                    sheet: arg(a, "sheet"),
                    range: arg_str(a, "range"),
                    styles: arg_bool(a, "styles"),
                    max_cells: arg(a, "max_cells").and_then(|v| v.as_u64()).unwrap_or(4000) as usize,
                },
            )?;
            Ok(json_text(&view))
        }
        "create_workbook" => {
            let p = abs(need_str(a, "path")?);
            if p.exists() && !arg_bool(a, "overwrite") {
                return Err(format!("이미 있는 파일입니다: {} (덮어쓰려면 overwrite=true, 고치려면 edit_workbook)", p.display()));
            }
            let mut names: Vec<String> = match arg(a, "sheets") {
                Some(Value::Array(v)) => v.iter().filter_map(|x| x.as_str().map(String::from)).collect(),
                _ => vec![],
            };
            if names.is_empty() {
                names.push("Sheet1".into());
            }
            let mut wb = Workbook::default();
            for n in names {
                let taken: Vec<String> = wb.sheets.iter().map(|s| s.name.clone()).collect();
                wb.sheets.push(Sheet::new(rustsheet_lib::model::clean_sheet_name(&n, &taken)));
            }
            let ops = ops_of(a)?;
            let out = sheet_ops::apply(&mut wb, 0, &ops, p.parent())?;
            write_book(&wb, &p)?;
            let mut msg = format!("만들었습니다: {} (시트 {}개, op {}개)", p.display(), wb.sheets.len(), ops.len());
            if !out.log.is_empty() {
                msg.push_str(&format!(". {}", out.log.join("; ")));
            }
            if arg_bool(a, "open") {
                msg.push_str(&format!(". {}", open_in_app(Some(&p), false)?));
            }
            Ok(text(msg))
        }
        "edit_workbook" => {
            let p = abs(need_str(a, "path")?);
            let mut wb = open_book(&p)?;
            let ops = ops_of(a)?;
            let out = sheet_ops::apply(&mut wb, 0, &ops, p.parent())?;
            let mut target = arg_str(a, "output").map(abs).unwrap_or(p.clone());
            if arg_str(a, "output").is_none() && target.extension().is_some_and(|e| e.eq_ignore_ascii_case("csv") || e.eq_ignore_ascii_case("tsv")) {
                target.set_extension("xlsx");
            }
            write_book(&wb, &target)?;
            let mut msg = format!("저장: {} (op {}개)", target.display(), ops.len());
            if !out.log.is_empty() {
                msg.push_str(&format!(". {}", out.log.join("; ")));
            }
            if arg_bool(a, "open") {
                msg.push_str(&format!(". {}", open_in_app(Some(&target), false)?));
            }
            Ok(text(msg))
        }
        "convert_file" => {
            let (i, o) = (abs(need_str(a, "input")?), abs(need_str(a, "output")?));
            let wb = open_book(&i)?;
            write_book(&wb, &o)?;
            Ok(text(format!("저장: {}", o.display())))
        }
        other => Err(format!("알 수 없는 도구: {other}")),
    }
}

// ---------- JSON-RPC loop ----------

fn handle(msg: &Value) -> Option<Value> {
    let id = msg.get("id")?.clone(); // notifications get no response
    let method = msg["method"].as_str().unwrap_or("");
    let result = match method {
        "initialize" => {
            let asked = msg["params"]["protocolVersion"].as_str().unwrap_or(PROTOCOL);
            json!({
                "protocolVersion": if asked.is_empty() { PROTOCOL } else { asked },
                "capabilities": {"tools": {"listChanged": false}},
                "serverInfo": {"name": "rustsheet", "title": "RustSheet", "version": env!("CARGO_PKG_VERSION")},
                "instructions": INSTRUCTIONS,
            })
        }
        "ping" => json!({}),
        "tools/list" => json!({"tools": tools()}),
        "resources/list" => json!({"resources": []}),
        "resources/templates/list" => json!({"resourceTemplates": []}),
        "prompts/list" => json!({"prompts": []}),
        "tools/call" => {
            let name = msg["params"]["name"].as_str().unwrap_or("");
            let empty = Map::new();
            let args = msg["params"]["arguments"].as_object().unwrap_or(&empty);
            match call(name, args) {
                Ok(v) => v,
                Err(e) => json!({"content": [{"type": "text", "text": e}], "isError": true}),
            }
        }
        _ => {
            return Some(json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "message": format!("method not found: {method}")}}));
        }
    };
    Some(json!({"jsonrpc": "2.0", "id": id, "result": result}))
}

fn main() {
    if std::env::args().any(|a| a == "--help" || a == "-h") {
        println!("rustsheet-mcp: RustSheet MCP 서버 (stdio)\n\n  claude mcp add rustsheet -- {}\n", std::env::current_exe().map(|p| p.display().to_string()).unwrap_or_default());
        return;
    }
    let stdin = std::io::stdin();
    let mut out = std::io::stdout().lock();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let reply = match serde_json::from_str::<Value>(&line) {
            Ok(Value::Array(batch)) => {
                let r: Vec<Value> = batch.iter().filter_map(handle).collect();
                if r.is_empty() { None } else { Some(Value::Array(r)) }
            }
            Ok(msg) => handle(&msg),
            Err(e) => Some(json!({"jsonrpc": "2.0", "id": null, "error": {"code": -32700, "message": e.to_string()}})),
        };
        if let Some(r) = reply {
            let _ = writeln!(out, "{}", serde_json::to_string(&r).unwrap_or_default());
            let _ = out.flush();
        }
    }
}
