import "./styles/app.css";

import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";

import { NUMBER_FORMATS, isNumber } from "./format";
import { Grid, ZOOM_MAX, ZOOM_MIN } from "./grid";
import { I } from "./icons";
import { api, errText, type TemplateEntry } from "./ipc";
import { DEFAULT_PT, Sheet, norm, parseRef, refText, uniqueSheetName, type SheetData, type Style } from "./model";
import * as ops from "./ops";
import { showArchitecture } from "./about";
import { showGraphPaper } from "./graph-paper";
import { mcpState, mountMcpChip, refreshMcp, setMcpEnabled, showMcpDialog, startMcpBridge } from "./mcp";
import { showGallery, showGenerate, showSaveTemplate, showSpec } from "./templates-ui";
import { alertBox, askSave, colorMenu, confirmBox, h, menuFrom, modal, promptBox, showMenu, toast, type MenuItem } from "./ui";

const inTauri = "__TAURI_INTERNALS__" in window;
const isMac = navigator.platform.toUpperCase().includes("MAC");
const MOD = isMac ? "⌘" : "Ctrl+";

// ---------- document state ----------

const doc = {
  sheets: [new Sheet("Sheet1")] as Sheet[],
  active: 0,
  path: null as string | null,
  dirty: false,
  /** The user template a raw template sheet came from ([템플릿으로 저장] overwrites it). */
  templateOf: new WeakMap<Sheet, { id: string; name: string; description: string }>(),
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const grid = new Grid($("grid"), {
  onSelect: () => syncUI(),
  onChange: () => setDirty(true),
  onContextMenu: (x, y, kind) => contextMenu(x, y, kind),
  onStatus: (m) => flashStatus(m),
  onZoom: (z) => zoomChanged(z),
});

// ---------- zoom ----------

const ZOOM_STEPS = [0.25, 0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];
const zoomBtn = h("button", { class: "zoom-chip", type: "button", title: "확대/축소 (Ctrl+휠, ⌘/Ctrl + = - 0)", text: "100%" });

function zoomChanged(z: number) {
  zoomBtn.textContent = `${Math.round(z * 100)}%`;
  try {
    localStorage.setItem("rs.zoom", String(z));
  } catch {
    /* private mode */
  }
}

/** Next preset step in or out (Excel-like). */
function zoomStep(dir: 1 | -1) {
  const z = grid.zoom;
  const next = dir > 0 ? ZOOM_STEPS.find((v) => v > z + 0.001) : [...ZOOM_STEPS].reverse().find((v) => v < z - 0.001);
  grid.setZoom(next ?? (dir > 0 ? ZOOM_MAX : ZOOM_MIN));
}

function zoomMenu(): MenuItem[] {
  return [
    { label: "확대", key: `${MOD}+`, action: () => zoomStep(1) },
    { label: "축소", key: `${MOD}-`, action: () => zoomStep(-1) },
    { label: "100%로", key: `${MOD}0`, action: () => grid.setZoom(1) },
    { sep: true },
    ...[2, 1.5, 1.25, 1, 0.75, 0.5].map((v) => ({ label: `${v * 100}%`, checked: Math.abs(grid.zoom - v) < 0.005, action: () => grid.setZoom(v) })),
  ];
}

document.querySelector("footer.bottom")!.append(zoomBtn);
{
  let z0 = 1;
  try {
    z0 = Number(localStorage.getItem("rs.zoom")) || 1;
  } catch {
    /* private mode */
  }
  grid.setZoom(z0);
}
zoomBtn.addEventListener("mousedown", (e) => e.preventDefault());
zoomBtn.addEventListener("click", () => {
  const r = zoomBtn.getBoundingClientRect();
  showMenu(r.left, r.top - 8 - 26 * 9, zoomMenu());
});

const cur = () => doc.sheets[doc.active];

function setDirty(v: boolean) {
  doc.dirty = v;
  updateTitle();
}

function docName() {
  if (!doc.path) return "새 문서";
  return doc.path.split(/[\\/]/).pop() ?? doc.path;
}

function updateTitle() {
  const t = `${docName()}${doc.dirty ? " •" : ""} — RustSheet`;
  document.title = t;
  $("doc-name").textContent = `${docName()}${doc.dirty ? " • 저장 안 됨" : ""}`;
  if (inTauri) getCurrentWindow().setTitle(t).catch(() => {});
}

function switchSheet(i: number) {
  grid.commitIfEditing();
  doc.active = Math.max(0, Math.min(doc.sheets.length - 1, i));
  grid.setSheet(cur());
  renderTabs();
  grid.focus();
}

function loadWorkbook(sheets: SheetData[], path: string | null) {
  doc.sheets = sheets.length ? sheets.map((d) => Sheet.from(d)) : [new Sheet("Sheet1")];
  doc.active = 0;
  doc.path = path;
  setDirty(false);
  switchSheet(0);
}

/** Add generated / imported sheets; an untouched empty first sheet is replaced. */
function addSheets(datas: SheetData[]) {
  if (!datas.length) return;
  grid.commitIfEditing();
  const replaceEmpty = doc.sheets.length === 1 && cur().isEmpty() && !doc.dirty;
  if (replaceEmpty) doc.sheets = [];
  const first = doc.sheets.length;
  for (const d of datas) {
    const name = uniqueSheetName(d.name, doc.sheets.map((s) => s.name));
    doc.sheets.push(Sheet.from({ ...d, name }));
  }
  setDirty(true);
  switchSheet(first);
}

// ---------- files ----------

const XLSX_FILTER = [{ name: "Excel 통합 문서", extensions: ["xlsx"] }];

async function confirmDiscard(): Promise<boolean> {
  grid.commitIfEditing();
  if (!doc.dirty) return true;
  const a = await askSave(docName());
  if (a === "cancel") return false;
  if (a === "save") return await save();
  return true;
}

async function openPath(path: string) {
  try {
    const wb = await api.openFile(path);
    const isXlsx = /\.xlsx$|\.xlsm$/i.test(path);
    loadWorkbook(wb.sheets, isXlsx ? path : null);
    if (!isXlsx) {
      doc.path = null;
      setDirty(true);
      toast(`'${path.split(/[\\/]/).pop()}'을 열었습니다. 저장하면 엑셀(xlsx)로 저장합니다.`);
    }
  } catch (e) {
    alertBox("열 수 없음", errText(e));
  }
}

async function openFile() {
  if (!(await confirmDiscard())) return;
  const p = await openDialog({
    multiple: false,
    filters: [{ name: "엑셀·CSV", extensions: ["xlsx", "xlsm", "csv", "tsv", "txt"] }],
  });
  if (typeof p === "string") await openPath(p);
}

async function importSheets() {
  const p = await openDialog({ multiple: false, filters: [{ name: "엑셀·CSV", extensions: ["xlsx", "xlsm", "csv", "tsv"] }] });
  if (typeof p !== "string") return;
  try {
    const wb = await api.openFile(p);
    addSheets(wb.sheets);
    toast(`시트 ${wb.sheets.length}개를 가져왔습니다.`);
  } catch (e) {
    alertBox("가져올 수 없음", errText(e));
  }
}

function workbookData() {
  return { sheets: doc.sheets.map((s) => s.toData()) };
}

async function writeTo(path: string): Promise<boolean> {
  try {
    await api.saveFile(path, workbookData(), doc.active);
    return true;
  } catch (e) {
    alertBox("저장할 수 없음", errText(e));
    return false;
  }
}

function savedToast(path: string, what = "저장했습니다") {
  const name = path.split(/[\\/]/).pop();
  toast(`${what}: ${name}`, inTauri ? { label: "폴더 열기", run: () => revealItemInDir(path).catch(() => {}) } : undefined);
}

async function save(): Promise<boolean> {
  grid.commitIfEditing();
  if (!doc.path) return saveAs();
  if (!(await writeTo(doc.path))) return false;
  setDirty(false);
  savedToast(doc.path);
  return true;
}

function suggestedName() {
  if (doc.path) return docName();
  const first = doc.sheets[0]?.name ?? "문서";
  return `${first.replace(/[\\/:*?"<>|]/g, "_")}.xlsx`;
}

async function saveAs(): Promise<boolean> {
  grid.commitIfEditing();
  const p = await saveDialog({ defaultPath: suggestedName(), filters: XLSX_FILTER });
  if (!p) return false;
  const path = /\.xlsx$/i.test(p) ? p : `${p}.xlsx`;
  if (!(await writeTo(path))) return false;
  doc.path = path;
  setDirty(false);
  savedToast(path);
  return true;
}

/** A copy as .xlsx without changing the open document (e.g. one sheet only). */
async function exportXlsx(onlyCurrent: boolean) {
  grid.commitIfEditing();
  const base = onlyCurrent ? `${cur().name}.xlsx` : suggestedName();
  const p = await saveDialog({ defaultPath: base.replace(/[\\/:*?"<>|]/g, "_"), filters: XLSX_FILTER });
  if (!p) return;
  const path = /\.xlsx$/i.test(p) ? p : `${p}.xlsx`;
  try {
    const wb = onlyCurrent ? { sheets: [cur().toData()] } : workbookData();
    await api.saveFile(path, wb, 0);
    savedToast(path, "엑셀로 내보냈습니다");
  } catch (e) {
    alertBox("내보낼 수 없음", errText(e));
  }
}

async function exportCsv() {
  grid.commitIfEditing();
  const p = await saveDialog({
    defaultPath: `${cur().name.replace(/[\\/:*?"<>|]/g, "_")}.csv`,
    filters: [{ name: "CSV (UTF-8, 엑셀 호환)", extensions: ["csv"] }],
  });
  if (!p) return;
  const path = /\.(csv|tsv)$/i.test(p) ? p : `${p}.csv`;
  try {
    await api.saveFile(path, workbookData(), doc.active);
    savedToast(path, "CSV로 내보냈습니다");
  } catch (e) {
    alertBox("내보낼 수 없음", errText(e));
  }
}

async function newDocument() {
  if (!(await confirmDiscard())) return;
  loadWorkbook([], null);
}

// ---------- templates ----------

function openGallery() {
  grid.commitIfEditing();
  showGallery({
    blank: () => addSheets([{ ...new Sheet(uniqueSheetName(`Sheet${doc.sheets.length + 1}`, doc.sheets.map((s) => s.name))).toData() }]),
    use: async (sheet, name, key) => {
      const out = await showGenerate(sheet, name, key);
      if (out) {
        addSheets(out);
        toast(out.length > 1 ? `시트 ${out.length}개를 만들었습니다.` : `'${out[0].name}' 시트를 만들었습니다.`, {
          label: "엑셀로 저장",
          run: () => save(),
        });
      }
    },
    addSheet: (sheet) => addSheets([sheet]),
    openRaw: (sheet, entry: TemplateEntry) => {
      addSheets([{ ...sheet, name: `${entry.name} (원본)` }]);
      if (!entry.builtin) doc.templateOf.set(cur(), { id: entry.id, name: entry.name, description: entry.description });
      toast("양식 원본입니다. 고친 뒤 [양식 → 현재 시트를 템플릿으로 저장]으로 저장하세요.");
    },
  });
}

async function fillCurrent() {
  grid.commitIfEditing();
  const s = cur();
  const info = await api.scanTemplate(s.toData());
  if (!info.fields.length && !info.columns.length) {
    alertBox("양식 채우기", "이 시트에는 입력 항목이 없습니다. 셀에 {{신청자}}, 표 행에 {{@서버명}}처럼 입력 항목을 넣으면 양식으로 쓸 수 있습니다.");
    return;
  }
  const out = await showGenerate(s.toData(), s.name.replace(/\s*\(원본\)$/, ""), `sheet:${s.name}`);
  if (out) addSheets(out);
}

function specCurrent() {
  grid.commitIfEditing();
  const s = cur();
  const name = s.name.replace(/\s*\(원본\)$/, "");
  showSpec(s.toData(), name, `sheet:${s.name}`, (sheet) => addSheets([sheet]));
}

function saveAsTemplate() {
  grid.commitIfEditing();
  const s = cur();
  const existing = doc.templateOf.get(s);
  const data = s.toData();
  data.name = data.name.replace(/\s*\(원본\)$/, "");
  showSaveTemplate(data, existing);
}

async function insertPlaceholder(kind: "field" | "column") {
  const name = await promptBox(
    kind === "field" ? "입력 항목 넣기" : "표 열 넣기",
    kind === "field" ? "항목 이름 (예: 신청자, 신청일|오늘)" : "열 이름 (예: 서버명, IP, # = 번호)",
  );
  if (!name?.trim()) return;
  const s = cur();
  const ph = kind === "field" ? `{{${name.trim()}}}` : `{{@${name.trim()}}}`;
  grid.setValue(s.active.r, s.active.c, s.value(s.active.r, s.active.c) + ph);
  grid.focus();
}

// ---------- toolbar ----------

const tb: Record<string, HTMLElement> = {};

function tbtn(id: string, icon: string, title: string, action: () => void, extra = "") {
  const b = h("button", { class: `tb ${extra}`, type: "button", title, "aria-label": title, html: icon });
  b.addEventListener("mousedown", (e) => e.preventDefault()); // keep grid focus
  b.addEventListener("click", () => {
    action();
    if (!document.querySelector(".overlay")) grid.focus();
  });
  tb[id] = b;
  return b;
}

const sep = () => h("span", { class: "tb-sep" });

function buildToolbar() {
  const bar = $("toolbar");
  const size = h("select", { class: "tb-select", title: "글꼴 크기", "aria-label": "글꼴 크기" });
  for (const n of [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36]) size.append(h("option", { value: n, text: String(n) }));
  size.addEventListener("change", () => {
    ops.setProp(grid, "fs", Number(size.value) === DEFAULT_PT ? undefined : Number(size.value));
    grid.focus();
  });
  tb.size = size;
  const nf = h("select", { class: "tb-select wide", title: "표시 형식", "aria-label": "표시 형식" });
  NUMBER_FORMATS.forEach((f, i) => nf.append(h("option", { value: i, text: f.label })));
  nf.addEventListener("change", () => {
    ops.setProp(grid, "nf", NUMBER_FORMATS[Number(nf.value)].nf);
    grid.focus();
  });
  tb.nf = nf;

  const fontColor = tbtn("fc", I.fontColor + '<span class="bar" id="fc-bar"></span>', "글자 색", () =>
    colorMenu(fontColor, "자동 (검정)", (c) => {
      lastFc = c;
      ops.setProp(grid, "fc", c);
      grid.focus();
    }),
    "color",
  );
  const fill = tbtn("bg", I.fill + '<span class="bar" id="bg-bar"></span>', "채우기 색", () =>
    colorMenu(fill, "채우기 없음", (c) => {
      lastBg = c;
      ops.setProp(grid, "bg", c);
      grid.focus();
    }),
    "color",
  );
  const borderBtn = tbtn("border", I.border + I.caret, "테두리", () =>
    menuFrom(borderBtn, [
      { label: "모든 테두리", action: () => ops.borders(grid, "all") },
      { label: "바깥쪽 테두리", action: () => ops.borders(grid, "outer") },
      { label: "굵은 바깥쪽 테두리", action: () => ops.borders(grid, "thickOuter") },
      { label: "안쪽 테두리", action: () => ops.borders(grid, "inner") },
      { sep: true },
      { label: "위쪽 테두리", action: () => ops.borders(grid, "top") },
      { label: "아래쪽 테두리", action: () => ops.borders(grid, "bottom") },
      { label: "왼쪽 테두리", action: () => ops.borders(grid, "left") },
      { label: "오른쪽 테두리", action: () => ops.borders(grid, "right") },
      { label: "아래쪽 이중 테두리", action: () => ops.borders(grid, "bottom", { s: "double" }) },
      { sep: true },
      { label: "테두리 없음", action: () => ops.borders(grid, "none") },
    ]),
    "wide",
  );

  bar.append(
    tbtn("new", I.new, "새로 만들기 · 양식에서 생성", openGallery, "label-btn"),
    tbtn("open", I.open, `열기 (${MOD}O)`, openFile),
    tbtn("save", I.save, `저장 (${MOD}S)`, save),
    tbtn("excel", I.excel, "엑셀로 내보내기 (사본)", () => exportXlsx(false)),
    sep(),
    tbtn("undo", I.undo, `실행 취소 (${MOD}Z)`, undo),
    tbtn("redo", I.redo, `다시 실행 (${MOD}Y)`, redo),
    sep(),
    size,
    tbtn("b", "<b>가</b>", `굵게 (${MOD}B)`, () => ops.toggle(grid, "b"), "txt"),
    tbtn("i", "<i>가</i>", `기울임 (${MOD}I)`, () => ops.toggle(grid, "i"), "txt"),
    tbtn("u", "<u>가</u>", `밑줄 (${MOD}U)`, () => ops.toggle(grid, "u"), "txt"),
    tbtn("st", "<s>가</s>", "취소선", () => ops.toggle(grid, "st"), "txt"),
    fontColor,
    fill,
    sep(),
    tbtn("left", I.alignLeft, "왼쪽 맞춤", () => toggleAlign("ha", "left")),
    tbtn("center", I.alignCenter, "가운데 맞춤", () => toggleAlign("ha", "center")),
    tbtn("right", I.alignRight, "오른쪽 맞춤", () => toggleAlign("ha", "right")),
    tbtn("top", I.vTop, "위쪽 맞춤", () => toggleAlign("va", "top")),
    tbtn("middle", I.vMiddle, "세로 가운데 맞춤", () => toggleAlign("va", "middle")),
    tbtn("bottom", I.vBottom, "아래쪽 맞춤", () => toggleAlign("va", "bottom")),
    tbtn("wrap", I.wrap, "자동 줄 바꿈", () => ops.setProp(grid, "wrap", !cur().style(cur().active.r, cur().active.c)?.wrap || undefined)),
    sep(),
    borderBtn,
    tbtn("merge", I.merge, "셀 병합 / 해제", toggleMerge),
    nf,
    sep(),
    tbtn("fill-form", I.form + "<span>양식 채우기</span>", "현재 시트의 입력 항목을 채워 새 시트 만들기", fillCurrent, "label-btn"),
    tbtn("save-tpl", I.template + "<span>템플릿 저장</span>", "현재 시트를 템플릿으로 저장", saveAsTemplate, "label-btn"),
  );
  tb.new.innerHTML = I.new + "<span>새로 만들기</span>";
}

let lastFc: string | undefined;
let lastBg: string | undefined;

function toggleAlign(k: "ha" | "va", v: string) {
  const st = cur().style(cur().active.r, cur().active.c);
  const next = st?.[k] === v ? undefined : v;
  if (k === "ha") ops.setProp(grid, "ha", next as Style["ha"]);
  else ops.setProp(grid, "va", next as Style["va"]);
}

async function toggleMerge() {
  if (ops.hasMerge(grid)) {
    ops.unmerge(grid);
    return;
  }
  if (ops.mergeLosesData(grid)) {
    const ok = await confirmBox("셀 병합", "병합하면 왼쪽 위 값만 남고 나머지 값은 지워집니다. 계속할까요?", "병합");
    if (!ok) return;
  }
  ops.merge(grid);
  grid.focus();
}

function undo() {
  if (grid.isEditing()) return;
  if (cur().undo()) grid.changed();
}

function redo() {
  if (grid.isEditing()) return;
  if (cur().redo()) grid.changed();
}

// ---------- menus ----------

function buildMenus() {
  const nav = $("menus");
  const menus: [string, () => MenuItem[]][] = [
    [
      "파일",
      () => [
        { label: "새로 만들기 · 양식에서 생성…", action: openGallery },
        { label: "새 문서", key: `${MOD}N`, action: newDocument },
        { label: "열기…", key: `${MOD}O`, action: openFile },
        { label: "다른 파일의 시트 가져오기…", action: importSheets },
        { sep: true },
        { label: "저장", key: `${MOD}S`, action: save },
        { label: "다른 이름으로 저장…", key: isMac ? "⇧⌘S" : "Ctrl+Shift+S", action: saveAs },
        { label: "엑셀로 내보내기 (모든 시트)…", action: () => exportXlsx(false) },
        { label: "엑셀로 내보내기 (현재 시트만)…", action: () => exportXlsx(true) },
        { label: "CSV로 내보내기 (현재 시트)…", action: exportCsv },
        { sep: true },
        { label: "인쇄 설정 (현재 시트)…", action: printSetup },
      ],
    ],
    [
      "편집",
      () => [
        { label: "실행 취소", key: `${MOD}Z`, action: undo, disabled: !cur().canUndo() },
        { label: "다시 실행", key: isMac ? "⇧⌘Z" : "Ctrl+Y", action: redo, disabled: !cur().canRedo() },
        { sep: true },
        { label: "잘라내기", key: `${MOD}X`, action: () => document.execCommand("cut") },
        { label: "복사", key: `${MOD}C`, action: () => document.execCommand("copy") },
        { label: "붙여넣기", key: `${MOD}V`, action: () => toast(`붙여넣기는 ${MOD}V를 누르세요.`) },
        { sep: true },
        { label: "아래로 채우기", key: `${MOD}D`, action: () => key("d") },
        { label: "오른쪽으로 채우기", key: `${MOD}R`, action: () => key("r") },
        { sep: true },
        { label: "내용 지우기", key: "Delete", action: () => grid.clearValues() },
        { label: "서식 지우기", action: () => ops.clearFormat(grid) },
        { label: "모두 지우기", action: () => ops.clearAll(grid) },
        { sep: true },
        { label: "찾기 / 바꾸기…", key: `${MOD}F`, action: findReplace },
      ],
    ],
    [
      "삽입",
      () => [
        { label: "위에 행 삽입", action: () => ops.insertRows(grid, false) },
        { label: "아래에 행 삽입", action: () => ops.insertRows(grid, true) },
        { label: "왼쪽에 열 삽입", action: () => ops.insertCols(grid, false) },
        { label: "오른쪽에 열 삽입", action: () => ops.insertCols(grid, true) },
        { sep: true },
        { label: "행 삭제", action: () => ops.deleteRows(grid) },
        { label: "열 삭제", action: () => ops.deleteCols(grid) },
        { sep: true },
        { label: "그림 (이미지 파일)…", action: insertImageFile },
        { label: `그림 붙여넣기: 화면 캡처 후 ${MOD}V`, action: () => toast(`화면을 캡처해 클립보드에 복사한 뒤 셀을 선택하고 ${MOD}V를 누르세요.`) },
        { sep: true },
        { label: "새 시트", action: addBlankSheet },
      ],
    ],
    [
      "서식",
      () => [
        { label: "셀 병합", action: () => ops.merge(grid) },
        { label: "행 단위로 병합", action: () => ops.merge(grid, "across") },
        { label: "병합 해제", action: () => ops.unmerge(grid) },
        { sep: true },
        { label: "열 너비…", action: () => sizeDialog("col") },
        { label: "행 높이…", action: () => sizeDialog("row") },
        { label: "열 너비 자동 맞춤", action: autofitSelection },
        { label: "모눈종이 만들기 (정사각형 칸)…", action: () => showGraphPaper(grid) },
        { sep: true },
        {
          label: "글꼴",
          sub: ["맑은 고딕", "돋움", "굴림", "바탕", "나눔고딕", "Arial", "Calibri", "Consolas"].map((f) => ({
            label: f,
            action: () => ops.setProp(grid, "fnm", f === "맑은 고딕" ? undefined : f),
          })),
        },
        { label: "글자 색 최근", action: () => ops.setProp(grid, "fc", lastFc), disabled: !lastFc },
        { label: "채우기 색 최근", action: () => ops.setProp(grid, "bg", lastBg), disabled: !lastBg },
        { sep: true },
        { label: "서식 지우기", action: () => ops.clearFormat(grid) },
      ],
    ],
    [
      "양식",
      () => [
        { label: "새로 만들기 · 양식에서 생성…", action: openGallery },
        { label: "현재 시트로 양식 채우기…", action: fillCurrent },
        { sep: true },
        { label: "현재 시트 양식 설계서 (항목 매핑)…", action: specCurrent },
        { label: "현재 시트를 템플릿으로 저장…", action: saveAsTemplate },
        { label: "입력 항목 넣기 {{이름}}…", action: () => insertPlaceholder("field") },
        { label: "반복 표 열 넣기 {{@열}}…", action: () => insertPlaceholder("column") },
        { sep: true },
        { label: "양식 만드는 법", action: templateHelp },
      ],
    ],
    [
      "보기",
      () => {
        const s = cur();
        const frozen = s.freezeRows > 0 || s.freezeCols > 0;
        return [
          { label: frozen ? "틀 고정 취소" : "틀 고정 (현재 셀 위·왼쪽)", action: () => ops.freezeAtActive(grid) },
          { label: "현재 행까지 고정", action: () => ops.freezeTopRow(grid) },
          { sep: true },
          { label: `확대/축소 (${Math.round(grid.zoom * 100)}%)`, sub: zoomMenu() },
          { sep: true },
          { label: "단축키 · 도움말", action: shortcutsHelp },
        ];
      },
    ],
    [
      "아키텍처",
      () => [
        { label: "앱 구성도", action: () => showArchitecture("diagram") },
        { label: "활용한 오픈소스", action: () => showArchitecture("oss") },
        { label: "설계 철학", action: () => showArchitecture("philosophy") },
        { sep: true },
        { label: "Claude Code 연결 (MCP)…", action: showMcpDialog },
      ],
    ],
    [
      "설정",
      () => [
        { label: "Claude Code 연결 허용 (MCP)", checked: mcpState().enabled, action: () => void setMcpEnabled(!mcpState().enabled), disabled: !inTauri },
        { label: "Claude Code 연결 안내…", action: showMcpDialog },
      ],
    ],
  ];
  for (const [label, items] of menus) {
    const b = h("button", { class: "menu-btn", type: "button", text: label });
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.addEventListener("click", () => menuFrom(b, items()));
    nav.append(b);
  }
}

function key(k: "d" | "r") {
  grid.editor.dispatchEvent(new KeyboardEvent("keydown", { key: k, ctrlKey: true, bubbles: true }));
}

async function insertImageFile() {
  const p = await openDialog({ multiple: false, filters: [{ name: "그림", extensions: ["png", "jpg", "jpeg", "gif", "bmp"] }] });
  if (typeof p !== "string") return;
  await insertImagePath(p);
}

async function insertImagePath(p: string) {
  try {
    const img = await api.readImage(p);
    grid.insertImage(img.data, img.w, img.h, img.name);
  } catch (e) {
    alertBox("그림을 넣을 수 없음", errText(e));
  }
}

function addBlankSheet() {
  grid.commitIfEditing();
  const name = uniqueSheetName(`Sheet${doc.sheets.length + 1}`, doc.sheets.map((s) => s.name));
  doc.sheets.splice(doc.active + 1, 0, new Sheet(name));
  setDirty(true);
  switchSheet(doc.active + 1);
}

function autofitSelection() {
  const s = cur();
  const sel = norm(s.sel);
  s.edit(() => {
    for (let c = sel.c1; c <= Math.min(sel.c2, sel.c1 + 200); c++) s.colW.set(c, grid.autofitCol(c));
  });
  grid.changed();
}

async function sizeDialog(kind: "col" | "row") {
  const s = cur();
  const curPx = kind === "col" ? s.colWidth(s.active.c) : s.rowHeight(s.active.r);
  const v = await promptBox(kind === "col" ? "열 너비" : "행 높이", "픽셀", String(curPx));
  const n = Number(v);
  if (!v || !Number.isFinite(n) || n < 0 || n > 2000) return;
  const sel = norm(s.sel);
  s.edit(() => {
    if (kind === "col") for (let c = sel.c1; c <= Math.min(sel.c2, sel.c1 + 500); c++) s.colW.set(c, Math.round(n));
    else for (let r = sel.r1; r <= Math.min(sel.r2, sel.r1 + 5000); r++) s.rowH.set(r, Math.round(n));
  });
  grid.changed();
}

function printSetup() {
  const s = cur();
  const land = h("input", { type: "checkbox", checked: s.print.landscape });
  const fit = h("input", { type: "checkbox", checked: s.print.fitWidth });
  const center = h("input", { type: "checkbox", checked: s.print.center });
  const body = h(
    "div",
    { class: "form" },
    h("p", { class: "hint", text: "엑셀로 저장할 때 시트에 함께 저장되어, 엑셀에서 바로 인쇄할 수 있습니다. 용지는 A4입니다." }),
    h("label", { class: "check" }, land, h("span", { text: "가로 방향" })),
    h("label", { class: "check" }, fit, h("span", { text: "모든 열을 한 페이지 너비에 맞추기" })),
    h("label", { class: "check" }, center, h("span", { text: "페이지 가로 가운데" })),
  );
  modal(`인쇄 설정 — ${s.name}`, body, [
    ["취소", () => {}],
    [
      "확인",
      () => {
        s.edit(() => (s.print = { landscape: land.checked, fitWidth: fit.checked, center: center.checked }));
        grid.changed();
      },
      true,
    ],
  ]);
}

function findReplace() {
  grid.commitIfEditing();
  const q = h("input", { class: "inp", type: "text" });
  const rep = h("input", { class: "inp", type: "text" });
  const allSheets = h("input", { type: "checkbox" });
  const info = h("p", { class: "hint" });
  let lastHit = -1;
  const matches = () => {
    const out: { si: number; r: number; c: number }[] = [];
    const t = q.value;
    if (!t) return out;
    const sheets = allSheets.checked ? doc.sheets.map((_, i) => i) : [doc.active];
    for (const si of sheets) {
      const s = doc.sheets[si];
      const keys = [...s.cells.keys()].sort((a, b) => a - b);
      for (const k of keys) {
        const v = s.cells.get(k)!.v;
        if (v.toLowerCase().includes(t.toLowerCase())) out.push({ si, r: Math.floor(k / 16384), c: k % 16384 });
      }
    }
    return out;
  };
  const next = () => {
    const m = matches();
    if (!m.length) {
      info.textContent = "찾는 내용이 없습니다.";
      return false;
    }
    lastHit = (lastHit + 1) % m.length;
    const hit = m[lastHit];
    if (hit.si !== doc.active) switchSheet(hit.si);
    grid.select(hit.r, hit.c);
    grid.scrollIntoView(hit.r, hit.c);
    info.textContent = `${m.length}개 중 ${lastHit + 1}번째`;
    return false;
  };
  const replaceAll = () => {
    const t = q.value;
    if (!t) return false;
    const m = matches();
    const bySheet = new Map<number, typeof m>();
    for (const x of m) bySheet.set(x.si, [...(bySheet.get(x.si) ?? []), x]);
    const re = new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
    for (const [si, list] of bySheet) {
      const s = doc.sheets[si];
      s.edit(() => {
        for (const x of list) {
          const cell = s.get(x.r, x.c)!;
          s.put(x.r, x.c, { v: cell.v.replace(re, rep.value), s: cell.s });
        }
      });
    }
    grid.changed();
    info.textContent = `${m.length}개를 바꿨습니다.`;
    return false;
  };
  q.addEventListener("input", () => (lastHit = -1));
  modal(
    "찾기 / 바꾸기",
    h(
      "div",
      { class: "form" },
      h("label", { class: "field" }, h("span", { text: "찾을 내용" }), q),
      h("label", { class: "field" }, h("span", { text: "바꿀 내용" }), rep),
      h("label", { class: "check" }, allSheets, h("span", { text: "모든 시트에서" })),
      info,
    ),
    [
      ["닫기", () => {}],
      ["모두 바꾸기", replaceAll],
      ["다음 찾기", next, true],
    ],
    { width: 440 },
  );
}

function shortcutsHelp() {
  const rows: [string, string][] = [
    ["Enter / Shift+Enter", "아래 / 위 셀로 (편집 중이면 입력 확정)"],
    ["Tab / Shift+Tab", "오른쪽 / 왼쪽 셀로"],
    ["F2 · 더블클릭", "셀 내용 고치기"],
    ["Alt+Enter", "셀 안에서 줄 바꿈"],
    ["Esc", "편집 취소"],
    [`Ctrl+마우스 휠 · ${MOD}+ / ${MOD}- / ${MOD}0`, "확대 · 축소 · 100%로 (트랙패드는 두 손가락 벌리기/오므리기)"],
    [`${MOD}화살표`, "데이터 끝으로 이동 (Shift와 함께: 선택)"],
    [`${MOD}C / X / V`, "복사 / 잘라내기 / 붙여넣기 (엑셀·구글 시트에서 서식·병합·열 너비까지, 알림의 [값만 붙여넣기]로 값만)"],
    [`${MOD}Z / ${isMac ? "⇧⌘Z" : "Ctrl+Y"}`, "실행 취소 / 다시 실행"],
    [`${MOD}B / I / U`, "굵게 / 기울임 / 밑줄"],
    [`${MOD}D / R`, "아래로 / 오른쪽으로 채우기"],
    [`${MOD}S / ${MOD}O / ${MOD}N`, "저장 / 열기 / 새 문서"],
    [`${MOD}F`, "찾기 / 바꾸기"],
    ["Delete", "선택한 셀 내용 지우기"],
    ["열 머리글 경계 더블클릭", "열 너비 자동 맞춤"],
  ];
  const t = h("table", { class: "keys" });
  for (const [k, d] of rows) t.append(h("tr", {}, h("td", {}, h("span", { class: "kbd", text: k })), h("td", { text: d })));
  modal("단축키", t, [["닫기", () => {}, true]], { width: 620 });
}

function templateHelp() {
  const body = h(
    "div",
    { class: "help" },
    h("p", { text: "아무 시트나 양식(템플릿)이 됩니다. 셀에 아래처럼 입력 항목을 넣고 [양식 → 현재 시트를 템플릿으로 저장]을 누르세요. 엑셀에서 꾸민 양식 파일(xlsx)을 열어서 입력 항목만 넣어도 됩니다." }),
    h(
      "table",
      { class: "keys" },
      h("tr", {}, h("td", {}, h("code", { text: "{{신청자}}" })), h("td", { text: "양식을 만들 때 입력받는 칸. 한 셀에 글자와 섞어 써도 됩니다 (예: 담당: {{신청자}})" })),
      h("tr", {}, h("td", {}, h("code", { text: "{{신청일|오늘}}" })), h("td", { text: "| 뒤는 기본값. 오늘 = 오늘 날짜, 지금 = 날짜와 시각" })),
      h("tr", {}, h("td", {}, h("code", { text: "{{@서버명}}" })), h("td", { text: "표의 열. 이 행이 붙여넣은 데이터 행 수만큼 반복되고, 같은 이름의 열 값이 들어갑니다" })),
      h("tr", {}, h("td", {}, h("code", { text: "{{@#}}" })), h("td", { text: "반복 행의 번호 1, 2, 3…" })),
      h("tr", {}, h("td", {}, h("code", { text: "{{오늘}}" })), h("td", { text: "항상 오늘 날짜 (입력받지 않음)" })),
    ),
    h("p", { text: "데이터는 엑셀에서 복사해 붙여넣거나 xlsx·csv·json 파일로 불러옵니다. '데이터 행마다 시트 만들기'를 켜면 행마다 한 장씩(예: 사람별 권한 신청서) 만들어집니다." }),
    h("p", { class: "hint", text: "스크립트로 자동 생성: rustsheet-cli generate server-resource -o 신청서.xlsx --data servers.csv --set 신청자=홍길동" }),
  );
  modal("양식 만드는 법", body, [["닫기", () => {}, true]], { width: 640 });
}

function contextMenu(x: number, y: number, kind: "cell" | "row" | "col" | "image") {
  if (kind === "image") {
    showMenu(x, y, [
      { label: "잘라내기", key: `${MOD}X`, action: () => document.execCommand("cut") },
      { label: "복사", key: `${MOD}C`, action: () => grid.imageAction("copy") },
      { sep: true },
      { label: "원래 크기로", action: () => grid.imageAction("original") },
      { label: "맨 앞으로", action: () => grid.imageAction("front") },
      { label: "맨 뒤로", action: () => grid.imageAction("back") },
      { sep: true },
      { label: "그림 삭제", key: "Delete", action: () => grid.imageAction("delete") },
    ]);
    return;
  }
  const items: MenuItem[] = [
    { label: "잘라내기", key: `${MOD}X`, action: () => document.execCommand("cut") },
    { label: "복사", key: `${MOD}C`, action: () => document.execCommand("copy") },
    { sep: true },
  ];
  if (kind !== "col") {
    items.push(
      { label: "위에 행 삽입", action: () => ops.insertRows(grid, false) },
      { label: "아래에 행 삽입", action: () => ops.insertRows(grid, true) },
      { label: "행 삭제", action: () => ops.deleteRows(grid) },
    );
  }
  if (kind !== "row") {
    if (kind === "cell") items.push({ sep: true });
    items.push(
      { label: "왼쪽에 열 삽입", action: () => ops.insertCols(grid, false) },
      { label: "오른쪽에 열 삽입", action: () => ops.insertCols(grid, true) },
      { label: "열 삭제", action: () => ops.deleteCols(grid) },
    );
  }
  if (kind === "col") items.push({ sep: true }, { label: "열 너비…", action: () => sizeDialog("col") }, { label: "열 너비 자동 맞춤", action: autofitSelection });
  if (kind === "row") items.push({ sep: true }, { label: "행 높이…", action: () => sizeDialog("row") });
  if (kind === "cell") {
    items.push(
      { sep: true },
      ops.hasMerge(grid) ? { label: "병합 해제", action: () => ops.unmerge(grid) } : { label: "셀 병합", action: toggleMerge },
      { label: "내용 지우기", key: "Delete", action: () => grid.clearValues() },
      { label: "서식 지우기", action: () => ops.clearFormat(grid) },
      { label: "모눈종이 만들기…", action: () => showGraphPaper(grid) },
      { sep: true },
      { label: "입력 항목 넣기 {{이름}}…", action: () => insertPlaceholder("field") },
      { label: "반복 표 열 넣기 {{@열}}…", action: () => insertPlaceholder("column") },
    );
  }
  showMenu(x, y, items);
}

// ---------- formula bar, status ----------

const fx = $<HTMLTextAreaElement>("fx");
const nameBox = $<HTMLInputElement>("namebox");
let statusTimer = 0;

function syncUI() {
  const s = cur();
  if (!s) return;
  const sel = norm(s.sel);
  const full = sel.r1 === 0 && sel.r2 >= s.rows - 1 && sel.c1 === 0 && sel.c2 >= s.cols - 1;
  if (document.activeElement !== nameBox) nameBox.value = full ? "전체" : refText(grid.selection());
  const editText = grid.editText();
  if (document.activeElement !== fx) fx.value = editText ?? s.value(s.active.r, s.active.c);
  const st = s.style(s.active.r, s.active.c);
  const on = (id: string, v: boolean) => tb[id]?.classList.toggle("on", v);
  on("b", !!st?.b);
  on("i", !!st?.i);
  on("u", !!st?.u);
  on("st", !!st?.st);
  on("left", st?.ha === "left");
  on("center", st?.ha === "center");
  on("right", st?.ha === "right");
  on("top", st?.va === "top");
  on("middle", st?.va === "middle");
  on("bottom", st?.va === "bottom");
  on("wrap", !!st?.wrap);
  on("merge", ops.hasMerge(grid));
  (tb.size as HTMLSelectElement).value = String(st?.fs ?? DEFAULT_PT);
  const nfi = NUMBER_FORMATS.findIndex((f) => f.nf === st?.nf);
  (tb.nf as HTMLSelectElement).value = String(nfi < 0 ? 0 : nfi);
  const fcBar = document.getElementById("fc-bar");
  if (fcBar) fcBar.style.background = st?.fc ?? "#1F2328";
  const bgBar = document.getElementById("bg-bar");
  if (bgBar) bgBar.style.background = st?.bg ?? "transparent";
  (tb.undo as HTMLButtonElement).disabled = !s.canUndo();
  (tb.redo as HTMLButtonElement).disabled = !s.canRedo();
  if (!statusTimer) $("status").textContent = selectionStats();
}

function selectionStats(): string {
  const s = cur();
  const sel = grid.limit(grid.selection());
  if (s.anchorsIn(sel).length <= 1) return "";
  let n = 0;
  let nums = 0;
  let sum = 0;
  for (const [k, cell] of s.cells) {
    const r = Math.floor(k / 16384);
    const c = k % 16384;
    if (r < sel.r1 || r > sel.r2 || c < sel.c1 || c > sel.c2 || !cell.v) continue;
    n++;
    if (isNumber(cell.v)) {
      nums++;
      sum += Number(cell.v);
    }
  }
  if (!n) return "";
  const fmt = (x: number) => (Math.round(x * 1e6) / 1e6).toLocaleString("ko-KR");
  return nums > 1 ? `개수 ${n} · 합계 ${fmt(sum)} · 평균 ${fmt(sum / nums)}` : `개수 ${n}`;
}

function flashStatus(m: string) {
  $("status").textContent = m;
  clearTimeout(statusTimer);
  statusTimer = window.setTimeout(() => {
    statusTimer = 0;
    $("status").textContent = selectionStats();
  }, 2500);
}

fx.addEventListener("focus", () => grid.commitIfEditing());
fx.addEventListener("keydown", (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  const s = cur();
  if (e.key === "Enter" && !e.altKey) {
    e.preventDefault();
    grid.setValue(s.active.r, s.active.c, fx.value);
    grid.focus();
    grid.move(e.shiftKey ? "up" : "down");
  } else if (e.key === "Enter" && e.altKey) {
    e.preventDefault();
    fx.setRangeText("\n", fx.selectionStart, fx.selectionEnd, "end");
  } else if (e.key === "Escape") {
    e.preventDefault();
    fx.value = s.value(s.active.r, s.active.c);
    grid.focus();
  } else if (e.key === "Tab") {
    e.preventDefault();
    grid.setValue(s.active.r, s.active.c, fx.value);
    grid.focus();
    grid.move(e.shiftKey ? "left" : "right");
  }
});
fx.addEventListener("blur", () => {
  const s = cur();
  if (fx.value !== s.value(s.active.r, s.active.c) && !grid.isEditing()) grid.setValue(s.active.r, s.active.c, fx.value);
});

nameBox.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.isComposing) {
    e.preventDefault();
    const [a, b] = nameBox.value.split(":");
    const p = parseRef(a ?? "");
    const q = b ? parseRef(b) : p;
    if (p && q) {
      grid.select(p.r, p.c, q.r, q.c, p);
      grid.scrollIntoView(q.r, q.c);
      grid.scrollIntoView(p.r, p.c);
    } else toast("셀 주소를 B5 또는 A1:C10처럼 입력하세요.");
    grid.focus();
  } else if (e.key === "Escape") grid.focus();
});
nameBox.addEventListener("focus", () => nameBox.select());

// ---------- sheet tabs ----------

function renderTabs() {
  const box = $("tabs");
  box.replaceChildren();
  doc.sheets.forEach((s, i) => {
    const t = h("button", { class: `tab${i === doc.active ? " on" : ""}`, type: "button", role: "tab", text: s.name, title: s.name });
    t.addEventListener("mousedown", (e) => {
      e.preventDefault();
      if (e.button === 0) startTabDrag(e, i, t);
    });
    t.addEventListener("click", () => {
      if (tabDragged) return; // the click that ends a drag
      switchSheet(i);
    });
    t.addEventListener("dblclick", () => renameSheet(i));
    t.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      switchSheet(i);
      showMenu(e.clientX, e.clientY - 10, [
        { label: "이름 바꾸기", action: () => renameSheet(i) },
        { label: "복제", action: () => duplicateSheet(i) },
        { label: "왼쪽으로 이동", action: () => moveSheet(i, -1), disabled: i === 0 },
        { label: "오른쪽으로 이동", action: () => moveSheet(i, 1), disabled: i === doc.sheets.length - 1 },
        { sep: true },
        { label: "이 시트만 엑셀로 내보내기…", action: () => exportXlsx(true) },
        { label: "인쇄 설정…", action: printSetup },
        { sep: true },
        { label: "삭제", action: () => deleteSheet(i), disabled: doc.sheets.length === 1 },
      ]);
    });
    box.append(t);
  });
  box.querySelector(".tab.on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

async function renameSheet(i: number) {
  const s = doc.sheets[i];
  const v = await promptBox("시트 이름 바꾸기", "새 이름 (31자까지)", s.name);
  if (v === null || !v.trim() || v.trim() === s.name) return;
  s.name = uniqueSheetName(v.trim(), doc.sheets.filter((_, j) => j !== i).map((x) => x.name));
  setDirty(true);
  renderTabs();
}

function duplicateSheet(i: number) {
  const s = doc.sheets[i];
  const copy = s.clone(uniqueSheetName(`${s.name} 복사본`, doc.sheets.map((x) => x.name)));
  doc.sheets.splice(i + 1, 0, copy);
  setDirty(true);
  switchSheet(i + 1);
}

// ---------- tab drag (reorder sheets) ----------

let tabDragged = false;

/** Drag a sheet tab left / right to reorder (pointer based: HTML5 drag is taken by file drop). */
function startTabDrag(down: MouseEvent, from: number, tab: HTMLElement) {
  const box = $("tabs");
  const tabs = [...box.querySelectorAll<HTMLElement>(".tab")];
  const marker = h("div", { class: "tab-drop" });
  let dragging = false;
  let to = from;
  let raf = 0;
  let lastX = down.clientX;
  tabDragged = false;

  // Insert position 0..n from the pointer: before the first tab whose middle is right of it.
  const target = (x: number) => {
    for (let k = 0; k < tabs.length; k++) {
      const r = tabs[k].getBoundingClientRect();
      if (x < r.left + r.width / 2) return k;
    }
    return tabs.length;
  };
  const place = () => {
    const br = box.getBoundingClientRect();
    const edge = to < tabs.length ? tabs[to].getBoundingClientRect().left : tabs[tabs.length - 1].getBoundingClientRect().right;
    marker.style.left = `${edge - br.left + box.scrollLeft - 1}px`;
    marker.hidden = to === from || to === from + 1;
  };
  // Scroll the tab strip while the pointer is near its ends.
  const autoscroll = () => {
    const br = box.getBoundingClientRect();
    const d = lastX < br.left + 24 ? -12 : lastX > br.right - 24 ? 12 : 0;
    if (d) {
      box.scrollLeft += d;
      to = target(lastX);
      place();
    }
    raf = requestAnimationFrame(autoscroll);
  };
  const move = (e: MouseEvent) => {
    lastX = e.clientX;
    if (!dragging) {
      if (Math.abs(e.clientX - down.clientX) < 5) return;
      dragging = true;
      tabDragged = true;
      tab.classList.add("dragging");
      document.body.classList.add("tab-dragging");
      box.append(marker);
      raf = requestAnimationFrame(autoscroll);
    }
    tab.style.transform = `translateX(${e.clientX - down.clientX}px)`;
    to = target(e.clientX);
    place();
  };
  const end = (commit: boolean) => {
    window.removeEventListener("mousemove", move, true);
    window.removeEventListener("mouseup", up, true);
    window.removeEventListener("keydown", key, true);
    cancelAnimationFrame(raf);
    marker.remove();
    tab.classList.remove("dragging");
    tab.style.transform = "";
    document.body.classList.remove("tab-dragging");
    // Let the click that follows mouseup see tabDragged, then clear it.
    setTimeout(() => (tabDragged = false), 0);
    if (!dragging) return;
    if (commit) reorderSheet(from, to);
  };
  const up = () => end(true);
  const key = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      end(false);
    }
  };
  window.addEventListener("mousemove", move, true);
  window.addEventListener("mouseup", up, true);
  window.addEventListener("keydown", key, true);
}

/** Move sheet `from` to insert position `to` (0..n, counted before removal). */
function reorderSheet(from: number, to: number) {
  const j = to > from ? to - 1 : to;
  if (j === from) return;
  const [s] = doc.sheets.splice(from, 1);
  doc.sheets.splice(j, 0, s);
  setDirty(true);
  switchSheet(j); // the dragged sheet becomes the active one (as in Excel)
}

function moveSheet(i: number, d: number) {
  const j = i + d;
  if (j < 0 || j >= doc.sheets.length) return;
  [doc.sheets[i], doc.sheets[j]] = [doc.sheets[j], doc.sheets[i]];
  setDirty(true);
  switchSheet(j);
}

async function deleteSheet(i: number) {
  if (doc.sheets.length === 1) return;
  const s = doc.sheets[i];
  if (!s.isEmpty() && !(await confirmBox("시트 삭제", `'${s.name}' 시트를 삭제할까요? 되돌릴 수 없습니다.`, "삭제", true))) return;
  doc.sheets.splice(i, 1);
  setDirty(true);
  switchSheet(Math.min(i, doc.sheets.length - 1));
}

// ---------- global keys ----------

document.addEventListener("keydown", (e) => {
  const mod = isMac ? e.metaKey : e.ctrlKey;
  if (!mod || e.isComposing) return;
  if (document.querySelector(".overlay")) return;
  const k = e.key.toLowerCase();
  const inGrid = e.target === grid.editor;
  const typing = !inGrid && (e.target as HTMLElement).matches?.("input,textarea,select");
  if (k === "=" || k === "+" || k === "-" || k === "_" || (k === "0" && !e.shiftKey)) {
    // Zoom works even while typing in the grid (like Excel's view zoom).
    if (typing) return;
    e.preventDefault();
    if (k === "0") grid.setZoom(1);
    else zoomStep(k === "-" || k === "_" ? -1 : 1);
    return;
  }
  if (k === "s") {
    e.preventDefault();
    if (e.shiftKey) saveAs();
    else save();
  } else if (k === "o") {
    e.preventDefault();
    openFile();
  } else if (k === "n") {
    e.preventDefault();
    newDocument();
  } else if (k === "f") {
    e.preventDefault();
    findReplace();
  } else if (typing || grid.isEditing()) {
    return;
  } else if (k === "z") {
    e.preventDefault();
    if (e.shiftKey) redo();
    else undo();
  } else if (k === "y") {
    e.preventDefault();
    redo();
  } else if (k === "b" || k === "i" || k === "u") {
    e.preventDefault();
    ops.toggle(grid, k);
  }
});

// ---------- startup ----------

buildMenus();
buildToolbar();
$("tab-add").innerHTML = I.plus;
$("tab-add").addEventListener("click", addBlankSheet);
grid.setSheet(cur());
renderTabs();
updateTitle();
grid.focus();

if (inTauri) {
  const win = getCurrentWindow();
  win.onCloseRequested(async (e) => {
    grid.commitIfEditing();
    if (!doc.dirty) return;
    e.preventDefault();
    if (await confirmDiscard()) await win.destroy();
  });
  getCurrentWebview()
    .onDragDropEvent(async (ev) => {
      if (ev.payload.type !== "drop") return;
      const pics = ev.payload.paths.filter((x) => /\.(png|jpe?g|gif|bmp)$/i.test(x));
      if (pics.length) {
        for (const pic of pics) await insertImagePath(pic);
        return;
      }
      const p = ev.payload.paths.find((x) => /\.(xlsx|xlsm|csv|tsv)$/i.test(x));
      if (!p) return;
      if (await confirmDiscard()) await openPath(p);
    })
    .catch(() => {});
  const chip = mountMcpChip(document.querySelector("footer.bottom")!);
  void refreshMcp();
  startMcpBridge({
    snapshot: (sheet, range, maxPx) => {
      grid.commitIfEditing();
      const s = doc.sheets[sheet ?? doc.active];
      if (!s) throw new Error(`시트가 없습니다: ${(sheet ?? 0) + 1}번`);
      return grid.snapshot(s, range, maxPx);
    },
    state: () => {
      grid.commitIfEditing();
      return { sheets: doc.sheets.map((s) => s.toData()), active: doc.active, path: doc.path, dirty: doc.dirty, sel: norm(cur().sel) };
    },
    apply: (datas, active, focus) => {
      grid.commitIfEditing();
      datas.forEach((d, i) => {
        const s = doc.sheets[i];
        if (!s) doc.sheets.push(Sheet.from(d));
        else if (JSON.stringify(s.toData()) !== JSON.stringify(d)) s.edit(() => s.assign(d));
      });
      doc.sheets.length = datas.length;
      setDirty(true);
      switchSheet(Math.min(Math.max(0, active), doc.sheets.length - 1));
      if (focus) {
        grid.select(focus.r1, focus.c1, focus.r2, focus.c2);
        grid.scrollIntoView(focus.r1, focus.c1);
      }
      flashStatus("Claude Code가 편집했습니다 · 되돌리려면 실행 취소");
      chip.pulse("Claude 편집함");
    },
    save: async (path) => {
      grid.commitIfEditing();
      const target = path ? (/\.xlsx$/i.test(path) ? path : `${path}.xlsx`) : doc.path;
      if (!target) throw new Error("아직 저장한 적이 없는 문서입니다. path를 지정하세요.");
      await api.saveFile(target, workbookData(), doc.active);
      doc.path = target;
      setDirty(false);
      savedToast(target);
      return target;
    },
    open: async (path, force) => {
      grid.commitIfEditing();
      if (doc.dirty && !force) throw new Error("앱 문서에 저장하지 않은 변경이 있습니다. app_save로 저장하거나 force=true로 여세요.");
      await openPath(path);
    },
  });
  api
    .startupFile()
    .then((p) => {
      if (p) openPath(p);
    })
    .catch(() => {});
}

// Test hook for scripts/selection-test.mjs (only with ?test in the URL).
if (new URLSearchParams(location.search).has("test")) {
  (window as unknown as Record<string, unknown>).__rs = { doc, grid };
}
