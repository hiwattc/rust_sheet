//! App bridge: lets `rustsheet-mcp` (Claude Code etc.) read and edit the document open in the app.
//!
//! The app listens on 127.0.0.1 (random port) and writes `{port, token, pid}` to
//! `<app data>/mcp-bridge.json` (owner-only on Unix). A client sends one JSON line
//! `{"token", "kind", "payload"}` and gets one JSON line `{"ok", "data" | "error"}`.
//! The request is relayed to the frontend as the `mcp-request` event; the frontend answers
//! with the `mcp_reply` command. All workbook logic stays in the client (`sheet_ops`), so the
//! bridge only moves JSON: `get` (current workbook), `put` (replace, undoable), `save`, `open`.

use std::collections::HashMap;
use std::hash::{BuildHasher, Hasher};
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Sender, channel};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};

pub const FILE_NAME: &str = "mcp-bridge.json";
const TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Serialize, Deserialize)]
pub struct BridgeInfo {
    pub port: u16,
    pub token: String,
    pub pid: u32,
}

#[derive(Deserialize)]
struct Request {
    token: String,
    kind: String,
    #[serde(default)]
    payload: Value,
}

type Pending = Mutex<HashMap<u64, Sender<Result<Value, String>>>>;

fn pending() -> &'static Pending {
    static P: OnceLock<Pending> = OnceLock::new();
    P.get_or_init(Default::default)
}

static NEXT: AtomicU64 = AtomicU64::new(1);

/// 128-bit random token from the OS-seeded hasher keys (no extra crates).
fn random_token() -> String {
    let mut out = String::new();
    for i in 0..2u64 {
        let mut h = std::collections::hash_map::RandomState::new().build_hasher();
        h.write_u64(i);
        h.write_u128(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
        h.write_u32(std::process::id());
        out.push_str(&format!("{:016x}", h.finish()));
    }
    out
}

pub fn info_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join(FILE_NAME))
}

/// Start listening; failures only disable the bridge (the app keeps working).
pub fn start(app: AppHandle) {
    let listener = match TcpListener::bind("127.0.0.1:0") {
        Ok(l) => l,
        Err(e) => {
            tracing::warn!(%e, "mcp bridge disabled");
            return;
        }
    };
    let Ok(port) = listener.local_addr().map(|a| a.port()) else { return };
    let token = random_token();
    if let Some(path) = info_path(&app) {
        let _ = std::fs::create_dir_all(path.parent().unwrap_or(&path));
        let info = BridgeInfo { port, token: token.clone(), pid: std::process::id() };
        match std::fs::write(&path, serde_json::to_vec(&info).unwrap_or_default()) {
            Ok(()) => {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
                }
                tracing::info!(port, "mcp bridge listening");
            }
            Err(e) => tracing::warn!(%e, "mcp bridge info not written"),
        }
    }
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let (app, token) = (app.clone(), token.clone());
            std::thread::spawn(move || {
                if let Err(e) = serve(stream, &app, &token) {
                    tracing::debug!(%e, "mcp bridge connection");
                }
            });
        }
    });
}

/// Remove the info file on exit (only if it is still ours).
pub fn stop(app: &AppHandle) {
    if let Some(path) = info_path(app)
        && let Ok(text) = std::fs::read_to_string(&path)
        && serde_json::from_str::<BridgeInfo>(&text).is_ok_and(|i| i.pid == std::process::id())
    {
        let _ = std::fs::remove_file(path);
    }
}

fn serve(stream: TcpStream, app: &AppHandle, token: &str) -> std::io::Result<()> {
    stream.set_read_timeout(Some(TIMEOUT))?;
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut writer = stream;
    let mut line = String::new();
    while reader.read_line(&mut line)? > 0 {
        let reply = match serde_json::from_str::<Request>(&line) {
            Err(e) => json!({"ok": false, "error": format!("bad request: {e}")}),
            Ok(r) if r.token != token => json!({"ok": false, "error": "token mismatch"}),
            Ok(r) => match relay(app, &r.kind, r.payload) {
                Ok(data) => json!({"ok": true, "data": data}),
                Err(e) => json!({"ok": false, "error": e}),
            },
        };
        writer.write_all(serde_json::to_string(&reply).unwrap_or_default().as_bytes())?;
        writer.write_all(b"\n")?;
        writer.flush()?;
        line.clear();
    }
    Ok(())
}

fn relay(app: &AppHandle, kind: &str, payload: Value) -> Result<Value, String> {
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = channel();
    pending().lock().map_err(|_| "bridge lock")?.insert(id, tx);
    let sent = app.emit("mcp-request", json!({"id": id, "kind": kind, "payload": payload}));
    let out = match sent {
        Ok(()) => rx.recv_timeout(TIMEOUT).unwrap_or_else(|_| Err("앱이 응답하지 않습니다 (대화상자가 열려 있으면 닫으세요).".into())),
        Err(e) => Err(e.to_string()),
    };
    if let Ok(mut p) = pending().lock() {
        p.remove(&id);
    }
    out
}

/// Frontend's answer to an `mcp-request` event.
#[tauri::command]
pub fn mcp_reply(id: u64, ok: bool, data: Option<Value>, error: Option<String>) {
    if let Some(tx) = pending().lock().ok().and_then(|mut p| p.remove(&id)) {
        let _ = tx.send(if ok { Ok(data.unwrap_or(Value::Null)) } else { Err(error.unwrap_or_else(|| "실패".into())) });
    }
}

// ---------- client side (used by rustsheet-mcp) ----------

/// App data folder as Tauri resolves it for `com.rustsheet.app`, without a Tauri runtime.
pub fn app_data_dir() -> Option<PathBuf> {
    const ID: &str = "com.rustsheet.app";
    let home = std::env::var_os("HOME").map(PathBuf::from);
    if cfg!(target_os = "macos") {
        return home.map(|h| h.join("Library/Application Support").join(ID));
    }
    if cfg!(windows) {
        return std::env::var_os("APPDATA").map(|a| PathBuf::from(a).join(ID));
    }
    std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .or_else(|| home.map(|h| h.join(".local/share")))
        .map(|d| d.join(ID))
}

/// One request to the running app.
pub struct Client {
    reader: BufReader<TcpStream>,
    writer: TcpStream,
    token: String,
}

impl Client {
    pub fn connect() -> Result<Self, String> {
        let path = app_data_dir().ok_or("앱 데이터 폴더를 찾을 수 없습니다.")?.join(FILE_NAME);
        let text = std::fs::read_to_string(&path).map_err(|_| "RustSheet 앱이 실행 중이 아닙니다. 앱을 먼저 실행하세요 (open_in_app 도구로 열 수도 있습니다).".to_string())?;
        let info: BridgeInfo = serde_json::from_str(&text).map_err(|e| format!("{}: {e}", path.display()))?;
        let stream = TcpStream::connect_timeout(&([127, 0, 0, 1], info.port).into(), Duration::from_secs(2))
            .map_err(|_| "RustSheet 앱에 연결할 수 없습니다. 앱이 종료되었으면 다시 실행하세요.".to_string())?;
        stream.set_read_timeout(Some(TIMEOUT + Duration::from_secs(5))).ok();
        Ok(Self { reader: BufReader::new(stream.try_clone().map_err(|e| e.to_string())?), writer: stream, token: info.token })
    }

    pub fn call(&mut self, kind: &str, payload: Value) -> Result<Value, String> {
        let req = json!({"token": self.token, "kind": kind, "payload": payload});
        let mut line = serde_json::to_string(&req).map_err(|e| e.to_string())?;
        line.push('\n');
        self.writer.write_all(line.as_bytes()).map_err(|e| e.to_string())?;
        let mut resp = String::new();
        self.reader.read_line(&mut resp).map_err(|e| format!("앱 응답을 읽지 못했습니다: {e}"))?;
        let v: Value = serde_json::from_str(&resp).map_err(|e| format!("앱 응답 형식 오류: {e}"))?;
        if v["ok"].as_bool() == Some(true) {
            Ok(v["data"].clone())
        } else {
            Err(v["error"].as_str().unwrap_or("앱 오류").to_string())
        }
    }
}
