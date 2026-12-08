// Sheet model on the frontend. Wire format = src-tauri/src/model.rs (JSON).
// Cell objects and style objects are treated as immutable: every change replaces them,
// so an undo snapshot can share them (shallow copies of the maps only).

export interface BorderSide {
  s: string; // thin | medium | thick | dashed | dotted | double | hair
  c?: string;
}

export interface Style {
  b?: boolean;
  i?: boolean;
  u?: boolean;
  st?: boolean;
  fnm?: string;
  fs?: number;
  fc?: string;
  bg?: string;
  ha?: "left" | "center" | "right";
  va?: "top" | "middle" | "bottom";
  wrap?: boolean;
  nf?: string;
  bt?: BorderSide;
  br?: BorderSide;
  bb?: BorderSide;
  bl?: BorderSide;
}

export interface Cell {
  v: string;
  s?: Style;
}

export interface Range {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

export interface PrintSetup {
  landscape: boolean;
  fitWidth: boolean;
  center: boolean;
}

/** Picture over the cells: anchored at (r, c) + (dx, dy) px, drawn w × h px. `data` = base64. */
export interface ImageItem {
  id: string;
  r: number;
  c: number;
  dx: number;
  dy: number;
  w: number;
  h: number;
  data: string;
  name?: string;
}

export function newImageId(): string {
  return `img-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

export interface SheetData {
  name: string;
  cells: { r: number; c: number; v: string; s?: Style }[];
  merges: Range[];
  colWidths: { i: number; px: number }[];
  rowHeights: { i: number; px: number }[];
  freezeRows: number;
  freezeCols: number;
  print: PrintSetup;
  images?: ImageItem[];
}

export interface WorkbookData {
  sheets: SheetData[];
}

export const DEFAULT_COL = 72;
export const DEFAULT_ROW = 22;
export const DEFAULT_FONT = "맑은 고딕";
export const DEFAULT_PT = 11;
export const MAX_COLS = 16384;
export const MAX_ROWS = 1048576;

const K = MAX_COLS;
export const key = (r: number, c: number) => r * K + c;
export const keyRow = (k: number) => Math.floor(k / K);
export const keyCol = (k: number) => k % K;

export function colName(c: number): string {
  let s = "";
  c += 1;
  while (c > 0) {
    const m = (c - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    c = Math.floor((c - 1) / 26);
  }
  return s;
}

export function parseRef(t: string): { r: number; c: number } | null {
  const m = /^\s*\$?([A-Za-z]{1,3})\$?(\d{1,7})\s*$/.exec(t);
  if (!m) return null;
  let c = 0;
  for (const ch of m[1].toUpperCase()) c = c * 26 + (ch.charCodeAt(0) - 64);
  const r = Number(m[2]);
  if (r < 1) return null;
  return { r: r - 1, c: c - 1 };
}

export function refText(r: Range): string {
  const a = colName(r.c1) + (r.r1 + 1);
  if (r.r1 === r.r2 && r.c1 === r.c2) return a;
  return `${a}:${colName(r.c2)}${r.r2 + 1}`;
}

export const norm = (a: Range): Range => ({
  r1: Math.min(a.r1, a.r2),
  c1: Math.min(a.c1, a.c2),
  r2: Math.max(a.r1, a.r2),
  c2: Math.max(a.c1, a.c2),
});

export const contains = (m: Range, r: number, c: number) => r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2;
export const intersects = (a: Range, b: Range) => a.r1 <= b.r2 && b.r1 <= a.r2 && a.c1 <= b.c2 && b.c1 <= a.c2;

export function cleanStyle(s: Style | undefined): Style | undefined {
  if (!s) return undefined;
  const out: Style = {};
  for (const [k, v] of Object.entries(s)) {
    if (v === undefined || v === false || v === null || v === "") continue;
    (out as Record<string, unknown>)[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

interface Snapshot {
  images: ImageItem[];
  cells: Map<number, Cell>;
  merges: Range[];
  colW: Map<number, number>;
  rowH: Map<number, number>;
  freezeRows: number;
  freezeCols: number;
  print: PrintSetup;
  name: string;
}

export class Sheet {
  name: string;
  cells = new Map<number, Cell>();
  merges: Range[] = [];
  colW = new Map<number, number>();
  rowH = new Map<number, number>();
  freezeRows = 0;
  freezeCols = 0;
  print: PrintSetup = { landscape: false, fitWidth: false, center: false };
  images: ImageItem[] = [];
  /** Display extent (grows while scrolling). */
  rows = 200;
  cols = 30;
  /** View state kept per sheet. */
  sel: Range = { r1: 0, c1: 0, r2: 0, c2: 0 };
  active = { r: 0, c: 0 };
  scroll = { x: 0, y: 0 };

  private undoStack: Snapshot[] = [];
  private redoStack: Snapshot[] = [];
  private colPos: number[] = [];
  private rowPos: number[] = [];
  /** Bumped on every change: views use it to know when to redraw / recompute. */
  version = 0;

  constructor(name = "Sheet1") {
    this.name = name;
  }

  static from(d: SheetData): Sheet {
    const s = new Sheet(d.name);
    for (const c of d.cells) s.cells.set(key(c.r, c.c), c.s ? { v: c.v ?? "", s: c.s } : { v: c.v ?? "" });
    s.merges = (d.merges ?? []).map(norm);
    for (const w of d.colWidths ?? []) s.colW.set(w.i, w.px);
    for (const h of d.rowHeights ?? []) s.rowH.set(h.i, h.px);
    s.freezeRows = d.freezeRows ?? 0;
    s.freezeCols = d.freezeCols ?? 0;
    s.print = { landscape: !!d.print?.landscape, fitWidth: !!d.print?.fitWidth, center: !!d.print?.center };
    s.images = (d.images ?? []).map((i) => ({ ...i, id: i.id || newImageId(), dx: i.dx ?? 0, dy: i.dy ?? 0 }));
    s.fitExtent();
    return s;
  }

  toData(): SheetData {
    const cells: SheetData["cells"] = [];
    const keys = [...this.cells.keys()].sort((a, b) => a - b);
    for (const k of keys) {
      const cell = this.cells.get(k)!;
      if (!cell.v && !cell.s) continue;
      const out: SheetData["cells"][number] = { r: keyRow(k), c: keyCol(k), v: cell.v };
      if (cell.s) out.s = cell.s;
      cells.push(out);
    }
    const out: SheetData = {
      name: this.name,
      cells,
      merges: this.merges.map((m) => ({ ...m })),
      colWidths: [...this.colW].sort((a, b) => a[0] - b[0]).map(([i, px]) => ({ i, px })),
      rowHeights: [...this.rowH].sort((a, b) => a[0] - b[0]).map(([i, px]) => ({ i, px })),
      freezeRows: this.freezeRows,
      freezeCols: this.freezeCols,
      print: { ...this.print },
    };
    if (this.images.length) out.images = this.images.map((i) => ({ ...i }));
    return out;
  }

  /** Replace the content with `d` (call inside edit() to make it one undo step). */
  assign(d: SheetData) {
    const n = Sheet.from(d);
    this.name = n.name;
    this.cells = n.cells;
    this.merges = n.merges;
    this.colW = n.colW;
    this.rowH = n.rowH;
    this.freezeRows = n.freezeRows;
    this.freezeCols = n.freezeCols;
    this.print = n.print;
    this.images = n.images;
    this.fitExtent();
  }

  /** Make the display extent cover the used area plus room to type. */
  fitExtent() {
    let ur = 0;
    let uc = 0;
    for (const k of this.cells.keys()) {
      ur = Math.max(ur, keyRow(k) + 1);
      uc = Math.max(uc, keyCol(k) + 1);
    }
    for (const m of this.merges) {
      ur = Math.max(ur, m.r2 + 1);
      uc = Math.max(uc, m.c2 + 1);
    }
    for (const i of this.images) {
      ur = Math.max(ur, i.r + 1);
      uc = Math.max(uc, i.c + 1);
    }
    this.rows = Math.min(MAX_ROWS, Math.max(this.rows, ur + 100, 200));
    this.cols = Math.min(MAX_COLS, Math.max(this.cols, uc + 10, 30));
    this.touch();
  }

  usedRange(): Range | null {
    let r2 = -1;
    let c2 = -1;
    for (const [k, cell] of this.cells) {
      if (!cell.v && !cell.s) continue;
      r2 = Math.max(r2, keyRow(k));
      c2 = Math.max(c2, keyCol(k));
    }
    for (const m of this.merges) {
      r2 = Math.max(r2, m.r2);
      c2 = Math.max(c2, m.c2);
    }
    return r2 < 0 ? null : { r1: 0, c1: 0, r2, c2 };
  }

  isEmpty(): boolean {
    return this.cells.size === 0 && this.merges.length === 0 && this.images.length === 0;
  }

  touch() {
    this.version++;
    this.colPos = [];
    this.rowPos = [];
  }

  // ---- geometry ----
  colWidth(c: number) {
    return this.colW.get(c) ?? DEFAULT_COL;
  }
  rowHeight(r: number) {
    return this.rowH.get(r) ?? DEFAULT_ROW;
  }
  private ensurePos() {
    if (this.colPos.length !== this.cols + 1) {
      const p = new Array<number>(this.cols + 1);
      p[0] = 0;
      for (let c = 0; c < this.cols; c++) p[c + 1] = p[c] + this.colWidth(c);
      this.colPos = p;
    }
    if (this.rowPos.length !== this.rows + 1) {
      const p = new Array<number>(this.rows + 1);
      p[0] = 0;
      for (let r = 0; r < this.rows; r++) p[r + 1] = p[r] + this.rowHeight(r);
      this.rowPos = p;
    }
  }
  colX(c: number) {
    this.ensurePos();
    return this.colPos[Math.min(c, this.cols)];
  }
  rowY(r: number) {
    this.ensurePos();
    return this.rowPos[Math.min(r, this.rows)];
  }
  totalW() {
    return this.colX(this.cols);
  }
  totalH() {
    return this.rowY(this.rows);
  }
  /** Column at content x (clamped). */
  colAt(x: number) {
    this.ensurePos();
    return bsearch(this.colPos, x, this.cols);
  }
  rowAt(y: number) {
    this.ensurePos();
    return bsearch(this.rowPos, y, this.rows);
  }

  // ---- cells ----
  get(r: number, c: number): Cell | undefined {
    return this.cells.get(key(r, c));
  }
  value(r: number, c: number): string {
    return this.cells.get(key(r, c))?.v ?? "";
  }
  style(r: number, c: number): Style | undefined {
    return this.cells.get(key(r, c))?.s;
  }
  /** Low level: no undo. */
  put(r: number, c: number, cell: Cell | undefined) {
    const k = key(r, c);
    const s = cleanStyle(cell?.s);
    if (!cell || (!cell.v && !s)) this.cells.delete(k);
    else this.cells.set(k, s ? { v: cell.v, s } : { v: cell.v });
  }

  mergeAt(r: number, c: number): Range | undefined {
    for (const m of this.merges) if (contains(m, r, c)) return m;
    return undefined;
  }

  /** Grow a range so every merge it touches is inside it. */
  expand(a: Range): Range {
    let r = norm(a);
    let changed = true;
    while (changed) {
      changed = false;
      for (const m of this.merges) {
        if (intersects(r, m) && (m.r1 < r.r1 || m.c1 < r.c1 || m.r2 > r.r2 || m.c2 > r.c2)) {
          r = { r1: Math.min(r.r1, m.r1), c1: Math.min(r.c1, m.c1), r2: Math.max(r.r2, m.r2), c2: Math.max(r.c2, m.c2) };
          changed = true;
        }
      }
    }
    return r;
  }

  /** Visible cells (merge = its top-left) in a range, each once. */
  anchorsIn(a: Range): { r: number; c: number; m?: Range }[] {
    const out: { r: number; c: number; m?: Range }[] = [];
    const seen = new Set<Range>();
    for (let r = a.r1; r <= a.r2; r++) {
      for (let c = a.c1; c <= a.c2; c++) {
        const m = this.mergeAt(r, c);
        if (m) {
          if (seen.has(m)) continue;
          seen.add(m);
          out.push({ r: m.r1, c: m.c1, m });
        } else out.push({ r, c });
      }
    }
    return out;
  }

  // ---- undo ----
  private snap(): Snapshot {
    return {
      images: this.images.map((i) => ({ ...i })),
      cells: new Map(this.cells),
      merges: this.merges.map((m) => ({ ...m })),
      colW: new Map(this.colW),
      rowH: new Map(this.rowH),
      freezeRows: this.freezeRows,
      freezeCols: this.freezeCols,
      print: { ...this.print },
      name: this.name,
    };
  }
  private restore(s: Snapshot) {
    this.images = s.images;
    this.cells = s.cells;
    this.merges = s.merges;
    this.colW = s.colW;
    this.rowH = s.rowH;
    this.freezeRows = s.freezeRows;
    this.freezeCols = s.freezeCols;
    this.print = s.print;
    this.name = s.name;
    this.fitExtent();
  }
  /** Run a change as one undo step. */
  edit(fn: () => void) {
    this.undoStack.push(this.snap());
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.redoStack = [];
    fn();
    this.touch();
  }
  canUndo() {
    return this.undoStack.length > 0;
  }
  canRedo() {
    return this.redoStack.length > 0;
  }
  undo(): boolean {
    const s = this.undoStack.pop();
    if (!s) return false;
    this.redoStack.push(this.snap());
    this.restore(s);
    return true;
  }
  redo(): boolean {
    const s = this.redoStack.pop();
    if (!s) return false;
    this.undoStack.push(this.snap());
    this.restore(s);
    return true;
  }

  // ---- structural edits (call inside edit()) ----
  private remap(fn: (r: number, c: number) => { r: number; c: number } | null) {
    const next = new Map<number, Cell>();
    for (const [k, cell] of this.cells) {
      const p = fn(keyRow(k), keyCol(k));
      if (p) next.set(key(p.r, p.c), cell);
    }
    this.cells = next;
  }

  insertRows(at: number, n: number) {
    this.remap((r, c) => ({ r: r >= at ? r + n : r, c }));
    this.merges = this.merges.map((m) =>
      m.r1 >= at ? { ...m, r1: m.r1 + n, r2: m.r2 + n } : m.r2 >= at ? { ...m, r2: m.r2 + n } : m,
    );
    this.rowH = shiftMap(this.rowH, at, n);
    this.images = this.images.map((i) => (i.r >= at ? { ...i, r: i.r + n } : i));
    if (this.freezeRows > at) this.freezeRows += n;
    this.rows += n;
  }

  deleteRows(at: number, n: number) {
    const end = at + n - 1;
    this.remap((r, c) => (r < at ? { r, c } : r > end ? { r: r - n, c } : null));
    this.merges = this.merges
      .map((m) => shrink(m.r1, m.r2, at, end, n, (r1, r2) => ({ ...m, r1, r2 })))
      .filter((m): m is Range => !!m && (m.r1 !== m.r2 || m.c1 !== m.c2));
    this.rowH = dropShift(this.rowH, at, n);
    this.images = this.images.filter((i) => i.r < at || i.r > end).map((i) => (i.r > end ? { ...i, r: i.r - n } : i));
    if (this.freezeRows > at) this.freezeRows = Math.max(at, this.freezeRows - n);
  }

  insertCols(at: number, n: number) {
    this.remap((r, c) => ({ r, c: c >= at ? c + n : c }));
    this.merges = this.merges.map((m) =>
      m.c1 >= at ? { ...m, c1: m.c1 + n, c2: m.c2 + n } : m.c2 >= at ? { ...m, c2: m.c2 + n } : m,
    );
    this.colW = shiftMap(this.colW, at, n);
    this.images = this.images.map((i) => (i.c >= at ? { ...i, c: i.c + n } : i));
    if (this.freezeCols > at) this.freezeCols += n;
    this.cols += n;
  }

  deleteCols(at: number, n: number) {
    const end = at + n - 1;
    this.remap((r, c) => (c < at ? { r, c } : c > end ? { r, c: c - n } : null));
    this.merges = this.merges
      .map((m) => shrink(m.c1, m.c2, at, end, n, (c1, c2) => ({ ...m, c1, c2 })))
      .filter((m): m is Range => !!m && (m.r1 !== m.r2 || m.c1 !== m.c2));
    this.colW = dropShift(this.colW, at, n);
    this.images = this.images.filter((i) => i.c < at || i.c > end).map((i) => (i.c > end ? { ...i, c: i.c - n } : i));
    if (this.freezeCols > at) this.freezeCols = Math.max(at, this.freezeCols - n);
  }

  clone(name: string): Sheet {
    const d = this.toData();
    d.name = name;
    return Sheet.from(d);
  }
}

function bsearch(pos: number[], x: number, n: number): number {
  if (x <= 0) return 0;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (pos[mid] <= x) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function shiftMap(m: Map<number, number>, at: number, n: number) {
  const out = new Map<number, number>();
  for (const [i, v] of m) out.set(i >= at ? i + n : i, v);
  return out;
}

function dropShift(m: Map<number, number>, at: number, n: number) {
  const out = new Map<number, number>();
  for (const [i, v] of m) {
    if (i < at) out.set(i, v);
    else if (i >= at + n) out.set(i - n, v);
  }
  return out;
}

/** Span [a1, a2] after deleting [at, end] (n items). */
function shrink<T>(a1: number, a2: number, at: number, end: number, n: number, make: (a: number, b: number) => T): T | null {
  if (a2 < at) return make(a1, a2);
  if (a1 > end) return make(a1 - n, a2 - n);
  const keepBefore = Math.max(0, at - a1);
  const keepAfter = Math.max(0, a2 - end);
  const len = keepBefore + keepAfter;
  if (len === 0) return null;
  const start = a1 < at ? a1 : at;
  return make(start, start + len - 1);
}

/** Sheet names: Excel rules (31 chars, no []:*?/\), unique. */
export function uniqueSheetName(name: string, taken: string[]): string {
  let base = name.replace(/[[\]:*?/\\]/g, "_").trim().replace(/^'+|'+$/g, "") || "Sheet";
  base = [...base].slice(0, 31).join("");
  const has = (n: string) => taken.some((t) => t.toLowerCase() === n.toLowerCase());
  if (!has(base)) return base;
  for (let k = 2; ; k++) {
    const suf = ` (${k})`;
    const cand = [...base].slice(0, 31 - suf.length).join("") + suf;
    if (!has(cand)) return cand;
  }
}
