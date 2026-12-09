// 모눈종이 만들기: make the selected columns / rows (or the whole sheet) square cells of one
// size, optionally with light borders so the grid also prints. One undo step.

import type { Grid } from "./grid";
import { colName, norm, refText, type Range, type Sheet, type Style } from "./model";
import { h, modal, toast } from "./ui";

const PRESETS = [12, 16, 20, 24, 32];
const LINE = { s: "thin", c: "#D9D9D9" } as const;

/** Columns and rows a graph-paper edit covers. */
export function paperArea(s: Sheet, whole: boolean): Range {
  if (whole) {
    const u = s.usedRange();
    return { r1: 0, c1: 0, r2: Math.max(s.rows, (u?.r2 ?? 0) + 30) - 1, c2: Math.max(s.cols, (u?.c2 ?? 0) + 10) - 1 };
  }
  return norm(s.sel);
}

/** Apply: square cells of `px`, and light lines on sides that have no border yet. */
export function makeGraphPaper(s: Sheet, area: Range, px: number, lines: boolean): number {
  const size = Math.round(Math.min(200, Math.max(4, px)));
  const c2 = Math.min(area.c2, area.c1 + 2000);
  const r2 = Math.min(area.r2, area.r1 + 20000);
  let n = 0;
  s.edit(() => {
    for (let c = area.c1; c <= c2; c++) s.colW.set(c, size);
    for (let r = area.r1; r <= r2; r++) s.rowH.set(r, size);
    if (!lines) return;
    if ((r2 - area.r1 + 1) * (c2 - area.c1 + 1) > 400_000) return;
    for (let r = area.r1; r <= r2; r++) {
      for (let c = area.c1; c <= c2; c++) {
        const m = s.mergeAt(r, c);
        if (m && (m.r1 !== r || m.c1 !== c)) continue; // merged: the anchor carries the borders
        const cell = s.get(r, c);
        const st: Style = { ...cell?.s };
        let changed = false;
        for (const k of ["bt", "bb", "bl", "br"] as const) {
          if (!st[k]) {
            st[k] = { ...LINE };
            changed = true;
          }
        }
        if (changed) {
          s.put(r, c, { v: cell?.v ?? "", s: st });
          n++;
        }
      }
    }
  });
  return n;
}

export function showGraphPaper(grid: Grid) {
  const s = grid.sheet;
  const sel = norm(s.sel);
  const multi = sel.r1 !== sel.r2 || sel.c1 !== sel.c2;
  const cw = s.colWidth(s.active.c);
  const size = h("input", { type: "number", class: "inp", min: "4", max: "200", value: String(cw === s.rowHeight(s.active.r) ? cw : 20) }) as HTMLInputElement;
  const chips = h("div", { class: "gp-chips" });
  for (const p of PRESETS) {
    const b = h("button", { type: "button", class: "btn small", text: `${p}px` });
    b.addEventListener("click", () => {
      size.value = String(p);
      paint();
    });
    chips.append(b);
  }
  const radio = (v: string, checked: boolean) => h("input", { type: "radio", name: "gp-area", value: v, checked }) as HTMLInputElement;
  const rSel = radio("sel", multi);
  const rAll = radio("all", !multi);
  const all = paperArea(s, true);
  const lines = h("input", { type: "checkbox" }) as HTMLInputElement;
  const preview = h("div", { class: "gp-preview" });
  const note = h("p", { class: "hint" });
  const paint = () => {
    const px = Math.max(4, Math.min(200, Number(size.value) || 20));
    const cells = Math.max(3, Math.min(10, Math.floor(180 / px)));
    preview.style.backgroundSize = `${px}px ${px}px`;
    preview.style.width = `${cells * px}px`;
    preview.style.height = `${Math.min(4, cells) * px}px`;
    const a = rAll.checked ? all : sel;
    note.textContent = `${a.c2 - a.c1 + 1}열 × ${a.r2 - a.r1 + 1}행을 ${px}×${px}px 정사각형으로 (엑셀에서도 같은 크기). 셀 내용과 서식은 그대로입니다.`;
  };
  for (const el of [size, rSel, rAll]) el.addEventListener("input", paint);
  const body = h(
    "div",
    { class: "form" },
    h("label", { class: "field" }, h("span", { text: "칸 크기 (px)" }), size),
    chips,
    preview,
    h("label", { class: "check" }, rSel, h("span", { text: multi ? `선택 영역 ${refText(sel)}의 열과 행` : "선택 영역 (여러 칸을 선택하면 사용)" })),
    h("label", { class: "check" }, rAll, h("span", { text: `시트 전체 (A~${colName(all.c2)}열 · 1~${all.r2 + 1}행)` })),
    h("label", { class: "check" }, lines, h("span", { text: "인쇄용 옅은 모눈선 (테두리가 없는 칸에만 #D9D9D9 실선)" })),
    note,
  );
  if (!multi) rSel.disabled = true;
  paint();
  modal(`모눈종이 만들기 — ${s.name}`, body, [
    ["취소", () => {}],
    [
      "적용",
      () => {
        const px = Number(size.value);
        if (!Number.isFinite(px) || px < 4 || px > 200) {
          toast("칸 크기는 4~200px입니다.");
          return false;
        }
        const area = rAll.checked ? all : sel;
        makeGraphPaper(s, area, px, lines.checked);
        grid.changed();
        toast(`모눈종이: ${area.c2 - area.c1 + 1}열 × ${area.r2 - area.r1 + 1}행, ${Math.round(px)}px 칸 · 되돌리려면 실행 취소`);
      },
      true,
    ],
  ]);
  setTimeout(() => size.select(), 0);
}
