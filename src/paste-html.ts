// Formatting-preserving paste from other spreadsheets' clipboard HTML.
//
// Excel (Windows / Mac) puts a full HTML document on the clipboard: a <style> block with
// `td {...}` defaults and `.xl65 {...}` classes (Office CSS: `border:.5pt solid windowtext`,
// `mso-number-format:"\#\,\#\#0"`, `background:#D9E1F2`), <col width> / <tr height> sizes,
// colspan / rowspan merges and `x:num` raw numbers. Google Sheets uses inline styles,
// `data-sheets-value`, and a `td {border:1px solid #cccccc}` gridline rule. LibreOffice uses
// attributes and tags (bgcolor, align, <font>, <b>, sdval / sdnum). Browsers may also have
// re-serialized the markup with inline styles; all of these end up in the same cascade below.

import type { BorderSide, Cell, Range, Style } from "./model";
import { DEFAULT_FONT, DEFAULT_PT } from "./model";

export type HtmlSource = "excel" | "sheets" | "libreoffice" | "numbers" | "rustsheet" | "html";

export interface PastedTable {
  source: HtmlSource;
  h: number;
  w: number;
  cells: (Cell | undefined)[][];
  /** Relative to the pasted block. */
  merges: Range[];
  /** Pixel sizes, undefined where the source gave none. */
  colWidths: (number | undefined)[];
  rowHeights: (number | undefined)[];
}

type Decl = [string, string];

// ---------- CSS ----------

/** `a:b; c:"x\;y"` -> [[a,b],[c,"x\;y"]] (quotes and backslash escapes respected). */
export function parseDecls(text: string): Decl[] {
  const out: Decl[] = [];
  let cur = "";
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\" && i + 1 < text.length) {
      cur += ch + text[++i];
      continue;
    }
    if (quote) {
      if (ch === quote) quote = "";
      cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === ";") {
      push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  push(cur);
  return out;
  function push(d: string) {
    const i = d.indexOf(":");
    if (i < 0) return;
    const k = d.slice(0, i).trim().toLowerCase();
    const v = d.slice(i + 1).trim().replace(/\s*!important$/i, "");
    if (k) out.push([k, v]);
  }
}

/** Rules for `table`, `tr`, `td`, `.cls`, `td.cls` from <style> text. */
function parseSheet(text: string): Map<string, Decl[]> {
  const rules = new Map<string, Decl[]>();
  const t = text.replace(/<!--|-->/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(t))) {
    const decls = parseDecls(m[2]);
    for (let sel of m[1].split(",")) {
      sel = sel.trim().toLowerCase().replace(/^td(?=\.)/, "");
      if (!/^(table|tr|td|\.[\w-]+)$/.test(sel)) continue;
      rules.set(sel, [...(rules.get(sel) ?? []), ...decls]);
    }
  }
  return rules;
}

// ---------- values ----------

const NAMED: Record<string, string> = {
  black: "#000000",
  windowtext: "#000000",
  white: "#FFFFFF",
  window: "#FFFFFF",
  red: "#FF0000",
  green: "#008000",
  blue: "#0000FF",
  yellow: "#FFFF00",
  gray: "#808080",
  grey: "#808080",
  silver: "#C0C0C0",
  navy: "#000080",
  maroon: "#800000",
  purple: "#800080",
  teal: "#008080",
  olive: "#808000",
  orange: "#FFA500",
  aqua: "#00FFFF",
  fuchsia: "#FF00FF",
  lime: "#00FF00",
};

/** CSS colour -> #RRGGBB, or null (none / transparent / auto / unknown). */
export function parseColor(v: string | null | undefined): string | null {
  if (!v) return null;
  const t = v.trim().toLowerCase();
  let m = /^#([0-9a-f]{6})$/.exec(t);
  if (m) return "#" + m[1].toUpperCase();
  m = /^#([0-9a-f]{3})$/.exec(t);
  if (m) return "#" + [...m[1]].map((c) => c + c).join("").toUpperCase();
  m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:[\s,/]+([\d.]+%?))?\s*\)$/.exec(t);
  if (m) {
    if (m[4] !== undefined && parseFloat(m[4]) === 0) return null;
    return "#" + [m[1], m[2], m[3]].map((x) => Math.min(255, +x).toString(16).padStart(2, "0")).join("").toUpperCase();
  }
  return NAMED[t] ?? null;
}

/** First colour token in a shorthand such as `background:#FFFF00 none`. */
function colorIn(v: string): string | null {
  for (const tok of v.match(/rgba?\([^)]*\)|#[0-9a-f]{3,6}\b|[a-z]+/gi) ?? []) {
    const c = parseColor(tok);
    if (c) return c;
  }
  return null;
}

interface BorderParts {
  style?: string;
  width?: number;
  pt?: boolean; // Office CSS widths: thin .5pt, medium 1pt, thick 1.5pt
  color?: string | null; // null = transparent
}

const BORDER_STYLES = /^(none|hidden|solid|dashed|dotted|double|hairline|groove|ridge|inset|outset)$/;

/** Tokens of a CSS value, keeping rgb(...) together. */
const tokens = (v: string) => v.trim().toLowerCase().match(/rgba?\([^)]*\)|\S+/g) ?? [];

/** 1-4 value shorthand (`border-width: 1px 2px`) -> [top, right, bottom, left]. */
function four(v: string): string[] {
  const t = tokens(v);
  if (t.length === 1) return [t[0], t[0], t[0], t[0]];
  if (t.length === 2) return [t[0], t[1], t[0], t[1]];
  if (t.length === 3) return [t[0], t[1], t[2], t[1]];
  return t.slice(0, 4);
}

function widthOf(tok: string): { width: number; pt: boolean } | null {
  const n = /^([\d.]+)(pt|px)?$/.exec(tok);
  if (n) return { width: parseFloat(n[1]), pt: n[2] === "pt" };
  if (tok === "thin") return { width: 1, pt: false };
  if (tok === "medium") return { width: 2, pt: false };
  if (tok === "thick") return { width: 3, pt: false };
  return null;
}

function colorOf(tok: string): string | null | undefined {
  if (tok === "transparent") return null;
  return parseColor(tok) ?? undefined;
}

/** `border` / `border-top` value -> parts (style solid when only width / colour are given). */
function borderParts(v: string): BorderParts {
  const t = tokens(v);
  if (!t.length || /^(none|0|hidden|initial|unset)$/.test(t.join(" "))) return { style: "none" };
  const p: BorderParts = { style: "solid", width: 1, pt: false, color: undefined };
  for (const tok of t) {
    const w = widthOf(tok);
    if (w) Object.assign(p, w);
    else if (BORDER_STYLES.test(tok)) p.style = tok;
    else {
      const c = colorOf(tok);
      if (c !== undefined) p.color = c;
    }
  }
  return p;
}

function finishBorder(p: BorderParts | undefined): BorderSide | null {
  if (!p || !p.style || p.style === "none" || p.style === "hidden" || p.color === null) return null;
  const width = p.width ?? 2; // CSS initial width is "medium", but sources always give one
  if (width <= 0) return null;
  let s: string;
  if (p.style === "double") s = "double";
  else if (p.style === "dotted") s = "dotted";
  else if (p.style === "dashed") s = "dashed";
  else if (p.style === "hairline") s = "hair";
  else if (p.pt) s = width <= 0.75 ? "thin" : width <= 1.25 ? "medium" : "thick";
  else s = width < 1.5 ? "thin" : width < 2.5 ? "medium" : "thick"; // 1px / 2px / 3px
  return p.color && p.color !== "#000000" ? { s, c: p.color } : { s };
}

/** `.5pt solid windowtext` / `1px dashed #000` -> border side; null = no border. */
export function parseBorder(v: string): BorderSide | null {
  return finishBorder(borderParts(v));
}

const GENERIC = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|-apple-system)$/i;

function fontFamily(v: string): string | undefined {
  for (const part of v.split(",")) {
    const f = part.trim().replace(/^["']|["']$/g, "");
    if (f && !GENERIC.test(f)) return f;
  }
  return undefined;
}

/** CSS size -> pt. `pxIsPt`: Cocoa HTML (Numbers, TextEdit) writes point sizes as "px". */
function fontSize(v: string, pxIsPt = false): number | undefined {
  const m = /^([\d.]+)\s*(pt|px)?$/i.exec(v.trim());
  if (!m) return undefined;
  const pt = m[2]?.toLowerCase() === "px" && !pxIsPt ? parseFloat(m[1]) * 0.75 : parseFloat(m[1]);
  return Math.round(pt * 2) / 2;
}

/** `font: italic bold 18.0px/1.2 'Apple SD Gothic Neo'` -> parts. */
function fontShorthand(v: string, pxIsPt: boolean): { b?: boolean; i?: boolean; size?: number; face?: string } {
  const m = /^(.*?)([\d.]+(?:px|pt))(?:\/\S+)?\s+(.+)$/i.exec(v.trim());
  if (!m) return {};
  const pre = m[1].toLowerCase();
  return {
    i: /italic|oblique/.test(pre) || undefined,
    b: /bold|[6-9]00/.test(pre) || undefined,
    size: fontSize(m[2], pxIsPt),
    face: fontFamily(m[3]),
  };
}

const NAMED_FORMATS: Record<string, string | undefined> = {
  general: undefined,
  "general number": undefined,
  standard: "#,##0.00",
  fixed: "0.00",
  percent: "0.00%",
};

/** Office CSS `mso-number-format` value -> Excel format code (undefined = General). */
export function msoNumberFormat(v: string): string | undefined {
  let t = v.trim();
  if (/^".*"$/s.test(t) || /^'.*'$/s.test(t)) t = t.slice(1, -1);
  // CSS escapes: \0022 (hex code point) and \x (literal x).
  t = t.replace(/\\([0-9a-fA-F]{4})\s?/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\(.)/g, "$1");
  const named = t.toLowerCase();
  if (named in NAMED_FORMATS) return NAMED_FORMATS[named];
  return t || undefined;
}

/** Date / time formats: the visible text is kept instead of a serial number. */
export function isDateFormat(nf: string | undefined): boolean {
  if (!nf) return false;
  const t = nf.replace(/"[^"]*"|\[[^\]]*\]|\\./g, "").toLowerCase();
  return /date|time/.test(t) || /[yd]/.test(t) || /h+:?m|m+:s|am\/pm/.test(t);
}

// ---------- cells ----------

/** Fonts Numbers uses when the user chose none: drop them so the app's default (맑은 고딕) applies. */
const APPLE_DEFAULT_FONTS = /^(\.?AppleSystemUIFont.*|Apple ?SD ?Gothic ?Neo.*|AppleSDGothicNeo.*|Helvetica( Neue)?|HelveticaNeue.*|\.SF.*)$/i;

/** Numbers draws its table gridlines as light neutral-grey 1pt strokes (#9A9A9A in the default style). */
function isGridGray(c: string | undefined): boolean {
  const m = /^#([0-9A-F]{2})([0-9A-F]{2})([0-9A-F]{2})$/.exec(c ?? "");
  if (!m || m[1] !== m[2] || m[2] !== m[3]) return false;
  const v = parseInt(m[1], 16);
  return v >= 0x90 && v <= 0xe0;
}

/** Visible text: <br> = new line, source line breaks / indentation collapse, &nbsp; kept. */
function cellText(el: Element): string {
  let out = "";
  const walk = (n: Node) => {
    if (n.nodeType === 3) out += (n.nodeValue ?? "").replace(/[ \t\r\n\f]+/g, " ");
    else if (n.nodeType === 1) {
      const tag = (n as Element).tagName.toLowerCase();
      if (tag === "br") out += "\n";
      else if (tag === "style" || tag === "script") return;
      else {
        const block = tag === "div" || tag === "p";
        if (block && out && !out.endsWith("\n")) out += "\n";
        n.childNodes.forEach(walk);
      }
    }
  };
  el.childNodes.forEach(walk);
  return out
    .split("\n")
    .map((l) => l.replace(/^ +| +$/g, ""))
    .join("\n")
    .replace(/^\n+|\n+$/g, "")
    .replace(/ /g, " ");
}

/** Raw number behind a formatted text ("1,234원" with #,##0"원" -> 1234, "15%" -> 0.15). */
function numberFromText(text: string, nf: string): string | null {
  const m = /^[^\d\-.]*(-?)\s*([\d,]*\.?\d+)\s*([^\d]*)$/.exec(text.trim());
  if (!m) return null;
  let n = Number(m[2].replace(/,/g, ""));
  if (!Number.isFinite(n)) return null;
  if (m[1] || /^\(.*\)$/.test(text.trim())) n = -n;
  if (nf.includes("%") && m[3].includes("%")) n /= 100;
  return String(n);
}

type Runs = { b?: boolean; i?: boolean; u?: boolean; st?: boolean; color?: string; face?: string; size?: number; ha?: Style["ha"] };

interface Cascade {
  decls: Decl[];
  tags: Runs;
}

interface StyleOpts {
  /** Border declarations before this index are ignored (Google's gridline `td` rule). */
  ignoreBorderFrom: number;
  /** Cocoa HTML: px means pt. */
  pxIsPt: boolean;
  /** A border in this colour is the source's gridline, not a real border (Numbers). */
  gridline?: (c: string | undefined) => boolean;
}

const SIDES = ["bt", "br", "bb", "bl"] as const;
const SIDE_OF: Record<string, (typeof SIDES)[number]> = { top: "bt", right: "br", bottom: "bb", left: "bl" };

function toStyle(c: Cascade, el: Element, o: StyleOpts): Style {
  const s: Style = {};
  const sides: Partial<Record<(typeof SIDES)[number], BorderParts>> = {};
  const setPart = (side: (typeof SIDES)[number], part: Partial<BorderParts>) => (sides[side] = { ...sides[side], ...part });
  c.decls.forEach(([k, v], idx) => {
    const lv = v.toLowerCase();
    switch (k) {
      case "font-weight":
        s.b = lv === "bold" || lv === "bolder" || parseInt(lv) >= 600;
        break;
      case "font-style":
        s.i = lv.includes("italic") || lv.includes("oblique");
        break;
      case "text-decoration":
      case "text-decoration-line":
        s.u = lv.includes("underline");
        s.st = lv.includes("line-through");
        break;
      case "text-underline-style":
        s.u = lv !== "none";
        break;
      case "font-size":
        s.fs = fontSize(lv, o.pxIsPt) ?? s.fs;
        break;
      case "font": {
        const f = fontShorthand(v, o.pxIsPt);
        if (f.size) s.fs = f.size;
        if (f.face) s.fnm = f.face;
        s.b = !!f.b;
        s.i = !!f.i;
        break;
      }
      case "font-family":
        s.fnm = fontFamily(v) ?? s.fnm;
        break;
      case "color":
        s.fc = parseColor(lv) ?? undefined;
        break;
      case "background":
      case "background-color":
        s.bg = colorIn(lv) ?? undefined;
        break;
      case "text-align":
        s.ha = lv.startsWith("center") ? "center" : lv === "right" || lv === "end" ? "right" : lv === "left" || lv === "start" || lv === "justify" || lv === "fill" ? "left" : undefined;
        break;
      case "vertical-align":
        s.va = lv === "top" ? "top" : lv === "middle" || lv === "center" ? "middle" : lv === "bottom" ? "bottom" : s.va;
        break;
      case "white-space":
        s.wrap = lv === "normal" || lv === "pre-wrap" || lv === "pre-line" || lv === "break-spaces";
        break;
      case "mso-number-format":
        s.nf = msoNumberFormat(v);
        break;
      default:
        if (k === "border" || k.startsWith("border-")) {
          if (idx < o.ignoreBorderFrom) break;
          // border, border-top, border-style / -width / -color (1-4 values), border-top-color ...
          const m = /^border(?:-(top|right|bottom|left))?(?:-(style|width|color))?$/.exec(k);
          if (!m) break;
          const targets = m[1] ? [SIDE_OF[m[1]]] : [...SIDES];
          if (!m[2]) {
            const p = borderParts(v);
            for (const t of targets) sides[t] = { ...p };
            break;
          }
          const vals = m[1] ? [lv, lv, lv, lv] : four(lv);
          targets.forEach((t) => {
            const val = vals[m[1] ? 0 : SIDES.indexOf(t)];
            if (m[2] === "style") setPart(t, { style: val });
            else if (m[2] === "width") {
              const w = widthOf(val);
              if (w) setPart(t, w);
            } else {
              const col = colorOf(val);
              if (col !== undefined) setPart(t, { color: col });
            }
          });
        }
    }
  });
  for (const k of SIDES) {
    const b = finishBorder(sides[k]);
    if (b && !o.gridline?.(b.c ?? "#000000")) s[k] = b;
  }

  // Legacy attributes / tags (LibreOffice, older Excel, sanitised markup).
  const align = el.getAttribute("align")?.toLowerCase();
  if (align && !s.ha) s.ha = align === "center" ? "center" : align === "right" ? "right" : align === "left" ? "left" : undefined;
  const valign = el.getAttribute("valign")?.toLowerCase();
  if (valign && !s.va) s.va = valign === "top" ? "top" : valign === "middle" || valign === "center" ? "middle" : "bottom";
  const bgAttr = parseColor(el.getAttribute("bgcolor"));
  if (bgAttr && !s.bg) s.bg = bgAttr;
  const t = c.tags;
  if (t.b) s.b = true;
  if (t.i) s.i = true;
  if (t.u) s.u = true;
  if (t.st) s.st = true;
  if (t.color) s.fc = t.color;
  if (t.face) s.fnm = t.face;
  if (t.size) s.fs = t.size;
  if (t.ha && !s.ha) s.ha = t.ha;

  // Drop what equals the app's defaults.
  if (!s.b) delete s.b;
  if (!s.i) delete s.i;
  if (!s.u) delete s.u;
  if (!s.st) delete s.st;
  if (!s.wrap) delete s.wrap;
  if (s.fnm && (s.fnm === DEFAULT_FONT || /^malgun gothic$/i.test(s.fnm))) delete s.fnm;
  if (s.fs === DEFAULT_PT || !s.fs) delete s.fs;
  if (!s.fc || s.fc === "#000000") delete s.fc;
  if (!s.bg) delete s.bg;
  if (!s.ha) delete s.ha;
  if (!s.va || s.va === "bottom") delete s.va;
  if (!s.nf) delete s.nf;
  return s;
}

/**
 * Character formatting from the markup inside the cell (<b>, <font>, <span style>, <p align>).
 * Rich text is split in runs (Numbers writes Korean and spaces in separate <font>s): a flag
 * counts when every run has it; colour / font / size come from the run with the most text.
 */
function runStyle(td: Element, pxIsPt: boolean): Runs {
  const out: Runs = {};
  const runs: { n: number; r: Runs }[] = [];
  const walk = (n: Node) => {
    if (n.nodeType === 3) {
      const len = (n.nodeValue ?? "").replace(/\s|\u00a0/g, "").length;
      if (len) runs.push({ n: len, r: inherited(n.parentElement) });
    } else if (n.nodeType === 1) n.childNodes.forEach(walk);
  };
  const inherited = (from: Element | null): Runs => {
    const r: Runs = {};
    const set = <K extends keyof Runs>(k: K, v: Runs[K]) => {
      if (r[k] === undefined && v !== undefined) r[k] = v;
    };
    for (let e = from; e && e !== td; e = e.parentElement) {
      const tag = e.tagName.toLowerCase();
      if (tag === "b" || tag === "strong") set("b", true);
      if (tag === "i" || tag === "em") set("i", true);
      if (tag === "u") set("u", true);
      if (tag === "s" || tag === "strike" || tag === "del") set("st", true);
      for (const [k, v] of [...parseDecls(e.getAttribute("style") ?? "")].reverse()) {
        const lv = v.toLowerCase();
        if (k === "font-weight") set("b", lv === "bold" || lv === "bolder" || parseInt(lv) >= 600);
        else if (k === "font-style") set("i", /italic|oblique/.test(lv));
        else if (k === "text-decoration" || k === "text-decoration-line") {
          set("u", lv.includes("underline"));
          set("st", lv.includes("line-through"));
        } else if (k === "color") set("color", parseColor(lv) ?? undefined);
        else if (k === "font-family") set("face", fontFamily(v));
        else if (k === "font-size") set("size", fontSize(lv, pxIsPt));
        else if (k === "font") {
          const f = fontShorthand(v, pxIsPt);
          set("size", f.size);
          set("face", f.face);
          if (f.b) set("b", true);
          if (f.i) set("i", true);
        }
      }
      if (tag === "font") {
        set("color", parseColor(e.getAttribute("color")) ?? undefined);
        const face = e.getAttribute("face");
        if (face) set("face", fontFamily(face));
        const size = Number(e.getAttribute("size"));
        if (size >= 1 && size <= 7) set("size", [7.5, 10, 12, 13.5, 18, 24, 36][size - 1]);
      }
    }
    return r;
  };
  td.childNodes.forEach(walk);
  if (runs.length) {
    for (const k of ["b", "i", "u", "st"] as const) if (runs.every((x) => x.r[k])) out[k] = true;
    for (const k of ["color", "face", "size"] as const) {
      const votes = new Map<string | number, number>();
      for (const x of runs) if (x.r[k] !== undefined) votes.set(x.r[k]!, (votes.get(x.r[k]!) ?? 0) + x.n);
      const best = [...votes].sort((a, b) => b[1] - a[1])[0];
      if (best) (out as Record<string, unknown>)[k] = best[0];
    }
  }
  // Paragraph alignment (<p align="center"> / text-align on an inner block).
  const p = td.querySelector("p[align], div[align], p[style*='text-align'], div[style*='text-align']");
  if (p) {
    const a = (p.getAttribute("align") ?? parseDecls(p.getAttribute("style") ?? "").find(([k]) => k === "text-align")?.[1] ?? "").toLowerCase();
    out.ha = a === "center" ? "center" : a === "right" ? "right" : a === "left" ? "left" : undefined;
  }
  return out;
}

function sizePx(attr: string | null, style: Decl[], prop: "width" | "height"): number | undefined {
  const a = Number(attr);
  if (attr && Number.isFinite(a) && a > 0) return Math.round(a);
  const d = [...style].reverse().find(([k]) => k === prop)?.[1];
  const m = d && /^([\d.]+)\s*(pt|px)?$/i.exec(d);
  if (!m) return undefined;
  const px = m[2]?.toLowerCase() === "pt" ? (parseFloat(m[1]) * 4) / 3 : parseFloat(m[1]);
  return px > 0 ? Math.round(px) : undefined;
}

export function detectSource(html: string): HtmlSource {
  if (/data-rustsheet/i.test(html)) return "rustsheet";
  if (/google-sheets-html-origin|data-sheets-value/i.test(html)) return "sheets";
  if (/urn:schemas-microsoft-com:office:excel|ProgId\s+content=["']?Excel|mso-number-format|class=["']?xl\d+/i.test(html)) return "excel";
  if (/LibreOffice|OpenOffice|sdval=|sdnum=/i.test(html)) return "libreoffice";
  // Apple Numbers / Cocoa HTML Writer: bare <table>, cells with border-style/-width/-color and <p><font>.
  if (/Cocoa HTML Writer|font-variant-ligatures|-webkit-hyphens/i.test(html) || /border-width:\s*[\d.]+px [\d.]+px [\d.]+px [\d.]+px/i.test(html)) return "numbers";
  return "html";
}

/** Cells, merges and sizes from a clipboard HTML table; null when there is no table. */
export function parseHtmlTable(html: string): PastedTable | null {
  const source = detectSource(html);
  const doc = new DOMParser().parseFromString(html, "text/html");
  const table = doc.querySelector("table");
  if (!table) return null;
  const rules = new Map<string, Decl[]>();
  doc.querySelectorAll("style").forEach((st) => {
    for (const [k, v] of parseSheet(st.textContent ?? "")) rules.set(k, [...(rules.get(k) ?? []), ...v]);
  });
  // Inherited text properties from <table style> (Google: font-family / font-size).
  const inherited = [...(rules.get("table") ?? []), ...parseDecls(table.getAttribute("style") ?? "")].filter(([k]) =>
    /^(font-family|font-size|color|font-weight|font-style)$/.test(k),
  );

  // Column widths from <col width span> (Excel, Google <colgroup>).
  const colWidths: (number | undefined)[] = [];
  // <col> elements, or a <colgroup width span> without <col> children (LibreOffice).
  const colEls = [...table.querySelectorAll("col, colgroup")].filter((e) => e.tagName.toLowerCase() === "col" || !e.querySelector("col"));
  colEls.forEach((col) => {
    const style = parseDecls(col.getAttribute("style") ?? "");
    const hidden = style.some(([k, v]) => k === "display" && v === "none");
    const w = hidden ? undefined : sizePx(col.getAttribute("width"), style, "width");
    const span = Math.max(1, Number(col.getAttribute("span") ?? 1) || 1);
    for (let i = 0; i < span; i++) colWidths.push(w);
  });

  const numbers = source === "numbers";
  const numbersW: (number | undefined)[] = [];
  const numbersH: (number | undefined)[] = [];
  const rows = [...table.querySelectorAll("tr")].filter((tr) => tr.closest("table") === table);
  const cells: (Cell | undefined)[][] = [];
  const merges: Range[] = [];
  const rowHeights: (number | undefined)[] = [];
  const taken = new Set<number>();
  const key = (r: number, c: number) => r * 16384 + c;
  let w = 0;
  let r = 0;
  for (const tr of rows) {
    const trStyle = parseDecls(tr.getAttribute("style") ?? "");
    if (trStyle.some(([k, v]) => k === "display" && v === "none")) continue; // hidden (filtered) rows
    rowHeights[r] = sizePx(tr.getAttribute("height"), trStyle, "height");
    cells[r] ??= [];
    let c = 0;
    for (const td of [...tr.children].filter((e) => /^t[dh]$/i.test(e.tagName))) {
      while (taken.has(key(r, c))) c++;
      const cs = Math.max(1, Number(td.getAttribute("colspan") ?? 1) || 1);
      const rs = Math.max(1, Number(td.getAttribute("rowspan") ?? 1) || 1);
      for (let i = 0; i < rs; i++) for (let j = 0; j < cs; j++) taken.add(key(r + i, c + j));
      if (cs > 1 || rs > 1) merges.push({ r1: r, c1: c, r2: r + rs - 1, c2: c + cs - 1 });

      // Cascade: inherited table text -> td rule -> tr rule -> classes -> inline style.
      const decls: Decl[] = [...inherited];
      const tdRule = [...(rules.get("tr") ?? []), ...(rules.get("td") ?? [])];
      decls.push(...tdRule);
      // Google's `td {border:1px solid #ccc}` is its gridlines, not cell borders.
      const ignoreBorderFrom = source === "sheets" ? decls.length : 0;
      for (const cls of (td.getAttribute("class") ?? "").split(/\s+/).filter(Boolean)) decls.push(...(rules.get("." + cls.toLowerCase()) ?? []));
      decls.push(...parseDecls(td.getAttribute("style") ?? ""));
      const style = toStyle({ decls, tags: runStyle(td, numbers) }, td, { ignoreBorderFrom, pxIsPt: numbers, gridline: numbers ? isGridGray : undefined });
      if (numbers) {
        // Numbers' own defaults: system fonts and white cell fill.
        if (style.fnm && APPLE_DEFAULT_FONTS.test(style.fnm)) delete style.fnm;
        if (style.bg === "#FFFFFF") delete style.bg;
        if (cs === 1 || rs === 1) {
          const d = parseDecls(td.getAttribute("style") ?? "");
          const num = (k: string) => parseFloat(d.find(([x]) => x === k)?.[1] ?? "") || 0;
          const pad = four(d.find(([x]) => x === "padding")?.[1] ?? "0").map((x) => parseFloat(x) || 0);
          // Cocoa sizes are points; the cell box is content + padding + 1pt stroke.
          if (cs === 1 && num("width") && numbersW[c] === undefined) numbersW[c] = Math.round((num("width") + pad[1] + pad[3] + 1) * (4 / 3));
          if (rs === 1 && num("height")) numbersH[r] = Math.max(numbersH[r] ?? 0, Math.round((num("height") + pad[0] + pad[2] + 1) * (4 / 3)));
        }
      }

      // Value: raw number when the source gives one, else the visible text.
      let v = cellText(td);
      let nf = style.nf;
      const sheetsNf = td.getAttribute("data-sheets-numberformat");
      if (sheetsNf) {
        try {
          const j = JSON.parse(sheetsNf);
          if (typeof j["2"] === "string") nf = style.nf = j["2"];
        } catch {
          /* ignore */
        }
      }
      const sdnum = td.getAttribute("sdnum");
      if (sdnum && !nf) {
        const parts = sdnum.split(";");
        if (parts.length >= 3 && parts.slice(2).join(";") && parts.slice(2).join(";") !== "General") nf = style.nf = parts.slice(2).join(";");
      }
      if (nf && isDateFormat(nf)) {
        delete style.nf; // keep the date as shown
      } else if (nf !== "@" && v) {
        let raw: string | null = null;
        const xnum = td.getAttribute("x:num");
        if (xnum) raw = xnum;
        const sdval = td.getAttribute("sdval");
        if (!raw && sdval) raw = sdval;
        const sv = td.getAttribute("data-sheets-value");
        if (!raw && sv) {
          try {
            const j = JSON.parse(sv);
            if (j["1"] === 3 && typeof j["3"] === "number") raw = String(j["3"]);
          } catch {
            /* ignore */
          }
        }
        if (!raw && nf) raw = numberFromText(v, nf);
        if (raw !== null && /^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(raw.trim())) v = raw.trim();
      }
      if (v.includes("\n")) style.wrap = true;
      const hasStyle = Object.keys(style).length > 0;
      if (v || hasStyle) cells[r][c] = { v, s: hasStyle ? style : undefined };
      c += cs;
      w = Math.max(w, c);
    }
    r++;
  }
  let h = r;
  for (const m of merges) h = Math.max(h, m.r2 + 1);
  for (let i = 0; i < h; i++) cells[i] ??= [];
  if (numbers) {
    if (!colWidths.length) for (let i = 0; i < w; i++) colWidths[i] = numbersW[i];
    for (let i = 0; i < h; i++) rowHeights[i] ??= numbersH[i];
  }
  colWidths.length = Math.min(colWidths.length, w);
  if (!h || !w) return null;
  return { source, h, w, cells, merges, colWidths, rowHeights: rowHeights.slice(0, h) };
}
