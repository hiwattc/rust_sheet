// Formatting and structure commands on the current selection (toolbar, menus, shortcuts).

import type { Grid } from "./grid";
import { cleanStyle, norm, type BorderSide, type Range, type Style } from "./model";

export type BorderPreset = "all" | "outer" | "thickOuter" | "bottom" | "top" | "left" | "right" | "inner" | "none";

/** Apply a style change to every visible cell (merge = its top-left) in the selection. */
export function applyStyle(g: Grid, fn: (s: Style) => Style) {
  const s = g.sheet;
  const sel = g.limit(g.selection());
  s.edit(() => {
    for (const a of s.anchorsIn(sel)) {
      const cell = s.get(a.r, a.c);
      s.put(a.r, a.c, { v: cell?.v ?? "", s: cleanStyle(fn({ ...cell?.s })) });
    }
  });
  done(g);
}

export function setProp<K extends keyof Style>(g: Grid, k: K, v: Style[K] | undefined) {
  applyStyle(g, (st) => {
    if (v === undefined) delete st[k];
    else st[k] = v;
    return st;
  });
}

/** B / I / U / S: on for all unless all already on. */
export function toggle(g: Grid, k: "b" | "i" | "u" | "st") {
  const s = g.sheet;
  const cur = s.style(s.active.r, s.active.c)?.[k] ?? false;
  setProp(g, k, !cur || undefined);
}

export function borders(g: Grid, preset: BorderPreset, side: BorderSide = { s: "thin" }) {
  const s = g.sheet;
  const sel = g.limit(g.selection());
  const thick: BorderSide = { s: "medium", c: side.c };
  s.edit(() => {
    for (const a of s.anchorsIn(sel)) {
      const r1 = a.r;
      const c1 = a.c;
      const r2 = a.m ? a.m.r2 : a.r;
      const c2 = a.m ? a.m.c2 : a.c;
      const top = r1 === sel.r1;
      const bottom = r2 === sel.r2;
      const left = c1 === sel.c1;
      const right = c2 === sel.c2;
      const cell = s.get(r1, c1);
      const st: Style = { ...cell?.s };
      const set = (k: "bt" | "br" | "bb" | "bl", b: BorderSide | undefined) => {
        if (b) st[k] = { ...b };
        else delete st[k];
      };
      switch (preset) {
        case "all":
          set("bt", side);
          set("br", side);
          set("bb", side);
          set("bl", side);
          break;
        case "outer":
        case "thickOuter": {
          const b = preset === "outer" ? side : thick;
          if (top) set("bt", b);
          if (bottom) set("bb", b);
          if (left) set("bl", b);
          if (right) set("br", b);
          break;
        }
        case "inner":
          if (!top) set("bt", side);
          if (!bottom) set("bb", side);
          if (!left) set("bl", side);
          if (!right) set("br", side);
          break;
        case "bottom":
          if (bottom) set("bb", side);
          break;
        case "top":
          if (top) set("bt", side);
          break;
        case "left":
          if (left) set("bl", side);
          break;
        case "right":
          if (right) set("br", side);
          break;
        case "none":
          set("bt", undefined);
          set("br", undefined);
          set("bb", undefined);
          set("bl", undefined);
          break;
      }
      s.put(r1, c1, { v: cell?.v ?? "", s: cleanStyle(st) });
    }
    if (preset === "none") {
      // Also the neighbours' facing sides, so the lines really disappear.
      for (let c = sel.c1; c <= sel.c2; c++) {
        strip(g, sel.r1 - 1, c, "bb");
        strip(g, sel.r2 + 1, c, "bt");
      }
      for (let r = sel.r1; r <= sel.r2; r++) {
        strip(g, r, sel.c1 - 1, "br");
        strip(g, r, sel.c2 + 1, "bl");
      }
    }
  });
  done(g);
}

function strip(g: Grid, r: number, c: number, k: "bt" | "br" | "bb" | "bl") {
  if (r < 0 || c < 0) return;
  const s = g.sheet;
  const cell = s.get(r, c);
  if (!cell?.s?.[k]) return;
  const st = { ...cell.s };
  delete st[k];
  s.put(r, c, { v: cell.v, s: cleanStyle(st) });
}

/** Merge the selection, keeping the first non-empty value. Returns false when nothing to do. */
export function merge(g: Grid, mode: "all" | "across" = "all"): boolean {
  const s = g.sheet;
  const sel = g.limit(g.selection());
  if (sel.r1 === sel.r2 && sel.c1 === sel.c2) return false;
  s.edit(() => {
    s.merges = s.merges.filter((m) => !(m.r1 >= sel.r1 && m.r2 <= sel.r2 && m.c1 >= sel.c1 && m.c2 <= sel.c2));
    const groups: Range[] =
      mode === "across" ? rows(sel).map((r) => ({ r1: r, r2: r, c1: sel.c1, c2: sel.c2 })) : [sel];
    for (const m of groups) {
      if (m.r1 === m.r2 && m.c1 === m.c2) continue;
      let first = s.get(m.r1, m.c1);
      if (!first?.v) {
        outer: for (let r = m.r1; r <= m.r2; r++)
          for (let c = m.c1; c <= m.c2; c++) {
            const cell = s.get(r, c);
            if (cell?.v) {
              first = { v: cell.v, s: s.get(m.r1, m.c1)?.s ?? cell.s };
              break outer;
            }
          }
      }
      // Right / bottom edge borders move onto the anchor (merged areas use its style).
      const st: Style = { ...first?.s };
      const tr = s.style(m.r1, m.c2);
      const bl = s.style(m.r2, m.c1);
      if (!st.br && tr?.br) st.br = tr.br;
      if (!st.bb && bl?.bb) st.bb = bl.bb;
      for (let r = m.r1; r <= m.r2; r++) for (let c = m.c1; c <= m.c2; c++) s.put(r, c, undefined);
      s.put(m.r1, m.c1, { v: first?.v ?? "", s: cleanStyle({ ...st, ha: st.ha ?? "center", va: st.va ?? "middle" }) });
      s.merges.push(m);
    }
  });
  g.select(sel.r1, sel.c1, sel.r2, sel.c2);
  done(g);
  return true;
}

export function unmerge(g: Grid) {
  const s = g.sheet;
  const sel = g.selection();
  s.edit(() => {
    s.merges = s.merges.filter((m) => !(m.r1 >= sel.r1 && m.r2 <= sel.r2 && m.c1 >= sel.c1 && m.c2 <= sel.c2));
  });
  done(g);
}

export function hasMerge(g: Grid): boolean {
  const s = g.sheet;
  const sel = g.selection();
  return s.merges.some((m) => m.r1 >= sel.r1 && m.r2 <= sel.r2 && m.c1 >= sel.c1 && m.c2 <= sel.c2);
}

/** Lose values in other cells of the merge? (to warn before merging) */
export function mergeLosesData(g: Grid): boolean {
  const s = g.sheet;
  const sel = g.limit(g.selection());
  let n = 0;
  for (let r = sel.r1; r <= sel.r2; r++) for (let c = sel.c1; c <= sel.c2; c++) if (s.value(r, c)) n++;
  return n > 1;
}

export function clearFormat(g: Grid) {
  applyStyle(g, () => ({}));
}

export function clearAll(g: Grid) {
  const s = g.sheet;
  const sel = g.limit(g.selection());
  s.edit(() => {
    for (let r = sel.r1; r <= sel.r2; r++) for (let c = sel.c1; c <= sel.c2; c++) s.put(r, c, undefined);
    s.merges = s.merges.filter((m) => !(m.r1 >= sel.r1 && m.r2 <= sel.r2 && m.c1 >= sel.c1 && m.c2 <= sel.c2));
  });
  done(g);
}

export function insertRows(g: Grid, below: boolean) {
  const s = g.sheet;
  const sel = norm(s.sel);
  const n = sel.r2 - sel.r1 + 1;
  const at = below ? sel.r2 + 1 : sel.r1;
  s.edit(() => {
    s.insertRows(at, n);
    // New rows take the height and style of the row they were inserted next to (like Excel).
    const src = below ? sel.r2 : at + n;
    const h = s.rowH.get(src);
    for (let i = 0; i < n; i++) {
      if (h) s.rowH.set(at + i, h);
      for (let c = 0; c < s.cols; c++) {
        const st = s.style(src, c);
        if (st && !s.mergeAt(src, c)) s.put(at + i, c, { v: "", s: st });
      }
    }
  });
  g.select(at, sel.c1 === 0 && sel.c2 >= s.cols - 1 ? 0 : s.active.c, at + n - 1, sel.c1 === 0 && sel.c2 >= s.cols - 1 ? s.cols - 1 : s.active.c);
  done(g);
}

export function deleteRows(g: Grid) {
  const s = g.sheet;
  const sel = norm(s.sel);
  s.edit(() => s.deleteRows(sel.r1, sel.r2 - sel.r1 + 1));
  g.select(sel.r1, s.active.c);
  done(g);
}

export function insertCols(g: Grid, right: boolean) {
  const s = g.sheet;
  const sel = norm(s.sel);
  const n = sel.c2 - sel.c1 + 1;
  const at = right ? sel.c2 + 1 : sel.c1;
  s.edit(() => {
    s.insertCols(at, n);
    const src = right ? sel.c2 : at + n;
    const w = s.colW.get(src);
    for (let i = 0; i < n; i++) if (w) s.colW.set(at + i, w);
  });
  g.select(sel.r1 === 0 && sel.r2 >= s.rows - 1 ? 0 : s.active.r, at, sel.r1 === 0 && sel.r2 >= s.rows - 1 ? s.rows - 1 : s.active.r, at + n - 1);
  done(g);
}

export function deleteCols(g: Grid) {
  const s = g.sheet;
  const sel = norm(s.sel);
  s.edit(() => s.deleteCols(sel.c1, sel.c2 - sel.c1 + 1));
  g.select(s.active.r, sel.c1);
  done(g);
}

export function freezeAtActive(g: Grid) {
  const s = g.sheet;
  s.edit(() => {
    if (s.freezeRows || s.freezeCols) {
      s.freezeRows = 0;
      s.freezeCols = 0;
    } else {
      s.freezeRows = s.active.r;
      s.freezeCols = s.active.c;
    }
  });
  done(g);
}

export function freezeTopRow(g: Grid) {
  const s = g.sheet;
  s.edit(() => {
    s.freezeRows = s.active.r + 1;
    s.freezeCols = 0;
  });
  done(g);
}

function rows(a: Range) {
  const out: number[] = [];
  for (let r = a.r1; r <= a.r2; r++) out.push(r);
  return out;
}

function done(g: Grid) {
  g.changed();
}
