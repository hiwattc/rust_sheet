//! rustsheet-cli: fill a template with data and write .xlsx without the GUI (for scripts, cron, CI).
//!
//!   rustsheet-cli list
//!   rustsheet-cli fields <template>
//!   rustsheet-cli generate <template> -o out.xlsx [--data rows.csv|.xlsx|.json] [--set 키=값]...
//!                 [--min-rows N] [--per-row [--name-column 열]] [--name 시트이름]
//!   rustsheet-cli convert <in.xlsx|csv> <out.xlsx|csv>
//!
//! <template>: a built-in id (see `list`), an .xlsx file (its first sheet), or a saved template .json.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use rustsheet_lib::model::{Sheet, Workbook};
use rustsheet_lib::{builtin, csvio, template, xlsx_read, xlsx_write};

const USAGE: &str = "사용법:
  rustsheet-cli list                                   기본 템플릿 목록
  rustsheet-cli sample <기본 템플릿 id> [-o 파일.csv]    예시 데이터 (--data에 쓰는 형식)
  rustsheet-cli fields <템플릿>                        입력 항목과 표 열 (셀 위치·라벨) 보기
  rustsheet-cli spec <템플릿> -o <설계서.xlsx>          양식 설계서(항목 매핑표)를 엑셀로
  rustsheet-cli generate <템플릿> -o <출력.xlsx> [옵션]
      --data <파일>        표 데이터 (csv, tsv, xlsx 첫 시트, json 배열). 첫 행은 열 이름
      --set 키=값          입력 항목 값 (여러 번)
      --values <파일.json> 입력 항목 값 {\"신청자\": \"홍길동\", ...}
      --min-rows N         표 최소 행 수 (기본 0)
      --per-row            데이터 행마다 시트 하나 (열 이름이 같은 입력 항목을 채움)
      --name-column <열>   --per-row 시트 이름으로 쓸 열
      --name <이름>        시트 이름 (기본: 템플릿 이름)
  rustsheet-cli convert <입력.xlsx|csv> <출력.xlsx|csv>

<템플릿>: 기본 템플릿 id, .xlsx 파일(첫 시트), 앱에서 저장한 템플릿 .json";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match run(&args) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("오류: {e}");
            ExitCode::FAILURE
        }
    }
}

fn run(args: &[String]) -> Result<(), String> {
    let Some(cmd) = args.first() else { return Err(USAGE.into()) };
    match cmd.as_str() {
        "list" => {
            for cat in ["신청서", "보고서", "관리·기타"] {
                println!("[{cat}]");
                for t in builtin::LIST.iter().filter(|t| t.category == cat) {
                    println!("  {:<20} {}  - {}", t.id, t.name, t.description);
                }
            }
            Ok(())
        }
        "sample" => {
            let id = args.get(1).ok_or(USAGE)?;
            let text = builtin::sample(id).ok_or_else(|| format!("예시 데이터가 없습니다: {id}"))?;
            match (args.get(2).map(String::as_str), args.get(3)) {
                (Some("-o"), Some(out)) => {
                    // UTF-8 BOM so Excel opens it with Hangul intact.
                    std::fs::write(out, format!("\u{feff}{}\r\n", text.replace('\n', "\r\n"))).map_err(|e| format!("{out}: {e}"))?;
                    println!("저장: {out}");
                }
                _ => println!("{text}"),
            }
            Ok(())
        }
        "fields" => {
            let (sheet, _) = load_template(args.get(1).ok_or(USAGE)?)?;
            let info = template::scan(&sheet);
            println!("입력 항목 ({{{{이름}}}}):");
            println!("  {:<16} {:<18} {:<10} 기본값", "키", "양식 표기", "셀");
            for f in &info.fields {
                println!("  {:<16} {:<18} {:<10} {}", f.name, f.label, f.cells.join(","), f.default);
            }
            if !info.column_specs.is_empty() {
                println!("표 열 ({{{{@열}}}}, --data 첫 행에 '키' 이름을 쓰세요):");
                println!("  {:<16} {:<18} 셀", "키", "양식 머리글");
                for c in &info.column_specs {
                    println!("  {:<16} {:<18} {}", c.name, c.label, c.cell);
                }
            }
            Ok(())
        }
        "spec" => {
            let spec_arg = args.get(1).ok_or(USAGE)?;
            let (sheet, name) = load_template(spec_arg)?;
            let out = match (args.get(2).map(String::as_str), args.get(3)) {
                (Some("-o"), Some(o)) => PathBuf::from(o),
                _ => return Err("-o <설계서.xlsx>가 필요합니다.".into()),
            };
            let sample = builtin::sample(spec_arg).and_then(|t| csvio::parse_table_text(t).ok());
            let spec = builtin::spec_sheet(&name, &sheet, sample.as_deref());
            write_out(&Workbook { sheets: vec![spec] }, &out)?;
            println!("저장: {}", out.display());
            Ok(())
        }
        "generate" => generate(&args[1..]),
        "convert" => {
            let (a, b) = (args.get(1).ok_or(USAGE)?, args.get(2).ok_or(USAGE)?);
            let wb = rustsheet_lib::open_any(Path::new(a)).map_err(|e| e.to_string())?;
            write_out(&wb, Path::new(b))?;
            println!("저장: {b}");
            Ok(())
        }
        "-h" | "--help" | "help" => {
            println!("{USAGE}");
            Ok(())
        }
        _ => Err(USAGE.into()),
    }
}

fn load_template(spec: &str) -> Result<(Sheet, String), String> {
    if let Some(s) = builtin::get(spec) {
        let name = builtin::LIST.iter().find(|b| b.id == spec).map(|b| b.name).unwrap_or(spec);
        return Ok((s, name.to_string()));
    }
    let p = Path::new(spec);
    let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "xlsx" | "xlsm" => {
            let mut wb = xlsx_read::open(p).map_err(|e| format!("{e} ({})", e.detail))?;
            let s = wb.sheets.remove(0);
            let name = s.name.clone();
            Ok((s, name))
        }
        "json" => {
            let text = std::fs::read_to_string(p).map_err(|e| format!("{spec}: {e}"))?;
            let v: serde_json::Value = serde_json::from_str(&text).map_err(|e| format!("{spec}: {e}"))?;
            let sheet_v = v.get("sheet").cloned().unwrap_or(v.clone());
            let s: Sheet = serde_json::from_value(sheet_v).map_err(|e| format!("{spec}: 템플릿 형식이 아닙니다 ({e})"))?;
            let name = v.get("name").and_then(|n| n.as_str()).map(String::from).unwrap_or(s.name.clone());
            Ok((s, name))
        }
        _ => Err(format!("템플릿을 찾을 수 없습니다: {spec} (rustsheet-cli list 참고)")),
    }
}

fn generate(args: &[String]) -> Result<(), String> {
    let spec = args.first().ok_or(USAGE)?;
    let (sheet, tname) = load_template(spec)?;
    let mut out: Option<PathBuf> = None;
    let mut values: HashMap<String, String> = HashMap::new();
    let mut table: Vec<Vec<String>> = vec![];
    let mut min_rows = 0u32;
    let mut per_row = false;
    let mut name_column = None;
    let mut name = tname;
    let mut i = 1;
    let next = |i: &mut usize, flag: &str| -> Result<String, String> {
        *i += 1;
        args.get(*i).cloned().ok_or_else(|| format!("{flag} 다음에 값이 필요합니다."))
    };
    while i < args.len() {
        match args[i].as_str() {
            "-o" | "--out" => out = Some(PathBuf::from(next(&mut i, "-o")?)),
            "--data" => {
                let p = PathBuf::from(next(&mut i, "--data")?);
                let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
                table = if ext == "xlsx" || ext == "xlsm" {
                    let wb = xlsx_read::open(&p).map_err(|e| e.to_string())?;
                    wb.sheets.first().map(csvio::sheet_to_rows).unwrap_or_default()
                } else {
                    let text = csvio::read_text_file(&p).map_err(|e| e.to_string())?;
                    csvio::parse_table_text(&text).map_err(|e| e.to_string())?
                };
            }
            "--set" => {
                let kv = next(&mut i, "--set")?;
                let (k, v) = kv.split_once('=').ok_or_else(|| format!("--set 키=값 형식이어야 합니다: {kv}"))?;
                values.insert(k.trim().to_string(), v.to_string());
            }
            "--values" => {
                let p = next(&mut i, "--values")?;
                let text = std::fs::read_to_string(&p).map_err(|e| format!("{p}: {e}"))?;
                let m: serde_json::Map<String, serde_json::Value> =
                    serde_json::from_str(&text).map_err(|e| format!("{p}: {e}"))?;
                for (k, v) in m {
                    values.insert(k, v.as_str().map(String::from).unwrap_or_else(|| v.to_string()));
                }
            }
            "--min-rows" => min_rows = next(&mut i, "--min-rows")?.parse().map_err(|_| "--min-rows는 숫자입니다.")?,
            "--per-row" => per_row = true,
            "--name-column" => name_column = Some(next(&mut i, "--name-column")?),
            "--name" => name = next(&mut i, "--name")?,
            other => return Err(format!("알 수 없는 옵션: {other}\n\n{USAGE}")),
        }
        i += 1;
    }
    let out = out.ok_or("-o <출력 파일>이 필요합니다.")?;

    // Defaults for fields that were not given (e.g. {{신청일|오늘}}).
    let (today, now) = clock();
    for f in template::scan(&sheet).fields {
        if !values.contains_key(&f.name) && !f.default.is_empty() {
            values.insert(f.name.clone(), template::resolve_default(&f.default, &today, &now));
        }
    }
    let req = template::GenerateRequest {
        template: sheet,
        name,
        values,
        table,
        min_rows,
        per_row,
        name_column,
        today,
        now,
    };
    let sheets = template::generate(&req);
    let n = sheets.len();
    write_out(&Workbook { sheets }, &out)?;
    println!("저장: {} (시트 {n}개)", out.display());
    Ok(())
}

fn write_out(wb: &Workbook, path: &Path) -> Result<(), String> {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    if ext == "csv" || ext == "tsv" {
        let s = wb.sheets.first().ok_or("시트가 없습니다.")?;
        csvio::save_csv(s, path).map_err(|e| e.to_string())
    } else {
        xlsx_write::save(wb, path).map_err(|e| e.to_string())
    }
}

fn clock() -> (String, String) {
    let t = time::OffsetDateTime::now_local().unwrap_or_else(|_| time::OffsetDateTime::now_utc());
    let d = format!("{:04}-{:02}-{:02}", t.year(), t.month() as u8, t.day());
    let n = format!("{d} {:02}:{:02}", t.hour(), t.minute());
    (d, n)
}
