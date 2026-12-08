// Claude Code (MCP) link: answers rustsheet-mcp requests relayed by the app bridge, and the
// [Claude Code 연결] dialog with the registration command.

import { listen } from "@tauri-apps/api/event";
import { api, errText } from "./ipc";
import { parseRef, refText, type ImageItem, type Range, type SheetData } from "./model";
import { h, modal, toast } from "./ui";

export interface McpHost {
  /** Current document (sheets as data, active index, path, dirty, selection). */
  state(): { sheets: SheetData[]; active: number; path: string | null; dirty: boolean; sel: Range };
  /** Replace the document's sheets (undoable per sheet), switch to `active`, select `focus`. */
  apply(sheets: SheetData[], active: number, focus: Range | null): void;
  save(path: string | null): Promise<string>;
  open(path: string, force: boolean): Promise<void>;
}

/** Picture bytes are left out of `get` (sent back empty = unchanged) to keep each call small. */
function strip(d: SheetData): SheetData {
  return d.images ? { ...d, images: d.images.map((i) => ({ ...i, data: "" })) } : d;
}

function rangeOf(t: string | null | undefined): Range | null {
  if (!t) return null;
  const [a, b] = t.split(":");
  const p = parseRef(a);
  const q = parseRef(b ?? a);
  if (!p || !q) return null;
  return { r1: Math.min(p.r, q.r), c1: Math.min(p.c, q.c), r2: Math.max(p.r, q.r), c2: Math.max(p.c, q.c) };
}

export function startMcpBridge(host: McpHost) {
  let busy = Promise.resolve();
  void listen<{ id: number; kind: string; payload: Record<string, unknown> }>("mcp-request", (ev) => {
    const { id, kind, payload } = ev.payload;
    // One request at a time, in order.
    busy = busy.then(async () => {
      try {
        api.mcpReply(id, true, await handle(host, kind, payload ?? {}));
      } catch (e) {
        api.mcpReply(id, false, null, e instanceof Error ? e.message : errText(e));
      }
    });
  });
}

async function handle(host: McpHost, kind: string, p: Record<string, unknown>): Promise<unknown> {
  switch (kind) {
    case "get": {
      const st = host.state();
      return {
        sheets: st.sheets.map(strip),
        active: st.active,
        path: st.path,
        dirty: st.dirty,
        selection: `${st.sheets[st.active]?.name ?? ""}!${refText(st.sel)}`,
        selectionRange: refText(st.sel),
      };
    }
    case "put": {
      const sheets = (p.sheets as SheetData[]) ?? [];
      if (!sheets.length) throw new Error("시트가 없습니다.");
      // Fill unchanged pictures (empty data) from the current document by id.
      const known = new Map<string, string>();
      for (const s of host.state().sheets) for (const i of s.images ?? []) known.set(i.id, i.data);
      for (const s of sheets) s.images = (s.images ?? []).map((i: ImageItem) => (i.data ? i : { ...i, data: known.get(i.id) ?? "" })).filter((i) => i.data);
      host.apply(sheets, Number(p.active ?? 0), rangeOf(p.focus as string | null));
      return { ok: true };
    }
    case "save":
      return { path: await host.save((p.path as string | null) ?? null) };
    case "open":
      await host.open(String(p.path ?? ""), !!p.force);
      return { ok: true };
    default:
      throw new Error(`unknown request: ${kind}`);
  }
}

// ---------- dialog ----------

function copyRow(label: string, value: string) {
  const code = h("code", { class: "mcp-code", text: value });
  const btn = h("button", { class: "btn", type: "button", text: "복사" });
  btn.addEventListener("click", async () => {
    await navigator.clipboard.writeText(value);
    toast(`${label} 복사했습니다.`);
  });
  return h("div", { class: "mcp-row" }, h("div", { class: "mcp-label", text: label }), h("div", { class: "mcp-copy" }, code, btn));
}

export async function showMcpDialog() {
  let info: { server: string | null; exists: boolean; bridge: boolean } = { server: null, exists: false, bridge: false };
  try {
    info = await api.mcpInfo();
  } catch {
    /* browser preview */
  }
  const server = info.server ?? "/Applications/RustSheet.app/Contents/MacOS/rustsheet-mcp";
  const quoted = /\s/.test(server) ? `"${server}"` : server;
  const json = JSON.stringify({ mcpServers: { rustsheet: { command: server, args: [] } } }, null, 2);
  const body = h(
    "div",
    { class: "mcp" },
    h("p", {
      class: "hint",
      text: "Claude Code가 RustSheet MCP 서버로 엑셀 파일을 만들고 고치거나, 지금 열린 문서를 화면에서 바로 편집합니다. 한 번 등록하면 모든 프로젝트에서 씁니다.",
    }),
    h(
      "div",
      { class: `mcp-status ${info.bridge ? "on" : ""}` },
      info.bridge ? "● 앱 연결 대기 중 — Claude Code의 app_* 도구가 이 창의 문서를 편집합니다" : "○ 앱 연결을 시작하지 못했습니다 (파일 도구는 사용 가능)",
    ),
    copyRow("1. 터미널에서 등록 (권장)", `claude mcp add rustsheet -s user -- ${quoted}`),
    copyRow("또는 프로젝트의 .mcp.json", json),
    h("div", { class: "gsec", text: "2. Claude Code에서 이렇게 요청해 보세요" }),
    h(
      "ul",
      { class: "mcp-ex" },
      ...[
        "RustSheet에 열린 문서에 2026년 1분기 서버 증설 현황 보고서를 만들어 줘 (제목, 요약 표, 합계 행 포함)",
        "servers.csv로 서버 자원 신청서를 만들어서 앱에 추가해 줘. 신청자는 홍길동",
        "지금 선택한 표의 금액 열에 천 단위 쉼표를 넣고 머리글을 진하게 해 줘",
        "report.xlsx의 B열 너비를 넓히고 2행 아래에 '비고' 행을 추가해서 저장해 줘",
        "~/Desktop/chart.png 를 요약 시트 B20에 넣어 줘",
      ].map((t) => h("li", { text: t })),
    ),
    h("div", { class: "gsec", text: "도구" }),
    h(
      "p",
      { class: "hint" },
      "앱: app_status · app_read · app_edit(여러 편집 한 번에, Ctrl+Z로 되돌림) · app_save · open_in_app  /  파일: read_workbook · create_workbook · edit_workbook · convert_file  /  양식: list_templates · template_fields · generate_from_template",
    ),
  );
  if (!info.exists && info.server) body.append(h("p", { class: "hint warn", text: `MCP 서버 파일이 없습니다: ${info.server} (개발 실행 중이면 cargo build --bin rustsheet-mcp)` }));
  modal("Claude Code 연결 (MCP)", body, [["닫기", () => {}, true]], { width: 760 });
}
