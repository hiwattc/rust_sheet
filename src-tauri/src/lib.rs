//! RustSheet backend.
//!
//! - `model`      : workbook / sheet / cell / style shared with the frontend
//! - `xlsx_read`  : .xlsx import with styles, merges, sizes (own OOXML parser)
//! - `xlsx_write` : .xlsx export (rust_xlsxwriter)
//! - `csvio`      : CSV / TSV / JSON tables (UTF-8, CP949)
//! - `template`   : `{{field}}` / `{{@column}}` placeholders, form and table generation
//! - `builtin`    : built-in request forms and reports
//! - `sheet_ops`  : batch JSON edits + compact read view (MCP tools)
//! - `draw`       : box / line / rack-elevation ops made of cells
//! - `bridge`     : local link from `rustsheet-mcp` to the open document

pub mod b64;
pub mod bridge;
pub mod builtin;
mod commands;
pub mod csvio;
pub mod draw;
pub mod error;
pub mod model;
pub mod sheet_ops;
pub mod template;
pub mod xlsx_read;
pub mod xlsx_write;

pub use commands::open_any;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "rustsheet=info".into()),
        )
        .try_init();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            commands::open_file,
            commands::save_file,
            commands::read_table_file,
            commands::parse_table,
            commands::scan_template,
            commands::generate,
            commands::list_templates,
            commands::load_template,
            commands::save_template,
            commands::delete_template,
            commands::startup_file,
            commands::builtin_sample,
            commands::template_spec,
            commands::read_image,
            commands::mcp_info,
            bridge::mcp_reply,
            bridge::mcp_set_enabled,
        ])
        .setup(|app| {
            bridge::init(app.handle().clone());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running RustSheet")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                bridge::stop(app);
            }
        });
}
