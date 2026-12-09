// Canvas grid: drawing, selection, editing (with Korean IME), clipboard, resize.
//
// Layout: a native scroll box (for scrollbars) with a spacer the size of the sheet, and a canvas
// laid over it that draws only what is visible. A textarea is always focused at the active cell:
// typing (including IME composition) goes into it and turns it into the cell editor.

import { parseHTMLTable, parseTSV, toHTML, toTSV, type HtmlCell } from "./clipboard";
import { display, isNumber } from "./format";
import { parseHtmlTable, type PastedTable } from "./paste-html";
import { newImageId, type ImageItem } from "./model";
import { toast } from "./ui";
import {
  DEFAULT_FONT,
  DEFAULT_PT,
  DEFAULT_ROW,
  MAX_COLS,
  MAX_ROWS,
  colName,
  contains,
  intersects,
  key,
  norm,
  type BorderSide,
  type Cell,
  type Range,
  type Sheet,
  type Style,
} from "./model";

export const RH = 46; // row header width
export const CH = 24; // column header height

const C = {
  grid: "#E2E5E9",
  head: "#F4F5F7",
  headSel: "#DCE6F5",
  headSelStrong: "#3A6FD8",
  headText: "#5F6673",
  headLine: "#D3D7DD",
  sel: "rgba(58,111,216,0.10)",
  selLine: "#3A6FD8",
  marquee: "#1F5FD0",
  freeze: "#9AA3AF",
  placeholder: "#1F5FBF",
  text: "#1F2328",
};

export interface GridHooks {
  onSelect(): void;
  onChange(): void;
  onContextMenu(x: number, y: number, kind: "cell" | "row" | "col" | "image"): void;
  onStatus(msg: string): void;
  /** Zoom changed (status bar). */
  onZoom?(zoom: number): void;
}

export const ZOOM_MIN = 0.25;
export const ZOOM_MAX = 4;

type Hit =
  | { kind: "cell"; r: number; c: number }
  | { kind: "col"; c: number }
  | { kind: "row"; r: number }
  | { kind: "corner" }
  | { kind: "colResize"; c: number }
  | { kind: "rowResize"; r: number };

interface Editing {
  r: number;
  c: number;
  /** replace: started by typing (arrows commit and move). edit: F2 / double-click (arrows move the caret). */
  mode: "replace" | "edit";
  original: string;
}

type Box = { x: number; y: number; w: number; h: number };
type ImgHandle = "move" | "nw" | "ne" | "sw" | "se";

function imageMime(b64: string): string {
  return b64.startsWith("/9j/") ? "image/jpeg" : b64.startsWith("R0lG") ? "image/gif" : b64.startsWith("Qk") ? "image/bmp" : "image/png";
}

interface Clip {
  tsv: string;
  w: number;
  h: number;
  cells: (Cell | undefined)[][];
  merges: Range[]; // relative to the copied range
}

export function fontOf(s: Style | undefined, scale = 1): string {
  const pt = s?.fs ?? DEFAULT_PT;
  const px = Math.round(((pt * 96) / 72) * scale * 10) / 10;
  const fam = s?.fnm ? `"${s.fnm}", ` : "";
  return `${s?.i ? "italic " : ""}${s?.b ? "bold " : ""}${px}px ${fam}"${DEFAULT_FONT}", "Malgun Gothic", "Apple SD Gothic Neo", "Noto Sans KR", sans-serif`;
}

export class Grid {
  sheet!: Sheet;
  readonly root: HTMLElement;
  private scroller: HTMLDivElement;
  private spacer: HTMLDivElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  readonly editor: HTMLTextAreaElement;
  private editing: Editing | null = null;
  private composing = false;
  private enterAfterComposition: { shift: boolean } | null = null;
  private W = 0;
  private H = 0;
  private raf = 0;
  private drag: null | { kind: "cells" | "rows" | "cols"; ax: number; ay: number; lastX: number; lastY: number } = null;
  private resize: null | { kind: "col" | "row"; i: number; start: number; orig: number; cur: number } = null;
  private autoScroll = 0;
  private clip: Clip | null = null;
  /** Selected picture (id) on the current sheet; arrows nudge, Delete removes. */
  selImage: string | null = null;
  private imgClip: ImageItem | null = null;
  private imgCache = new Map<string, HTMLImageElement>();
  private imgDrag: null | { id: string; mode: ImgHandle; sx: number; sy: number; orig: Box; cur: Box; moved: boolean } = null;
  /** Copied / cut range shown with a moving dashed border (Excel's "marching ants"), until Esc or an edit. */
  private marquee: { sheet: Sheet; range: Range; cut: boolean } | null = null;
  private marqueeTimer = 0;
  private marqueeOffset = 0;
  /** Set while pasting a copy, so the marquee stays (Excel lets you paste again). */
  private keepMarquee = false;

  constructor(root: HTMLElement, private hooks: GridHooks) {
    this.root = root;
    root.classList.add("grid-wrap");
    this.scroller = document.createElement("div");
    this.scroller.className = "grid-scroll";
    this.spacer = document.createElement("div");
    this.spacer.className = "grid-spacer";
    this.scroller.append(this.spacer);
    this.canvas = document.createElement("canvas");
    this.canvas.className = "grid-canvas";
    this.ctx = this.canvas.getContext("2d")!;
    this.editor = document.createElement("textarea");
    this.editor.className = "cell-editor idle";
    this.editor.spellcheck = false;
    this.editor.setAttribute("autocomplete", "off");
    this.editor.setAttribute("aria-label", "셀 편집");
    root.append(this.scroller, this.canvas, this.editor);

    new ResizeObserver(() => this.layout()).observe(root);
    this.scroller.addEventListener("scroll", () => this.onScroll());
    this.canvas.addEventListener("wheel", (e) => this.onWheel(e), { passive: false });
    this.canvas.addEventListener("mousedown", (e) => this.onMouseDown(e));
    this.canvas.addEventListener("mousemove", (e) => this.onHover(e));
    this.canvas.addEventListener("dblclick", (e) => this.onDblClick(e));
    this.canvas.addEventListener("contextmenu", (e) => this.onContext(e));
    this.editor.addEventListener("keydown", (e) => this.onKey(e));
    this.editor.addEventListener("input", () => this.onInput());
    this.editor.addEventListener("compositionstart", () => {
      this.composing = true;
      if (!this.editing) this.beginEdit("replace", "", false);
    });
    this.editor.addEventListener("compositionend", () => {
      this.composing = false;
      const pending = this.enterAfterComposition;
      this.enterAfterComposition = null;
      if (pending) setTimeout(() => this.commit(pending.shift ? "up" : "down"), 0);
    });
    this.editor.addEventListener("copy", (e) => this.onCopy(e, false));
    this.editor.addEventListener("cut", (e) => this.onCopy(e, true));
    this.editor.addEventListener("paste", (e) => this.onPaste(e));
  }

  // ---------- public ----------

  setSheet(s: Sheet) {
    if (this.editing) this.commit(null);
    this.sheet = s;
    this.selImage = null;
    this.updateSpacer();
    this.scrollToX(s.scroll.x);
    this.scrollToY(s.scroll.y);
    this.placeEditor();
    this.redraw();
    this.hooks.onSelect();
  }

  focus() {
    this.editor.focus({ preventScroll: true });
  }

  isEditing() {
    return !!this.editing;
  }

  /** After the model changed outside the grid. */
  refresh() {
    this.sheet.fitExtent();
    this.clampSelection();
    this.updateSpacer();
    this.placeEditor();
    this.redraw();
  }

  redraw() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.draw();
    });
  }

  select(r1: number, c1: number, r2 = r1, c2 = c1, active?: { r: number; c: number }) {
    const s = this.sheet;
    r1 = clamp(r1, 0, s.rows - 1);
    r2 = clamp(r2, 0, s.rows - 1);
    c1 = clamp(c1, 0, s.cols - 1);
    c2 = clamp(c2, 0, s.cols - 1);
    s.sel = { r1, c1, r2, c2 };
    const a = active ?? { r: r1, c: c1 };
    const m = s.mergeAt(a.r, a.c);
    s.active = m ? { r: m.r1, c: m.c1 } : a;
    this.placeEditor();
    this.redraw();
    this.hooks.onSelect();
  }

  selection(): Range {
    return this.sheet.expand(norm(this.sheet.sel));
  }

  commitIfEditing() {
    if (this.editing) this.commit(null);
  }

  /** Set one cell's text as an undo step (formula bar). */
  setValue(r: number, c: number, v: string) {
    const s = this.sheet;
    const cur = s.get(r, c);
    if ((cur?.v ?? "") === v) return;
    s.edit(() => {
      let st = cur?.s;
      if (v.includes("\n") && !st?.wrap) st = { ...st, wrap: true };
      s.put(r, c, { v, s: st });
    });
    this.afterChange();
  }

  scrollIntoView(r: number, c: number) {
    const s = this.sheet;
    const m = s.mergeAt(r, c);
    const r2 = m ? m.r2 : r;
    const c2 = m ? m.c2 : c;
    const fw = s.colX(s.freezeCols);
    const fh = s.rowY(s.freezeRows);
    const viewW = this.W - RH - fw;
    const viewH = this.H - CH - fh;
    if (c >= s.freezeCols) {
      const left = s.colX(c) - fw;
      const right = s.colX(c2 + 1) - fw;
      if (left < this.sx0) this.scrollToX(left);
      else if (right > this.sx0 + viewW) this.scrollToX(Math.min(left, right - viewW));
    }
    if (r >= s.freezeRows) {
      const top = s.rowY(r) - fh;
      const bottom = s.rowY(r2 + 1) - fh;
      if (top < this.sy0) this.scrollToY(top);
      else if (bottom > this.sy0 + viewH) this.scrollToY(Math.min(top, bottom - viewH));
    }
  }

  /** Text width with a cell's font (auto-fit). */
  measure(text: string, s: Style | undefined): number {
    this.ctx.font = fontOf(s);
    let w = 0;
    for (const line of text.split("\n")) w = Math.max(w, this.ctx.measureText(line).width);
    return w;
  }

  autofitCol(c: number) {
    const s = this.sheet;
    let w = 0;
    for (const [k, cell] of s.cells) {
      if (k % MAX_COLS !== c || !cell.v) continue;
      const r = Math.floor(k / MAX_COLS);
      if (s.mergeAt(r, c)) continue;
      w = Math.max(w, this.measure(display(cell.v, cell.s?.nf), cell.s));
    }
    return w ? clamp(Math.ceil(w + 12), 30, 600) : 72;
  }

  // ---------- layout & scroll ----------

  private layout() {
    const r = this.root.getBoundingClientRect();
    const sw = this.scroller.offsetWidth - this.scroller.clientWidth;
    const sh = this.scroller.offsetHeight - this.scroller.clientHeight;
    // W / H are in sheet px (screen px / zoom).
    const pw = Math.max(0, Math.floor(r.width - sw));
    const ph = Math.max(0, Math.floor(r.height - sh));
    this.W = pw / this.zoom;
    this.H = ph / this.zoom;
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.floor(pw * dpr);
    this.canvas.height = Math.floor(ph * dpr);
    this.canvas.style.width = `${pw}px`;
    this.canvas.style.height = `${ph}px`;
    if (this.sheet) {
      this.placeEditor();
      this.draw();
    }
  }

  private updateSpacer() {
    const s = this.sheet;
    this.spacer.style.width = `${(RH + s.totalW() + 40) * this.zoom}px`;
    this.spacer.style.height = `${(CH + s.totalH() + 40) * this.zoom}px`;
  }

  private onScroll() {
    const s = this.sheet;
    if (!s) return;
    s.scroll = { x: this.sx0, y: this.sy0 };
    let grow = false;
    if (s.scroll.y + this.H > s.totalH() - 200 && s.rows < MAX_ROWS) {
      s.rows = Math.min(MAX_ROWS, s.rows + 200);
      grow = true;
    }
    if (s.scroll.x + this.W > s.totalW() - 200 && s.cols < MAX_COLS) {
      s.cols = Math.min(MAX_COLS, s.cols + 10);
      grow = true;
    }
    if (grow) {
      s.touch();
      this.updateSpacer();
    }
    this.placeEditor();
    this.draw();
  }

  private onWheel(e: WheelEvent) {
    e.preventDefault();
    // Ctrl + wheel (and trackpad pinch, which arrives as ctrl + wheel) zooms at the pointer.
    if (e.ctrlKey || e.metaKey) {
      const k = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 300 : 1;
      const dy = Math.max(-200, Math.min(200, e.deltaY * k));
      const r = this.canvas.getBoundingClientRect();
      this.setZoom(this.zoom * Math.exp(-dy * 0.0015), e.clientX - r.left, e.clientY - r.top);
      return;
    }
    const k = e.deltaMode === 1 ? 20 : e.deltaMode === 2 ? this.H : 1;
    let dx = e.deltaX * k;
    let dy = e.deltaY * k;
    if (e.shiftKey && !dx) {
      dx = dy;
      dy = 0;
    }
    this.scroller.scrollLeft += dx;
    this.scroller.scrollTop += dy;
  }

  // ---------- geometry ----------

  private get sx0() {
    return this.shot ? this.shot.sx : this.scroller.scrollLeft / this.zoom;
  }
  private get sy0() {
    return this.shot ? this.shot.sy : this.scroller.scrollTop / this.zoom;
  }
  /** Scroll to sheet coordinates (unzoomed). */
  private scrollToX(x: number) {
    this.scroller.scrollLeft = x * this.zoom;
  }
  private scrollToY(y: number) {
    this.scroller.scrollTop = y * this.zoom;
  }

  /**
   * Set the zoom, keeping the sheet point under (px, py) — canvas px on screen, default the
   * top-left of the cells — in place.
   */
  setZoom(z: number, px?: number, py?: number) {
    const zoom = Math.round(clamp(z, ZOOM_MIN, ZOOM_MAX) * 100) / 100;
    if (!this.sheet) {
      this.zoom = zoom; // before the first sheet: layout picks it up
      this.hooks.onZoom?.(zoom);
      return;
    }
    if (zoom === this.zoom) {
      this.hooks.onZoom?.(zoom);
      return;
    }
    const ax = px ?? RH * this.zoom;
    const ay = py ?? CH * this.zoom;
    // Sheet point under the anchor before.
    const sx = ax / this.zoom - RH + this.sx0;
    const sy = ay / this.zoom - CH + this.sy0;
    this.zoom = zoom;
    this.layout();
    this.updateSpacer();
    this.scrollToX(Math.max(0, sx - (ax / zoom - RH)));
    this.scrollToY(Math.max(0, sy - (ay / zoom - CH)));
    this.placeEditor();
    this.draw();
    this.hooks.onZoom?.(zoom);
  }

  /** View zoom (1 = 100%). Cell geometry stays in sheet px; drawing, the scroll box and the
   *  pointer are scaled. */
  zoom = 1;

  /** Set while `snapshot` draws into an offscreen canvas. */
  private shot: { sx: number; sy: number; scale: number } | null = null;

  /**
   * Render a range (default: the used range, pictures included) with row/column headers
   * into a PNG, off screen: the user's view, selection and scroll are untouched.
   * The picture is scaled so its long side is at most `maxPx`.
   */
  snapshot(sheet: Sheet, range: Range | null, maxPx = 1800): { png: string; width: number; height: number; range: Range } {
    const s = sheet;
    let rg = range;
    if (!rg) {
      const u = s.usedRange();
      let r2 = u?.r2 ?? 19;
      let c2 = u?.c2 ?? 9;
      for (const i of s.images) {
        r2 = Math.max(r2, s.rowAt(s.rowY(i.r) + i.dy + i.h));
        c2 = Math.max(c2, s.colAt(s.colX(i.c) + i.dx + i.w));
      }
      rg = { r1: 0, c1: 0, r2: Math.min(r2 + 1, s.rows - 1), c2: Math.min(c2 + 1, s.cols - 1) };
    }
    const w = RH + s.colX(rg.c2 + 1) - s.colX(rg.c1);
    const h = CH + s.rowY(rg.r2 + 1) - s.rowY(rg.r1);
    const scale = Math.max(0.25, Math.min(2, maxPx / Math.max(w, h)));
    const saved = { sheet: this.sheet, canvas: this.canvas, ctx: this.ctx, W: this.W, H: this.H, fr: s.freezeRows, fc: s.freezeCols };
    const cv = document.createElement("canvas");
    cv.width = Math.max(1, Math.round(w * scale));
    cv.height = Math.max(1, Math.round(h * scale));
    try {
      this.sheet = s;
      this.canvas = cv;
      this.ctx = cv.getContext("2d")!;
      this.W = w;
      this.H = h;
      s.freezeRows = 0;
      s.freezeCols = 0;
      this.shot = { sx: s.colX(rg.c1), sy: s.rowY(rg.r1), scale };
      this.draw();
      return { png: cv.toDataURL("image/png"), width: cv.width, height: cv.height, range: rg };
    } finally {
      this.shot = null;
      s.freezeRows = saved.fr;
      s.freezeCols = saved.fc;
      this.sheet = saved.sheet;
      this.canvas = saved.canvas;
      this.ctx = saved.ctx;
      this.W = saved.W;
      this.H = saved.H;
      this.draw();
    }
  }
  /** Screen x of the left edge of column c. */
  sx(c: number) {
    const s = this.sheet;
    return RH + s.colX(c) - (c >= s.freezeCols ? this.sx0 : 0);
  }
  sy(r: number) {
    const s = this.sheet;
    return CH + s.rowY(r) - (r >= s.freezeRows ? this.sy0 : 0);
  }
  /** Screen rect of a cell, or of its merge. */
  cellRect(r: number, c: number) {
    const s = this.sheet;
    const m = s.mergeAt(r, c);
    const r1 = m ? m.r1 : r;
    const c1 = m ? m.c1 : c;
    const r2 = m ? m.r2 : r;
    const c2 = m ? m.c2 : c;
    const x = this.sx(c1);
    const y = this.sy(r1);
    return { x, y, w: s.colX(c2 + 1) - s.colX(c1), h: s.rowY(r2 + 1) - s.rowY(r1) };
  }
  private rangeRect(a: Range) {
    const s = this.sheet;
    const x1 = this.sx(a.c1);
    const y1 = this.sy(a.r1);
    const x2 = this.sx(a.c2) + s.colWidth(a.c2);
    const y2 = this.sy(a.r2) + s.rowHeight(a.r2);
    return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
  }
  private colAtX(x: number) {
    const s = this.sheet;
    const cx = x - RH;
    const fw = s.colX(s.freezeCols);
    if (s.freezeCols > 0 && cx < fw) return s.colAt(Math.max(0, cx));
    return s.colAt(cx + this.sx0);
  }
  private rowAtY(y: number) {
    const s = this.sheet;
    const cy = y - CH;
    const fh = s.rowY(s.freezeRows);
    if (s.freezeRows > 0 && cy < fh) return s.rowAt(Math.max(0, cy));
    return s.rowAt(cy + this.sy0);
  }

  private hit(x: number, y: number): Hit {
    const s = this.sheet;
    if (y < CH && x < RH) return { kind: "corner" };
    if (y < CH) {
      const c = this.colAtX(x);
      const right = this.sx(c) + s.colWidth(c);
      const left = this.sx(c);
      if (Math.abs(x - right) <= 4) return { kind: "colResize", c };
      if (Math.abs(x - left) <= 4 && c > 0) return { kind: "colResize", c: c - 1 };
      return { kind: "col", c };
    }
    if (x < RH) {
      const r = this.rowAtY(y);
      const bottom = this.sy(r) + s.rowHeight(r);
      const top = this.sy(r);
      if (Math.abs(y - bottom) <= 3) return { kind: "rowResize", r };
      if (Math.abs(y - top) <= 3 && r > 0) return { kind: "rowResize", r: r - 1 };
      return { kind: "row", r };
    }
    return { kind: "cell", r: this.rowAtY(y), c: this.colAtX(x) };
  }

  // ---------- drawing ----------

  private draw() {
    const s = this.sheet;
    if (!s || !this.W) return;
    const ctx = this.ctx;
    const dpr = this.shot ? this.shot.scale : (window.devicePixelRatio || 1) * this.zoom;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, this.W, this.H);

    const fr = s.freezeRows;
    const fc = s.freezeCols;
    const fw = s.colX(fc);
    const fh = s.rowY(fr);
    const mainC0 = s.colAt(fw + this.sx0);
    const mainC1 = Math.min(s.cols - 1, s.colAt(this.W - RH + this.sx0));
    const mainR0 = s.rowAt(fh + this.sy0);
    const mainR1 = Math.min(s.rows - 1, s.rowAt(this.H - CH + this.sy0));
    const X0 = RH + fw;
    const Y0 = CH + fh;

    const regions: [number, number, number, number, number, number, number, number][] = [
      [mainR0, mainR1, mainC0, mainC1, X0, Y0, this.W, this.H],
    ];
    if (fr) regions.push([0, fr - 1, mainC0, mainC1, X0, CH, this.W, Y0]);
    if (fc) regions.push([mainR0, mainR1, 0, fc - 1, RH, Y0, X0, this.H]);
    if (fr && fc) regions.push([0, fr - 1, 0, fc - 1, RH, CH, X0, Y0]);
    // Which frozen part each region is (pictures are drawn in the part their anchor is in).
    const parts: [boolean, boolean][] = [[false, false]];
    if (fr) parts.push([true, false]);
    if (fc) parts.push([false, true]);
    if (fr && fc) parts.push([true, true]);
    for (const [ri, [r0, r1, c0, c1, x1, y1, x2, y2]] of regions.entries()) {
      if (r1 < r0 || c1 < c0) {
        // An empty region can still hold pictures (e.g. frozen rows with nothing visible).
        if (!s.images.length) continue;
      }
      ctx.save();
      ctx.beginPath();
      ctx.rect(x1, y1, x2 - x1, y2 - y1);
      ctx.clip();
      if (r1 >= r0 && c1 >= c0) this.drawCells(r0, r1, c0, c1, c0 === 0 ? 0 : c0 === mainC0 ? fc : 0);
      if (!this.shot) {
        this.drawSelection();
        this.drawMarquee();
      }
      this.drawImages(parts[ri][0], parts[ri][1]);
      ctx.restore();
    }

    this.drawHeaders(mainR0, mainR1, mainC0, mainC1);
    if (fr) {
      ctx.fillStyle = C.freeze;
      ctx.fillRect(0, Y0 - 1, this.W, 1);
    }
    if (fc) {
      ctx.fillStyle = C.freeze;
      ctx.fillRect(X0 - 1, 0, 1, this.H);
    }
    if (this.resize) {
      ctx.fillStyle = C.selLine;
      if (this.resize.kind === "col") ctx.fillRect(this.resize.cur, 0, 1, this.H);
      else ctx.fillRect(0, this.resize.cur, this.W, 1);
    }
  }

  private drawCells(r0: number, r1: number, c0: number, c1: number, minCol: number) {
    const s = this.sheet;
    const ctx = this.ctx;
    const view: Range = { r1: r0, c1: c0, r2: r1, c2: c1 };

    // Merges touching the view.
    const merges = s.merges.filter((m) => intersects(m, view));
    const hidden = new Set<number>();
    for (const m of merges) {
      for (let r = Math.max(m.r1, r0); r <= Math.min(m.r2, r1); r++)
        for (let c = Math.max(m.c1, c0); c <= Math.min(m.c2, c1); c++) hidden.add(key(r, c));
    }

    // Grid lines (cell's right / bottom pixel).
    ctx.fillStyle = C.grid;
    const yTop = this.sy(r0);
    const yBot = this.sy(r1) + s.rowHeight(r1);
    const xLeft = this.sx(c0);
    const xRight = this.sx(c1) + s.colWidth(c1);
    for (let c = c0; c <= c1; c++) ctx.fillRect(this.sx(c) + s.colWidth(c) - 1, yTop, 1, yBot - yTop);
    for (let r = r0; r <= r1; r++) ctx.fillRect(xLeft, this.sy(r) + s.rowHeight(r) - 1, xRight - xLeft, 1);

    // Fills.
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const k = key(r, c);
        if (hidden.has(k)) continue;
        const bg = s.cells.get(k)?.s?.bg;
        if (bg) {
          ctx.fillStyle = bg;
          ctx.fillRect(this.sx(c), this.sy(r), s.colWidth(c), s.rowHeight(r));
        }
      }
    }
    for (const m of merges) {
      const rc = this.cellRect(m.r1, m.c1);
      ctx.fillStyle = s.style(m.r1, m.c1)?.bg ?? "#fff";
      ctx.fillRect(rc.x, rc.y, rc.w - 1, rc.h - 1);
    }

    // Text. Start a few columns to the left so long text overflowing into the view shows.
    const cStart = Math.max(minCol, c0 - 12);
    for (let r = r0; r <= r1; r++) {
      for (let c = cStart; c <= c1; c++) {
        const k = key(r, c);
        if (hidden.has(k)) continue;
        const cell = s.cells.get(k);
        if (!cell?.v) continue;
        if (c < c0 && s.mergeAt(r, c)) continue;
        this.drawText(r, c, cell, null, c1);
      }
    }
    for (const m of merges) {
      const cell = s.get(m.r1, m.c1);
      if (cell?.v) this.drawText(m.r1, m.c1, cell, m, c1);
    }

    // Borders.
    for (let r = r0; r <= r1; r++) {
      for (let c = Math.max(minCol, c0 - 1); c <= c1; c++) {
        const k = key(r, c);
        if (hidden.has(k)) continue;
        const st = s.cells.get(k)?.s;
        if (st && (st.bt || st.br || st.bb || st.bl)) this.drawBorders(this.cellRect(r, c), st);
      }
    }
    for (const m of merges) {
      const st = s.style(m.r1, m.c1);
      if (st && (st.bt || st.br || st.bb || st.bl)) this.drawBorders(this.cellRect(m.r1, m.c1), st);
    }
  }

  private drawText(r: number, c: number, cell: Cell, m: Range | null, lastCol: number) {
    const s = this.sheet;
    const ctx = this.ctx;
    const st = cell.s;
    const rect = m ? this.cellRect(r, c) : { x: this.sx(c), y: this.sy(r), w: s.colWidth(c), h: s.rowHeight(r) };
    const text = display(cell.v, st?.nf);
    const numeric = isNumber(cell.v) && st?.nf !== "@";
    const ha = st?.ha ?? (numeric ? "right" : cell.v === "TRUE" || cell.v === "FALSE" ? "center" : "left");
    const va = st?.va ?? "bottom";
    ctx.font = fontOf(st);
    const pt = st?.fs ?? DEFAULT_PT;
    const px = (pt * 96) / 72;
    const lineH = Math.round(px * 1.3);
    const pad = 3;

    let lines = text.split("\n");
    if (st?.wrap) lines = lines.flatMap((l) => this.wrapLine(l, rect.w - pad * 2));

    // Overflow into empty neighbours (single line, not wrapped, not merged).
    let clipX = rect.x;
    let clipW = rect.w - 1;
    if (!m && !st?.wrap && lines.length === 1) {
      const tw = ctx.measureText(text).width;
      if (tw > rect.w - pad * 2) {
        const free = (cc: number) => cc >= 0 && cc < s.cols && !s.value(r, cc) && !s.mergeAt(r, cc);
        if (ha === "left") {
          let cc = c + 1;
          let w = rect.w;
          while (w < tw + pad * 2 && cc <= lastCol + 12 && free(cc)) w += s.colWidth(cc++);
          clipW = w - 1;
        } else if (ha === "right") {
          let cc = c - 1;
          let w = rect.w;
          while (w < tw + pad * 2 && free(cc)) {
            w += s.colWidth(cc);
            clipX -= s.colWidth(cc--);
          }
          clipW = w - 1;
        }
        if (clipW > rect.w - 1 || clipX < rect.x) {
          // Hide the grid lines the text runs over.
          ctx.fillStyle = "#fff";
          const fromX = clipX < rect.x ? clipX : rect.x + rect.w - 1;
          const toX = clipX < rect.x ? rect.x : clipX + clipW;
          ctx.fillRect(fromX, rect.y, toX - fromX, rect.h - 1);
          if (st?.bg) {
            ctx.fillStyle = st.bg;
            ctx.fillRect(rect.x, rect.y, rect.w - 1, rect.h - 1);
          }
        }
      }
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(clipX, rect.y, clipW, rect.h - 1);
    ctx.clip();
    ctx.fillStyle = st?.fc ?? (cell.v.includes("{{") ? C.placeholder : C.text);
    ctx.textBaseline = "middle";
    const total = lines.length * lineH;
    let y0: number;
    if (va === "top") y0 = rect.y + 2;
    else if (va === "middle") y0 = rect.y + (rect.h - 1 - total) / 2;
    else y0 = rect.y + rect.h - 2 - total;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const y = Math.round(y0 + lineH * i + lineH / 2);
      const tw = ctx.measureText(line).width;
      let x: number;
      if (ha === "center") x = rect.x + (rect.w - tw) / 2;
      else if (ha === "right") x = rect.x + rect.w - pad - 1 - tw;
      else x = rect.x + pad;
      ctx.textAlign = "left";
      ctx.fillText(line, x, y);
      if (st?.u) ctx.fillRect(x, y + px * 0.45, tw, 1);
      if (st?.st) ctx.fillRect(x, y, tw, 1);
    }
    ctx.restore();
  }

  private wrapLine(line: string, width: number): string[] {
    const ctx = this.ctx;
    if (ctx.measureText(line).width <= width || width <= 10) return [line];
    const out: string[] = [];
    let cur = "";
    // Break at spaces when possible, else between characters (Korean, long tokens).
    const tokens = line.match(/\S+\s*|\s+/g) ?? [line];
    for (const t of tokens) {
      if (ctx.measureText(cur + t).width <= width) {
        cur += t;
        continue;
      }
      if (cur) {
        out.push(cur.trimEnd());
        cur = "";
      }
      if (ctx.measureText(t).width <= width) {
        cur = t;
        continue;
      }
      for (const ch of t) {
        if (ctx.measureText(cur + ch).width > width && cur) {
          out.push(cur);
          cur = "";
        }
        cur += ch;
      }
    }
    if (cur) out.push(cur.trimEnd());
    return out.length ? out : [line];
  }

  private drawBorders(rc: { x: number; y: number; w: number; h: number }, st: Style) {
    const x1 = rc.x - 1;
    const y1 = rc.y - 1;
    const x2 = rc.x + rc.w - 1;
    const y2 = rc.y + rc.h - 1;
    if (st.bt) this.hline(x1, x2, y1, st.bt);
    if (st.bb) this.hline(x1, x2, y2, st.bb);
    if (st.bl) this.vline(y1, y2, x1, st.bl);
    if (st.br) this.vline(y1, y2, x2, st.br);
  }

  private lineWidth(b: BorderSide) {
    return b.s === "medium" ? 2 : b.s === "thick" ? 3 : 1;
  }

  private hline(x1: number, x2: number, y: number, b: BorderSide) {
    const ctx = this.ctx;
    ctx.fillStyle = b.c ?? "#000";
    ctx.strokeStyle = b.c ?? "#000";
    if (b.s === "double") {
      ctx.fillRect(x1, y - 1, x2 - x1 + 1, 1);
      ctx.fillRect(x1, y + 1, x2 - x1 + 1, 1);
      return;
    }
    if (b.s === "dashed" || b.s === "dotted" || b.s === "hair") {
      ctx.save();
      ctx.lineWidth = 1;
      ctx.setLineDash(b.s === "dashed" ? [4, 2] : [1, 1]);
      ctx.beginPath();
      ctx.moveTo(x1, y + 0.5);
      ctx.lineTo(x2 + 1, y + 0.5);
      ctx.stroke();
      ctx.restore();
      return;
    }
    const w = this.lineWidth(b);
    ctx.fillRect(x1 - (w > 1 ? 1 : 0), y - (w === 3 ? 1 : 0), x2 - x1 + 1 + (w > 1 ? 2 : 0), w);
  }

  private vline(y1: number, y2: number, x: number, b: BorderSide) {
    const ctx = this.ctx;
    ctx.fillStyle = b.c ?? "#000";
    ctx.strokeStyle = b.c ?? "#000";
    if (b.s === "double") {
      ctx.fillRect(x - 1, y1, 1, y2 - y1 + 1);
      ctx.fillRect(x + 1, y1, 1, y2 - y1 + 1);
      return;
    }
    if (b.s === "dashed" || b.s === "dotted" || b.s === "hair") {
      ctx.save();
      ctx.lineWidth = 1;
      ctx.setLineDash(b.s === "dashed" ? [4, 2] : [1, 1]);
      ctx.beginPath();
      ctx.moveTo(x + 0.5, y1);
      ctx.lineTo(x + 0.5, y2 + 1);
      ctx.stroke();
      ctx.restore();
      return;
    }
    const w = this.lineWidth(b);
    ctx.fillRect(x - (w === 3 ? 1 : 0), y1 - (w > 1 ? 1 : 0), w, y2 - y1 + 1 + (w > 1 ? 2 : 0));
  }

  // ---------- pictures ----------

  /** Picture box in sheet coordinates (px from A1's top-left). */
  private imgBox(i: ImageItem): Box {
    const s = this.sheet;
    return { x: s.colX(i.c) + i.dx, y: s.rowY(i.r) + i.dy, w: i.w, h: i.h };
  }

  private imgScreen(i: ImageItem, b: Box): Box {
    const s = this.sheet;
    return {
      x: RH + b.x - (i.c >= s.freezeCols ? this.sx0 : 0),
      y: CH + b.y - (i.r >= s.freezeRows ? this.sy0 : 0),
      w: b.w,
      h: b.h,
    };
  }

  private imageEl(i: ImageItem): HTMLImageElement | null {
    if (!i.data) return null;
    const key = `${i.id}:${i.data.length}:${i.data.slice(-24)}`;
    let el = this.imgCache.get(key);
    if (!el) {
      if (this.imgCache.size > 300) this.imgCache.clear();
      el = new Image();
      el.onload = () => this.redraw();
      el.src = `data:${imageMime(i.data)};base64,${i.data}`;
      this.imgCache.set(key, el);
    }
    return el;
  }

  private drawImages(frozenRow: boolean, frozenCol: boolean) {
    const s = this.sheet;
    const ctx = this.ctx;
    for (const img of s.images) {
      if (img.r < s.freezeRows !== frozenRow || img.c < s.freezeCols !== frozenCol) continue;
      const b = this.imgDrag?.id === img.id ? this.imgDrag.cur : this.imgBox(img);
      const r = this.imgScreen(img, b);
      if (r.x > this.W || r.y > this.H || r.x + r.w < RH || r.y + r.h < CH) continue;
      const el = this.imageEl(img);
      if (el?.complete && el.naturalWidth) ctx.drawImage(el, r.x, r.y, r.w, r.h);
      else {
        ctx.fillStyle = "#F1F3F4";
        ctx.fillRect(r.x, r.y, r.w, r.h);
        ctx.strokeStyle = "#C4C7C5";
        ctx.strokeRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1);
      }
      if (this.selImage === img.id && !this.shot) {
        ctx.save();
        ctx.strokeStyle = C.selLine;
        ctx.lineWidth = 2;
        ctx.strokeRect(r.x - 1, r.y - 1, r.w + 2, r.h + 2);
        for (const [hx, hy] of [[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]]) {
          ctx.fillStyle = "#fff";
          ctx.fillRect(hx - 4, hy - 4, 8, 8);
          ctx.strokeRect(hx - 4, hy - 4, 8, 8);
        }
        ctx.restore();
      }
    }
  }

  /** Topmost picture under (x, y), with the corner handle if the pointer is on one. */
  private imageAt(x: number, y: number): { img: ImageItem; handle: ImgHandle } | null {
    if (x < RH || y < CH) return null;
    const imgs = this.sheet.images;
    for (let k = imgs.length - 1; k >= 0; k--) {
      const img = imgs[k];
      const r = this.imgScreen(img, this.imgBox(img));
      const near = (ax: number, ay: number) => Math.abs(x - ax) <= 6 && Math.abs(y - ay) <= 6;
      if (near(r.x, r.y)) return { img, handle: "nw" };
      if (near(r.x + r.w, r.y)) return { img, handle: "ne" };
      if (near(r.x, r.y + r.h)) return { img, handle: "sw" };
      if (near(r.x + r.w, r.y + r.h)) return { img, handle: "se" };
      if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) return { img, handle: "move" };
    }
    return null;
  }

  private imageStatus(i: ImageItem) {
    this.hooks.onStatus(`그림 ${Math.round(i.w)}×${Math.round(i.h)}px · 끌어서 이동, 모서리로 크기 조절(Shift: 비율 해제) · Delete 삭제 · ${navigator.platform.toUpperCase().includes("MAC") ? "⌘" : "Ctrl+"}C 복사`);
  }

  selectImage(id: string | null) {
    this.selImage = id;
    const img = id ? this.sheet.images.find((i) => i.id === id) : null;
    if (img) this.imageStatus(img);
    this.redraw();
  }

  /** Add a picture at the active cell (fitted to the visible width) and select it. */
  insertImage(data: string, w: number, h: number, name = "", at?: { r: number; c: number; dx?: number; dy?: number }) {
    const s = this.sheet;
    if (this.editing) this.commit(null);
    const maxW = Math.max(160, this.W - RH - 40);
    const k = Math.min(1, maxW / Math.max(1, w));
    const pos = at ?? { r: s.active.r, c: s.active.c };
    const img: ImageItem = { id: newImageId(), r: pos.r, c: pos.c, dx: pos.dx ?? 0, dy: pos.dy ?? 0, w: Math.round(w * k), h: Math.round(h * k), data, name };
    s.edit(() => {
      s.images = [...s.images, img];
    });
    this.afterChange();
    this.selImage = img.id;
    this.imageStatus(img);
    this.redraw();
    return img.id;
  }

  /** Image file / blob from the clipboard or a drop: screen-size (Retina pixels halved). */
  async insertImageBlob(blob: Blob, name = "") {
    const dataUrl = await new Promise<string>((res, rej) => {
      const fr = new FileReader();
      fr.onload = () => res(String(fr.result));
      fr.onerror = () => rej(fr.error);
      fr.readAsDataURL(blob);
    });
    const el = new Image();
    await new Promise<void>((res) => {
      el.onload = () => res();
      el.onerror = () => res();
      el.src = dataUrl;
    });
    const dpr = window.devicePixelRatio || 1;
    const w = (el.naturalWidth || 200) / dpr;
    const h = (el.naturalHeight || 100) / dpr;
    let b64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
    // Excel takes png / jpeg / gif / bmp: convert anything else (webp, tiff) to png.
    if (!/^data:image\/(png|jpeg|gif|bmp)/.test(dataUrl) && el.naturalWidth) {
      const cv = document.createElement("canvas");
      cv.width = el.naturalWidth;
      cv.height = el.naturalHeight;
      cv.getContext("2d")!.drawImage(el, 0, 0);
      const png = cv.toDataURL("image/png");
      b64 = png.slice(png.indexOf(",") + 1);
    }
    this.insertImage(b64, w, h, name);
  }

  private deleteImage(id: string) {
    const s = this.sheet;
    s.edit(() => {
      s.images = s.images.filter((i) => i.id !== id);
    });
    this.selImage = null;
    this.afterChange();
    this.hooks.onStatus("그림을 삭제했습니다.");
  }

  /** Move / resize a picture to a box in sheet coordinates (re-anchored at the cell under its corner). */
  private placeImage(id: string, b: Box) {
    const s = this.sheet;
    const x = Math.max(0, b.x);
    const y = Math.max(0, b.y);
    const c = s.colAt(x);
    const r = s.rowAt(y);
    s.edit(() => {
      s.images = s.images.map((i) =>
        i.id === id ? { ...i, r, c, dx: Math.round(x - s.colX(c)), dy: Math.round(y - s.rowY(r)), w: Math.max(8, Math.round(b.w)), h: Math.max(8, Math.round(b.h)) } : i,
      );
    });
    this.afterChange();
  }

  /** Context-menu actions for the selected picture. */
  imageAction(kind: "delete" | "original" | "front" | "back" | "copy") {
    const s = this.sheet;
    const img = s.images.find((i) => i.id === this.selImage);
    if (!img) return;
    if (kind === "delete") return this.deleteImage(img.id);
    if (kind === "copy") {
      this.imgClip = { ...img };
      document.execCommand("copy");
      return;
    }
    if (kind === "original") {
      const el = this.imageEl(img);
      if (!el?.naturalWidth) return;
      const dpr = window.devicePixelRatio || 1;
      s.edit(() => {
        s.images = s.images.map((i) => (i.id === img.id ? { ...i, w: Math.round(el.naturalWidth / dpr), h: Math.round(el.naturalHeight / dpr) } : i));
      });
    } else {
      s.edit(() => {
        const rest = s.images.filter((i) => i.id !== img.id);
        s.images = kind === "front" ? [...rest, img] : [img, ...rest];
      });
    }
    this.afterChange();
  }

  private startImageDrag(e: MouseEvent, img: ImageItem, mode: ImgHandle) {
    const { x, y } = this.pos(e);
    const orig = this.imgBox(img);
    this.imgDrag = { id: img.id, mode, sx: x, sy: y, orig, cur: { ...orig }, moved: false };
    const move = (ev: MouseEvent) => {
      const d = this.imgDrag;
      if (!d) return;
      const p = this.pos(ev);
      const dx = p.x - d.sx;
      const dy = p.y - d.sy;
      if (Math.abs(dx) + Math.abs(dy) > 2) d.moved = true;
      const o = d.orig;
      if (d.mode === "move") d.cur = { ...o, x: Math.max(0, o.x + dx), y: Math.max(0, o.y + dy) };
      else {
        const sxn = d.mode === "nw" || d.mode === "sw" ? -1 : 1;
        const syn = d.mode === "nw" || d.mode === "ne" ? -1 : 1;
        let w = Math.max(12, o.w + sxn * dx);
        let h = Math.max(12, o.h + syn * dy);
        if (!ev.shiftKey) {
          // Keep the aspect ratio: follow the larger change.
          const k = o.h / o.w;
          if (Math.abs(w - o.w) * k >= Math.abs(h - o.h)) h = w * k;
          else w = h / k;
        }
        d.cur = { x: sxn < 0 ? o.x + o.w - w : o.x, y: syn < 0 ? o.y + o.h - h : o.y, w, h };
      }
      this.hooks.onStatus(`그림 ${Math.round(d.cur.w)}×${Math.round(d.cur.h)}px`);
      this.redraw();
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      const d = this.imgDrag;
      this.imgDrag = null;
      if (d?.moved) this.placeImage(d.id, d.cur);
      else this.redraw();
      const cur = this.sheet.images.find((i) => i.id === this.selImage);
      if (cur) this.imageStatus(cur);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  private setMarquee(range: Range, cut: boolean) {
    this.marquee = { sheet: this.sheet, range, cut };
    if (!this.marqueeTimer)
      this.marqueeTimer = window.setInterval(() => {
        this.marqueeOffset = (this.marqueeOffset + 1) % 8;
        this.redraw();
      }, 90);
    this.redraw();
  }

  /** Remove the copy marquee (Esc, an edit, paste of a cut). Returns true if one was shown. */
  clearMarquee(): boolean {
    if (!this.marquee) return false;
    this.marquee = null;
    window.clearInterval(this.marqueeTimer);
    this.marqueeTimer = 0;
    this.redraw();
    return true;
  }

  private drawMarquee() {
    const m = this.marquee;
    if (!m || m.sheet !== this.sheet) return;
    const ctx = this.ctx;
    const rr = this.rangeRect(m.range);
    const x = rr.x - 0.5;
    const y = rr.y - 0.5;
    ctx.save();
    ctx.lineWidth = 2;
    // White base + dashed accent on top, so it shows on any fill colour.
    ctx.strokeStyle = "#fff";
    ctx.setLineDash([]);
    ctx.strokeRect(x, y, rr.w, rr.h);
    ctx.strokeStyle = C.marquee;
    ctx.setLineDash([4, 4]);
    ctx.lineDashOffset = -this.marqueeOffset;
    ctx.strokeRect(x, y, rr.w, rr.h);
    ctx.restore();
  }

  private drawSelection() {
    const s = this.sheet;
    const ctx = this.ctx;
    const sel = this.selection();
    const rr = this.rangeRect(sel);
    const multi = sel.r1 !== sel.r2 || sel.c1 !== sel.c2;
    const act = this.cellRect(s.active.r, s.active.c);
    if (multi) {
      ctx.fillStyle = C.sel;
      ctx.save();
      ctx.beginPath();
      ctx.rect(rr.x, rr.y, rr.w, rr.h);
      ctx.rect(act.x + act.w, act.y, -act.w, act.h); // hole for the active cell
      ctx.fill("evenodd");
      ctx.restore();
    }
    ctx.strokeStyle = C.selLine;
    ctx.lineWidth = 2;
    ctx.strokeRect(rr.x - 0.5, rr.y - 0.5, rr.w, rr.h);
    if (multi) {
      ctx.lineWidth = 1;
      ctx.strokeRect(act.x + 0.5, act.y + 0.5, act.w - 2, act.h - 2);
    }
    // Fill handle look (corner square).
    ctx.fillStyle = C.selLine;
    ctx.fillRect(rr.x + rr.w - 4, rr.y + rr.h - 4, 6, 6);
    ctx.fillStyle = "#fff";
    ctx.fillRect(rr.x + rr.w - 5, rr.y + rr.h - 5, 1, 7);
    ctx.fillRect(rr.x + rr.w - 5, rr.y + rr.h - 5, 7, 1);
  }

  private drawHeaders(r0: number, r1: number, c0: number, c1: number) {
    const s = this.sheet;
    const ctx = this.ctx;
    const sel = this.selection();
    const fullCols = sel.r1 === 0 && sel.r2 >= s.rows - 1;
    const fullRows = sel.c1 === 0 && sel.c2 >= s.cols - 1;
    ctx.font = `12px "${DEFAULT_FONT}", "Malgun Gothic", "Apple SD Gothic Neo", sans-serif`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";

    // Column headers.
    ctx.fillStyle = C.head;
    ctx.fillRect(0, 0, this.W, CH);
    const cols: number[] = [];
    for (let c = 0; c < s.freezeCols; c++) cols.push(c);
    for (let c = c0; c <= c1; c++) cols.push(c);
    const fw = RH + s.colX(s.freezeCols);
    for (const c of cols) {
      const x = this.sx(c);
      const w = s.colWidth(c);
      if (c >= s.freezeCols && x + w <= fw) continue;
      ctx.save();
      ctx.beginPath();
      ctx.rect(c >= s.freezeCols ? fw : RH, 0, this.W, CH);
      ctx.clip();
      const on = c >= sel.c1 && c <= sel.c2;
      if (on) {
        ctx.fillStyle = fullCols ? C.headSelStrong : C.headSel;
        ctx.fillRect(x, 0, w, CH);
      }
      ctx.fillStyle = C.headLine;
      ctx.fillRect(x + w - 1, 0, 1, CH);
      ctx.fillStyle = on && fullCols ? "#fff" : C.headText;
      if (w > 14) ctx.fillText(colName(c), x + w / 2, CH / 2 + 1);
      ctx.restore();
    }
    ctx.fillStyle = C.headLine;
    ctx.fillRect(0, CH - 1, this.W, 1);

    // Row headers.
    ctx.fillStyle = C.head;
    ctx.fillRect(0, CH, RH, this.H - CH);
    const rows: number[] = [];
    for (let r = 0; r < s.freezeRows; r++) rows.push(r);
    for (let r = r0; r <= r1; r++) rows.push(r);
    const fh = CH + s.rowY(s.freezeRows);
    for (const r of rows) {
      const y = this.sy(r);
      const h = s.rowHeight(r);
      if (r >= s.freezeRows && y + h <= fh) continue;
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, r >= s.freezeRows ? fh : CH, RH, this.H);
      ctx.clip();
      const on = r >= sel.r1 && r <= sel.r2;
      if (on) {
        ctx.fillStyle = fullRows ? C.headSelStrong : C.headSel;
        ctx.fillRect(0, y, RH, h);
      }
      ctx.fillStyle = C.headLine;
      ctx.fillRect(0, y + h - 1, RH, 1);
      ctx.fillStyle = on && fullRows ? "#fff" : C.headText;
      if (h > 10) ctx.fillText(String(r + 1), RH / 2, y + h / 2 + 1);
      ctx.restore();
    }
    ctx.fillStyle = C.headLine;
    ctx.fillRect(RH - 1, 0, 1, this.H);
    // Corner.
    ctx.fillStyle = C.head;
    ctx.fillRect(0, 0, RH - 1, CH - 1);
    ctx.fillStyle = "#B8BEC7";
    ctx.beginPath();
    ctx.moveTo(RH - 5, CH - 5);
    ctx.lineTo(RH - 5, CH - 14);
    ctx.lineTo(RH - 14, CH - 5);
    ctx.fill();
  }

  // ---------- mouse ----------

  private pos(e: MouseEvent) {
    const r = this.canvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) / this.zoom, y: (e.clientY - r.top) / this.zoom };
  }

  private onHover(e: MouseEvent) {
    if (this.drag || this.resize || this.imgDrag) return;
    const { x, y } = this.pos(e);
    const pic = this.imageAt(x, y);
    if (pic) {
      this.canvas.style.cursor = pic.handle === "move" ? "move" : pic.handle === "nw" || pic.handle === "se" ? "nwse-resize" : "nesw-resize";
      return;
    }
    const h = this.hit(x, y);
    this.canvas.style.cursor =
      h.kind === "colResize" ? "col-resize" : h.kind === "rowResize" ? "row-resize" : h.kind === "cell" ? "cell" : "default";
  }

  private onMouseDown(e: MouseEvent) {
    e.preventDefault();
    this.focus();
    if (e.button !== 0) return;
    if (this.editing) this.commit(null);
    const { x, y } = this.pos(e);
    const pic = this.imageAt(x, y);
    if (pic) {
      this.selectImage(pic.img.id);
      this.startImageDrag(e, pic.img, pic.handle);
      return;
    }
    if (this.selImage) this.selectImage(null);
    const h = this.hit(x, y);
    const s = this.sheet;
    if (h.kind === "colResize") {
      this.resize = { kind: "col", i: h.c, start: x, orig: s.colWidth(h.c), cur: x };
    } else if (h.kind === "rowResize") {
      this.resize = { kind: "row", i: h.r, start: y, orig: s.rowHeight(h.r), cur: y };
    } else if (h.kind === "corner") {
      this.select(0, 0, s.rows - 1, s.cols - 1, { r: 0, c: 0 });
      return;
    } else if (h.kind === "col") {
      const anchor = e.shiftKey ? s.active.c : h.c;
      this.select(0, Math.min(anchor, h.c), s.rows - 1, Math.max(anchor, h.c), { r: this.firstVisibleRow(), c: anchor });
      this.drag = { kind: "cols", ax: anchor, ay: 0, lastX: x, lastY: y };
    } else if (h.kind === "row") {
      const anchor = e.shiftKey ? s.active.r : h.r;
      this.select(Math.min(anchor, h.r), 0, Math.max(anchor, h.r), s.cols - 1, { r: anchor, c: 0 });
      this.drag = { kind: "rows", ax: 0, ay: anchor, lastX: x, lastY: y };
    } else {
      if (e.shiftKey) {
        this.select(s.active.r, s.active.c, h.r, h.c, s.active);
      } else this.select(h.r, h.c, h.r, h.c);
      this.drag = { kind: "cells", ax: s.active.c, ay: s.active.r, lastX: x, lastY: y };
    }
    const move = (ev: MouseEvent) => this.onDragMove(ev);
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      cancelAnimationFrame(this.autoScroll);
      this.autoScroll = 0;
      this.drag = null;
      if (this.resize) {
        const r = this.resize;
        this.resize = null;
        const delta = r.cur - r.start;
        const size = Math.max(r.kind === "col" ? 8 : 6, Math.round(r.orig + delta));
        if (delta !== 0) this.setSize(r.kind, r.i, size);
        this.redraw();
      }
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  private firstVisibleRow() {
    return this.sheet.rowAt(this.sy0);
  }

  /** Set the size of a column / row, or of every selected one when it is part of a full selection. */
  setSize(kind: "col" | "row", i: number, px: number) {
    const s = this.sheet;
    const sel = norm(s.sel);
    const full = kind === "col" ? sel.r1 === 0 && sel.r2 >= s.rows - 1 : sel.c1 === 0 && sel.c2 >= s.cols - 1;
    const [a, b] = kind === "col" ? [sel.c1, sel.c2] : [sel.r1, sel.r2];
    const targets = full && i >= a && i <= b ? range(a, b) : [i];
    s.edit(() => {
      for (const t of targets) (kind === "col" ? s.colW : s.rowH).set(t, px);
    });
    this.afterChange();
  }

  private onDragMove(e: MouseEvent) {
    const { x, y } = this.pos(e);
    if (this.resize) {
      const r = this.resize;
      const min = r.kind === "col" ? r.start - r.orig + 8 : r.start - r.orig + 6;
      r.cur = Math.max(min, r.kind === "col" ? x : y);
      const size = Math.round(r.orig + r.cur - r.start);
      this.hooks.onStatus(`${r.kind === "col" ? "열 너비" : "행 높이"}: ${size}px`);
      this.redraw();
      return;
    }
    if (!this.drag) return;
    this.drag.lastX = x;
    this.drag.lastY = y;
    this.extendDrag();
    const out = x < RH || x > this.W || y < CH || y > this.H;
    if (out && !this.autoScroll) {
      const step = () => {
        if (!this.drag) return;
        const d = this.drag;
        const dx = d.lastX > this.W ? d.lastX - this.W : d.lastX < RH ? d.lastX - RH : 0;
        const dy = d.lastY > this.H ? d.lastY - this.H : d.lastY < CH ? d.lastY - CH : 0;
        if (!dx && !dy) {
          this.autoScroll = 0;
          return;
        }
        if (d.kind !== "rows") this.scroller.scrollLeft += (dx / 2) * this.zoom;
        if (d.kind !== "cols") this.scroller.scrollTop += (dy / 2) * this.zoom;
        this.extendDrag();
        this.autoScroll = requestAnimationFrame(step);
      };
      this.autoScroll = requestAnimationFrame(step);
    }
  }

  private extendDrag() {
    const d = this.drag!;
    const s = this.sheet;
    const x = clamp(d.lastX, RH + 1, this.W - 1);
    const y = clamp(d.lastY, CH + 1, this.H - 1);
    if (d.kind === "cells") {
      const r = this.rowAtY(y);
      const c = this.colAtX(x);
      const a = s.active;
      const nr = norm({ r1: d.ay, c1: d.ax, r2: r, c2: c });
      if (nr.r1 !== s.sel.r1 || nr.r2 !== s.sel.r2 || nr.c1 !== s.sel.c1 || nr.c2 !== s.sel.c2) {
        s.sel = nr;
        s.active = a;
        this.redraw();
        this.hooks.onSelect();
      }
    } else if (d.kind === "cols") {
      const c = this.colAtX(x);
      s.sel = { r1: 0, r2: s.rows - 1, c1: Math.min(d.ax, c), c2: Math.max(d.ax, c) };
      this.redraw();
      this.hooks.onSelect();
    } else {
      const r = this.rowAtY(y);
      s.sel = { r1: Math.min(d.ay, r), r2: Math.max(d.ay, r), c1: 0, c2: s.cols - 1 };
      this.redraw();
      this.hooks.onSelect();
    }
  }

  private onDblClick(e: MouseEvent) {
    const { x, y } = this.pos(e);
    const h = this.hit(x, y);
    if (h.kind === "colResize") {
      this.setSize("col", h.c, this.autofitCol(h.c));
    } else if (h.kind === "rowResize") {
      this.sheet.edit(() => this.sheet.rowH.delete(h.r));
      this.afterChange();
    } else if (h.kind === "cell") {
      this.beginEdit("edit", this.sheet.value(this.sheet.active.r, this.sheet.active.c), true);
    }
  }

  private onContext(e: MouseEvent) {
    e.preventDefault();
    if (this.editing) this.commit(null);
    const { x, y } = this.pos(e);
    const pic = this.imageAt(x, y);
    if (pic) {
      this.selectImage(pic.img.id);
      this.hooks.onContextMenu(e.clientX, e.clientY, "image");
      return;
    }
    if (this.selImage) this.selectImage(null);
    const h = this.hit(x, y);
    const s = this.sheet;
    const sel = this.selection();
    if (h.kind === "cell") {
      if (!contains(sel, h.r, h.c)) this.select(h.r, h.c);
      this.hooks.onContextMenu(e.clientX, e.clientY, "cell");
    } else if (h.kind === "col" || h.kind === "colResize") {
      if (!(sel.r1 === 0 && sel.r2 >= s.rows - 1 && h.c >= sel.c1 && h.c <= sel.c2))
        this.select(0, h.c, s.rows - 1, h.c, { r: this.firstVisibleRow(), c: h.c });
      this.hooks.onContextMenu(e.clientX, e.clientY, "col");
    } else if (h.kind === "row" || h.kind === "rowResize") {
      if (!(sel.c1 === 0 && sel.c2 >= s.cols - 1 && h.r >= sel.r1 && h.r <= sel.r2)) this.select(h.r, 0, h.r, s.cols - 1, { r: h.r, c: 0 });
      this.hooks.onContextMenu(e.clientX, e.clientY, "row");
    }
  }

  // ---------- editing ----------

  private placeEditor() {
    if (!this.sheet) return;
    const s = this.sheet;
    const ed = this.editing;
    const r = ed ? ed.r : s.active.r;
    const c = ed ? ed.c : s.active.c;
    const rc = this.cellRect(r, c);
    const ta = this.editor;
    const x = clamp(rc.x, RH, this.W);
    const y = clamp(rc.y, CH, this.H);
    // The editor is laid out in sheet px and scaled with the view.
    ta.style.left = `${(x - 1) * this.zoom}px`;
    ta.style.top = `${(y - 1) * this.zoom}px`;
    ta.style.transform = this.zoom === 1 ? "" : `scale(${this.zoom})`;
    ta.style.transformOrigin = "0 0";
    if (ed) {
      ta.style.minWidth = `${rc.w + 1}px`;
      ta.style.minHeight = `${rc.h + 1}px`;
      ta.style.maxWidth = `${Math.max(rc.w + 1, this.W - x)}px`;
      this.autosize();
    } else {
      ta.style.width = "1px";
      ta.style.height = "1px";
    }
  }

  private autosize() {
    const ta = this.editor;
    ta.style.width = "0px";
    ta.style.height = "0px";
    ta.style.width = `${Math.min(ta.scrollWidth + 8, parseFloat(ta.style.maxWidth) || 9999)}px`;
    ta.style.height = `${ta.scrollHeight + 2}px`;
  }

  beginEdit(mode: Editing["mode"], text: string, setValue: boolean) {
    const s = this.sheet;
    const { r, c } = s.active;
    this.scrollIntoView(r, c);
    this.editing = { r, c, mode, original: s.value(r, c) };
    const st = s.style(r, c);
    const ta = this.editor;
    ta.classList.remove("idle");
    ta.style.font = fontOf(st);
    ta.style.color = st?.fc ?? C.text;
    ta.style.background = st?.bg ?? "#fff";
    ta.style.textAlign = st?.ha ?? (isNumber(text) ? "right" : "left");
    ta.style.whiteSpace = st?.wrap ? "pre-wrap" : "pre";
    if (setValue) {
      ta.value = text;
      ta.setSelectionRange(text.length, text.length);
    }
    this.placeEditor();
    this.hooks.onSelect();
  }

  private onInput() {
    if (!this.editing) {
      if (this.composing || this.editor.value) this.beginEdit("replace", "", false);
      else return;
    }
    this.autosize();
    this.hooks.onSelect();
  }

  /** Current editor text while editing (formula bar mirror). */
  editText(): string | null {
    return this.editing ? this.editor.value : null;
  }

  commit(move: "down" | "up" | "right" | "left" | null) {
    const ed = this.editing;
    if (!ed) return;
    const v = this.editor.value;
    this.editing = null;
    this.idleEditor();
    if (v !== ed.original) this.setValue(ed.r, ed.c, v);
    if (move) this.move(move);
    else this.hooks.onSelect();
  }

  cancel() {
    this.editing = null;
    this.idleEditor();
    this.hooks.onSelect();
  }

  private idleEditor() {
    const ta = this.editor;
    ta.value = "";
    ta.classList.add("idle");
    ta.style.minWidth = ta.style.minHeight = "";
    this.placeEditor();
    this.redraw();
  }

  private afterChange() {
    this.changed();
  }

  /** After a content change (undo step taken): redraw and notify. */
  changed() {
    if (!this.keepMarquee) this.clearMarquee();
    this.sheet.fitExtent();
    this.clampSelection();
    this.updateSpacer();
    this.placeEditor();
    this.redraw();
    this.hooks.onChange();
    this.hooks.onSelect();
  }

  // ---------- keyboard ----------

  /** Move the active cell (Enter / Tab / arrows), collapsing the selection. */
  move(dir: "down" | "up" | "right" | "left", extend = false, jump = false) {
    const s = this.sheet;
    if (extend) {
      // Move the far corner of the selection.
      const sel = norm(s.sel);
      const a = s.active;
      let fr = sel.r1 === a.r ? sel.r2 : sel.r1;
      let fc = sel.c1 === a.c ? sel.c2 : sel.c1;
      if (dir === "down") fr = jump ? this.jump(fr, fc, 1, 0).r : fr + 1;
      if (dir === "up") fr = jump ? this.jump(fr, fc, -1, 0).r : fr - 1;
      if (dir === "right") fc = jump ? this.jump(fr, fc, 0, 1).c : fc + 1;
      if (dir === "left") fc = jump ? this.jump(fr, fc, 0, -1).c : fc - 1;
      fr = clamp(fr, 0, s.rows - 1);
      fc = clamp(fc, 0, s.cols - 1);
      s.sel = norm({ r1: a.r, c1: a.c, r2: fr, c2: fc });
      this.scrollIntoView(fr, fc);
      this.redraw();
      this.hooks.onSelect();
      return;
    }
    const m = s.mergeAt(s.active.r, s.active.c);
    let { r, c } = s.active;
    if (jump) {
      const d = dir === "down" ? [1, 0] : dir === "up" ? [-1, 0] : dir === "right" ? [0, 1] : [0, -1];
      ({ r, c } = this.jump(r, c, d[0], d[1]));
    } else {
      if (dir === "down") r = (m ? m.r2 : r) + 1;
      if (dir === "up") r = r - 1;
      if (dir === "right") c = (m ? m.c2 : c) + 1;
      if (dir === "left") c = c - 1;
    }
    r = clamp(r, 0, s.rows - 1);
    c = clamp(c, 0, s.cols - 1);
    this.select(r, c);
    this.scrollIntoView(r, c);
  }

  /** Ctrl+arrow: to the edge of the data block (like Excel). */
  private jump(r: number, c: number, dr: number, dc: number) {
    const s = this.sheet;
    const filled = (rr: number, cc: number) => !!s.value(rr, cc);
    const inside = (rr: number, cc: number) => rr >= 0 && cc >= 0 && rr < s.rows && cc < s.cols;
    let rr = r + dr;
    let cc = c + dc;
    if (!inside(rr, cc)) return { r, c };
    if (filled(r, c) && filled(rr, cc)) {
      while (inside(rr + dr, cc + dc) && filled(rr + dr, cc + dc)) {
        rr += dr;
        cc += dc;
      }
      return { r: rr, c: cc };
    }
    while (inside(rr, cc) && !filled(rr, cc)) {
      if (!inside(rr + dr, cc + dc)) return { r: rr, c: cc };
      rr += dr;
      cc += dc;
    }
    return { r: rr, c: cc };
  }

  private onKey(e: KeyboardEvent) {
    const mod = e.ctrlKey || e.metaKey;
    if (this.editing) {
      if (e.isComposing || e.keyCode === 229) {
        if (e.key === "Enter") this.enterAfterComposition = { shift: e.shiftKey };
        return;
      }
      const ed = this.editing;
      if (e.key === "Enter" && (e.altKey || (e.ctrlKey && !e.metaKey))) {
        // Alt+Enter: new line in the cell.
        e.preventDefault();
        const ta = this.editor;
        const p = ta.selectionStart;
        ta.setRangeText("\n", p, ta.selectionEnd, "end");
        this.autosize();
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        this.commit(e.shiftKey ? "up" : "down");
      } else if (e.key === "Tab") {
        e.preventDefault();
        this.commit(e.shiftKey ? "left" : "right");
      } else if (e.key === "Escape") {
        e.preventDefault();
        this.cancel();
      } else if (ed.mode === "replace" && !e.shiftKey && !mod && e.key.startsWith("Arrow")) {
        e.preventDefault();
        this.commit(arrowDir(e.key));
      }
      return;
    }

    const s = this.sheet;
    const pic = this.selImage ? s.images.find((i) => i.id === this.selImage) : null;
    if (pic) {
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        this.deleteImage(pic.id);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        this.selectImage(null);
        return;
      }
      if (e.key.startsWith("Arrow") && !mod) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const d = arrowDir(e.key);
        const b = this.imgBox(pic);
        this.placeImage(pic.id, { ...b, x: b.x + (d === "left" ? -step : d === "right" ? step : 0), y: b.y + (d === "up" ? -step : d === "down" ? step : 0) });
        this.selImage = pic.id;
        return;
      }
      if (!mod) this.selectImage(null); // typing goes back to the cells
    }
    if (e.key.startsWith("Arrow")) {
      e.preventDefault();
      this.move(arrowDir(e.key), e.shiftKey, mod);
      return;
    }
    switch (e.key) {
      case "Enter":
        e.preventDefault();
        this.moveInSelection(e.shiftKey ? -1 : 1, "row");
        return;
      case "Tab":
        e.preventDefault();
        this.moveInSelection(e.shiftKey ? -1 : 1, "col");
        return;
      case "F2":
        e.preventDefault();
        this.beginEdit("edit", s.value(s.active.r, s.active.c), true);
        return;
      case "Delete":
      case "Backspace":
        e.preventDefault();
        this.clearValues();
        return;
      case "Escape":
        // Excel: Esc only removes the copy marquee; the clipboard stays pasteable.
        this.clearMarquee();
        return;
      case "Home":
        e.preventDefault();
        this.select(mod ? 0 : s.active.r, 0);
        this.scrollIntoView(mod ? 0 : s.active.r, 0);
        return;
      case "End": {
        e.preventDefault();
        const u = s.usedRange();
        if (u) {
          this.select(mod ? u.r2 : s.active.r, u.c2);
          this.scrollIntoView(mod ? u.r2 : s.active.r, u.c2);
        }
        return;
      }
      case "PageDown":
      case "PageUp": {
        e.preventDefault();
        const rows = Math.max(1, Math.floor((this.H - CH) / 22) - 1);
        const r = clamp(s.active.r + (e.key === "PageDown" ? rows : -rows), 0, s.rows - 1);
        this.scroller.scrollTop += (e.key === "PageDown" ? 1 : -1) * (this.H - CH - 22) * this.zoom;
        this.select(r, s.active.c);
        return;
      }
    }
    if (mod) {
      const k = e.key.toLowerCase();
      if (k === "a") {
        e.preventDefault();
        this.select(0, 0, s.rows - 1, s.cols - 1, s.active);
      } else if (k === "d") {
        e.preventDefault();
        this.fill("down");
      } else if (k === "r") {
        e.preventDefault();
        this.fill("right");
      }
      // c / x / v: native copy / cut / paste events on the textarea.
    }
  }

  /** Enter / Tab inside a multi-cell selection walks through it, like Excel. */
  private moveInSelection(step: number, axis: "row" | "col") {
    const s = this.sheet;
    const sel = norm(s.sel);
    if (sel.r1 === sel.r2 && sel.c1 === sel.c2) {
      this.move(axis === "row" ? (step > 0 ? "down" : "up") : step > 0 ? "right" : "left");
      return;
    }
    let { r, c } = s.active;
    if (axis === "row") {
      r += step;
      if (r > sel.r2) {
        r = sel.r1;
        c = c + 1 > sel.c2 ? sel.c1 : c + 1;
      } else if (r < sel.r1) {
        r = sel.r2;
        c = c - 1 < sel.c1 ? sel.c2 : c - 1;
      }
    } else {
      c += step;
      if (c > sel.c2) {
        c = sel.c1;
        r = r + 1 > sel.r2 ? sel.r1 : r + 1;
      } else if (c < sel.c1) {
        c = sel.c2;
        r = r - 1 < sel.r1 ? sel.r2 : r - 1;
      }
    }
    s.active = { r, c };
    this.scrollIntoView(r, c);
    this.placeEditor();
    this.redraw();
    this.hooks.onSelect();
  }

  clearValues() {
    const s = this.sheet;
    const sel = this.selection();
    s.edit(() => {
      for (const a of s.anchorsIn(this.limit(sel))) {
        const cell = s.get(a.r, a.c);
        if (cell?.v) s.put(a.r, a.c, { v: "", s: cell.s });
      }
    });
    this.afterChange();
  }

  /** Whole-row / whole-column selections: only up to the used area. */
  limit(a: Range): Range {
    // Only whole columns (every row) / whole rows (every column) are cut to the used area,
    // so a command on "column B" does not touch a million cells. A normal selection stays as is.
    const s = this.sheet;
    const allRows = a.r1 === 0 && a.r2 >= s.rows - 1;
    const allCols = a.c1 === 0 && a.c2 >= s.cols - 1;
    if (!allRows && !allCols) return a;
    const u = s.usedRange();
    return {
      r1: a.r1,
      c1: a.c1,
      r2: allRows ? Math.min(a.r2, Math.max(u?.r2 ?? 0, a.r1)) : a.r2,
      c2: allCols ? Math.min(a.c2, Math.max(u?.c2 ?? 0, a.c1)) : a.c2,
    };
  }

  /** Ctrl+D / Ctrl+R: copy the first row / column of the selection into the rest. */
  private fill(dir: "down" | "right") {
    const s = this.sheet;
    const sel = this.limit(this.selection());
    s.edit(() => {
      if (dir === "down") {
        const from = sel.r1 === sel.r2 ? sel.r1 - 1 : sel.r1;
        if (from < 0) return;
        for (let r = Math.max(sel.r1, from + 1); r <= sel.r2; r++)
          for (let c = sel.c1; c <= sel.c2; c++) s.put(r, c, s.get(from, c));
      } else {
        const from = sel.c1 === sel.c2 ? sel.c1 - 1 : sel.c1;
        if (from < 0) return;
        for (let r = sel.r1; r <= sel.r2; r++)
          for (let c = Math.max(sel.c1, from + 1); c <= sel.c2; c++) s.put(r, c, s.get(r, from));
      }
    });
    this.afterChange();
  }

  // ---------- clipboard ----------

  private onCopy(e: ClipboardEvent, cut: boolean) {
    if (this.editing) return;
    e.preventDefault();
    const s = this.sheet;
    const pic = this.selImage ? s.images.find((i) => i.id === this.selImage) : null;
    if (pic) {
      // A picture: other apps get an <img>; this app recognises its own id and duplicates it.
      this.imgClip = { ...pic };
      e.clipboardData?.setData("text/html", `<img data-rustsheet-img="${pic.id}" width="${Math.round(pic.w)}" height="${Math.round(pic.h)}" src="data:${imageMime(pic.data)};base64,${pic.data}">`);
      e.clipboardData?.setData("text/plain", "");
      this.hooks.onStatus(cut ? "그림을 잘라냈습니다." : "그림을 복사했습니다.");
      if (cut) this.deleteImage(pic.id);
      return;
    }
    const sel = this.limit(this.selection());
    const values: string[][] = [];
    const cells: (Cell | undefined)[][] = [];
    const html: HtmlCell[][] = [];
    for (let r = sel.r1; r <= sel.r2; r++) {
      const row: string[] = [];
      const crow: (Cell | undefined)[] = [];
      const hrow: HtmlCell[] = [];
      for (let c = sel.c1; c <= sel.c2; c++) {
        const cell = s.get(r, c);
        const m = s.mergeAt(r, c);
        const hiddenInMerge = !!m && (m.r1 !== r || m.c1 !== c);
        row.push(hiddenInMerge ? "" : display(cell?.v ?? "", cell?.s?.nf));
        crow.push(cell);
        hrow.push(
          hiddenInMerge
            ? { v: "", skip: true }
            : { v: display(cell?.v ?? "", cell?.s?.nf), s: cell?.s, colspan: m ? m.c2 - m.c1 + 1 : 1, rowspan: m ? m.r2 - m.r1 + 1 : 1 },
        );
      }
      values.push(row);
      cells.push(crow);
      html.push(hrow);
    }
    const tsv = toTSV(values);
    e.clipboardData?.setData("text/plain", tsv);
    const widths = range(sel.c1, sel.c2).map((c) => s.colWidth(c));
    const heights = range(sel.r1, sel.r2).map((r) => s.rowHeight(r));
    e.clipboardData?.setData("text/html", toHTML(html, widths, heights));
    this.clip = {
      tsv,
      w: sel.c2 - sel.c1 + 1,
      h: sel.r2 - sel.r1 + 1,
      cells,
      merges: s.merges
        .filter((m) => m.r1 >= sel.r1 && m.r2 <= sel.r2 && m.c1 >= sel.c1 && m.c2 <= sel.c2)
        .map((m) => ({ r1: m.r1 - sel.r1, c1: m.c1 - sel.c1, r2: m.r2 - sel.r1, c2: m.c2 - sel.c1 })),
    };
    this.hooks.onStatus(`${values.length}행 × ${values[0]?.length ?? 0}열 ${cut ? "잘라내기" : "복사"} · 붙여넣을 곳을 선택하세요 (Esc: 표시 해제)`);
    if (cut) this.clearValues();
    this.setMarquee(sel, cut);
  }

  private onPaste(e: ClipboardEvent) {
    if (this.editing) return;
    e.preventDefault();
    const text = e.clipboardData?.getData("text/plain") ?? "";
    const html = e.clipboardData?.getData("text/html") ?? "";
    // Pictures: a screenshot / copied image (no table on the clipboard) becomes a picture at the active cell.
    if (!/<table/i.test(html)) {
      const own = /data-rustsheet-img="([^"]+)"/.exec(html);
      if (own && this.imgClip && this.imgClip.id === own[1]) {
        const c = this.imgClip;
        this.insertImage(c.data, c.w, c.h, c.name ?? "");
        return;
      }
      const file = [...(e.clipboardData?.items ?? [])].find((i) => i.kind === "file" && i.type.startsWith("image/"))?.getAsFile();
      if (file && !text.trim()) {
        void this.insertImageBlob(file, file.name && file.name !== "image.png" ? file.name : "");
        return;
      }
      const uri = /<img[^>]+src=["']data:image\/(png|jpeg|gif|bmp);base64,([^"']+)["']/i.exec(html);
      if (uri && !text.trim()) {
        const w = Number(/width=["']?(\d+)/i.exec(uri[0])?.[1]) || 0;
        const h = Number(/height=["']?(\d+)/i.exec(uri[0])?.[1]) || 0;
        if (w && h) this.insertImage(uri[2], w, h);
        else void this.insertImageBlob(new Blob([Uint8Array.from(atob(uri[2]), (ch) => ch.charCodeAt(0))], { type: `image/${uri[1]}` }));
        return;
      }
      if (file) {
        void this.insertImageBlob(file);
        return;
      }
    }
    const internal = this.clip && this.clip.tsv === text ? this.clip : null;
    // Another spreadsheet (Excel, Google Sheets, LibreOffice, another RustSheet window):
    // read its HTML for styles, borders, merges, number formats and sizes.
    let styled: PastedTable | null = null;
    if (!internal && html && /<table/i.test(html)) {
      const t = parseHtmlTable(html);
      if (t && t.source !== "html") styled = t;
    }
    let rows = text ? parseTSV(text) : html ? parseHTMLTable(html) ?? [] : [];
    if (rows.length > 1 && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === "") rows = rows.slice(0, -1);
    if (!rows.length && !internal && !styled) return;
    // Pasting a copy keeps the marquee (paste again elsewhere); pasting a cut, or outside data, ends it.
    const keep = !!internal && !!this.marquee && !this.marquee.cut;
    const block: Clip | null = internal ?? (styled ? { tsv: text, w: styled.w, h: styled.h, cells: styled.cells, merges: styled.merges } : null);
    const sel = this.selection();
    const { h, w, repR, repC } = this.pasteBlock(sel, block, rows, styled, keep);
    if (!keep) this.clearMarquee();
    if (styled) {
      const s = this.sheet;
      const version = s.version;
      const plain = styled.cells.map((r) => Array.from({ length: styled.w }, (_, c) => r[c]?.v ?? ""));
      const from = { excel: "엑셀", sheets: "구글 시트", libreoffice: "LibreOffice", numbers: "Numbers", rustsheet: "RustSheet", html: "웹" }[styled.source];
      this.hooks.onStatus(`${h * repR}행 × ${w * repC}열 붙여넣기 (${from} 서식 포함)`);
      toast(`${from}에서 서식·병합까지 붙여넣었습니다.`, {
        label: "값만 붙여넣기",
        run: () => {
          if (this.sheet !== s || s.version !== version) {
            toast("이후에 내용이 바뀌어 되돌릴 수 없습니다. 실행 취소 후 다시 붙여넣으세요.");
            return;
          }
          s.undo();
          this.pasteBlock(sel, null, plain, null, false);
          this.hooks.onStatus("값만 붙여넣기 (이 시트의 서식 유지)");
        },
      }, 6000);
    } else {
      this.hooks.onStatus(`${h * repR}행 × ${w * repC}열 붙여넣기`);
    }
  }

  /** Paste a block (cells + merges, with styles) or plain rows (values into the existing formatting). */
  private pasteBlock(sel: Range, block: Clip | null, rows: string[][], sizes: PastedTable | null, keep: boolean) {
    const s = this.sheet;
    const h = block ? block.h : rows.length;
    const w = block ? block.w : Math.max(...rows.map((r) => r.length));
    // A single value into a bigger selection fills it; a block repeats when it fits evenly.
    const selH = sel.r2 - sel.r1 + 1;
    const selW = sel.c2 - sel.c1 + 1;
    const repR = selH % h === 0 && selH > h ? selH / h : 1;
    const repC = selW % w === 0 && selW > w ? selW / w : 1;
    const total: Range = { r1: sel.r1, c1: sel.c1, r2: sel.r1 + h * repR - 1, c2: sel.c1 + w * repC - 1 };
    s.edit(() => {
      if (total.r2 >= s.rows) s.rows = Math.min(MAX_ROWS, total.r2 + 50);
      if (total.c2 >= s.cols) s.cols = Math.min(MAX_COLS, total.c2 + 5);
      if (block) s.merges = s.merges.filter((m) => !intersects(m, total));
      for (let i = 0; i < repR; i++) {
        for (let j = 0; j < repC; j++) {
          const r0 = sel.r1 + i * h;
          const c0 = sel.c1 + j * w;
          for (let r = 0; r < h; r++) {
            for (let c = 0; c < w; c++) {
              if (block) s.put(r0 + r, c0 + c, block.cells[r]?.[c]);
              else {
                const m = s.mergeAt(r0 + r, c0 + c);
                if (m && (m.r1 !== r0 + r || m.c1 !== c0 + c)) continue;
                const v = rows[r]?.[c] ?? "";
                const cur = s.get(r0 + r, c0 + c);
                let st = cur?.s;
                if (v.includes("\n") && !st?.wrap) st = { ...st, wrap: true };
                s.put(r0 + r, c0 + c, { v, s: st });
              }
            }
          }
          if (block) for (const m of block.merges) s.merges.push({ r1: m.r1 + r0, c1: m.c1 + c0, r2: m.r2 + r0, c2: m.c2 + c0 });
          // Source column widths / row heights, only where this sheet still has the default size
          // (a form already laid out here keeps its sizes).
          if (sizes) {
            sizes.colWidths.forEach((px, c) => {
              if (px && i === 0 && !s.colW.has(c0 + c)) s.colW.set(c0 + c, Math.max(8, Math.min(px, 1200)));
            });
            sizes.rowHeights.forEach((px, r) => {
              if (px && j === 0 && !s.rowH.has(r0 + r) && Math.abs(px - DEFAULT_ROW) > 2) s.rowH.set(r0 + r, Math.max(6, Math.min(px, 600)));
            });
          }
        }
      }
    });
    s.sel = total;
    this.keepMarquee = keep;
    try {
      this.afterChange();
    } finally {
      this.keepMarquee = false;
    }
    return { h, w, repR, repC };
  }

  private clampSelection() {
    const s = this.sheet;
    const a = norm(s.sel);
    s.sel = {
      r1: clamp(a.r1, 0, s.rows - 1),
      r2: clamp(a.r2, 0, s.rows - 1),
      c1: clamp(a.c1, 0, s.cols - 1),
      c2: clamp(a.c2, 0, s.cols - 1),
    };
    s.active = { r: clamp(s.active.r, 0, s.rows - 1), c: clamp(s.active.c, 0, s.cols - 1) };
    const m = s.mergeAt(s.active.r, s.active.c);
    if (m) s.active = { r: m.r1, c: m.c1 };
  }
}

function arrowDir(k: string): "down" | "up" | "right" | "left" {
  return k === "ArrowDown" ? "down" : k === "ArrowUp" ? "up" : k === "ArrowRight" ? "right" : "left";
}

function clamp(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, v));
}

function range(a: number, b: number) {
  const out: number[] = [];
  for (let i = a; i <= b; i++) out.push(i);
  return out;
}
