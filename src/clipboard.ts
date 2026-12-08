// Clipboard in Excel's formats: TSV (text/plain) and an HTML table (keeps basic styles when
// pasting into Excel / Word / mail). Pasting reads TSV, or an HTML table when that is all there is.

import type { Style } from "./model";

export function toTSV(rows: string[][]): string {
  return rows
    .map((row) => row.map((v) => (/[\t\n"\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join("\t"))
    .join("\r\n");
}

/** Excel TSV: quoted fields may hold tabs / newlines; `""` inside quotes = `"`. */
export function parseTSV(text: string): string[][] {
  const t = text.replace(/\r\n?/g, "\n");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let i = 0;
  let quoted = false;
  let fieldStart = true;
  while (i < t.length) {
    const ch = t[i];
    if (quoted) {
      if (ch === '"') {
        if (t[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }
    if (ch === '"' && fieldStart) {
      quoted = true;
      fieldStart = false;
      i++;
      continue;
    }
    if (ch === "\t") {
      row.push(field);
      field = "";
      fieldStart = true;
      i++;
      continue;
    }
    if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      fieldStart = true;
      i++;
      continue;
    }
    field += ch;
    fieldStart = false;
    i++;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** Cell text for HTML: line breaks as <br>, repeated / leading spaces kept as &nbsp;. */
const cellHtml = (v: string) =>
  esc(v)
    .replace(/ {2,}/g, (m) => " " + "&nbsp;".repeat(m.length - 1))
    .replace(/^ |\n /gm, (m) => m.replace(" ", "&nbsp;"))
    .replace(/\n/g, "<br>");

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function css(s: Style | undefined): string {
  if (!s) return "";
  const out: string[] = [];
  if (s.b) out.push("font-weight:bold");
  if (s.i) out.push("font-style:italic");
  if (s.u || s.st) out.push(`text-decoration:${[s.u && "underline", s.st && "line-through"].filter(Boolean).join(" ")}`);
  if (s.fnm) out.push(`font-family:'${s.fnm.replace(/'/g, "")}'`);
  if (s.fs) out.push(`font-size:${s.fs}pt`);
  if (s.fc) out.push(`color:${s.fc}`);
  if (s.bg) out.push(`background:${s.bg}`);
  if (s.ha) out.push(`text-align:${s.ha}`);
  if (s.va) out.push(`vertical-align:${s.va}`);
  if (s.wrap) out.push("white-space:normal");
  if (s.nf) out.push(`mso-number-format:"${s.nf.replace(/\\/g, "\\\\").replace(/"/g, "\\0022")}"`);
  const side = (b: Style["bt"]) => (b ? `${b.s === "thin" || b.s === "hair" ? 1 : b.s === "thick" ? 3 : 2}px ${b.s === "dashed" || b.s === "dotted" || b.s === "double" ? b.s : "solid"} ${b.c ?? "#000"}` : "");
  if (s.bt) out.push(`border-top:${side(s.bt)}`);
  if (s.br) out.push(`border-right:${side(s.br)}`);
  if (s.bb) out.push(`border-bottom:${side(s.bb)}`);
  if (s.bl) out.push(`border-left:${side(s.bl)}`);
  return out.join(";");
}

export interface HtmlCell {
  v: string;
  s?: Style;
  colspan?: number;
  rowspan?: number;
  skip?: boolean;
}

/**
 * HTML table for other apps. Excel reads the Office CSS (`mso-number-format`, `white-space`),
 * <col width> and <tr height>; `data-rustsheet` lets another RustSheet window keep everything.
 */
export function toHTML(rows: HtmlCell[][], colWidths: number[] = [], rowHeights: number[] = []): string {
  const cols = colWidths.map((w) => `<col width="${w}" style="width:${w}px">`).join("");
  const body = rows
    .map(
      (row, r) =>
        (rowHeights[r] ? `<tr height="${rowHeights[r]}" style="height:${rowHeights[r]}px">` : "<tr>") +
        row
          .filter((c) => !c.skip)
          .map((c) => {
            const span = `${c.colspan && c.colspan > 1 ? ` colspan="${c.colspan}"` : ""}${c.rowspan && c.rowspan > 1 ? ` rowspan="${c.rowspan}"` : ""}`;
            const style = css(c.s);
            return `<td${span}${style ? ` style="${style.replace(/"/g, "&quot;")}"` : ""}>${cellHtml(c.v)}</td>`;
          })
          .join("") +
        "</tr>",
    )
    .join("");
  return (
    `<meta charset="utf-8"><style>br{mso-data-placement:same-cell}td{white-space:nowrap;vertical-align:bottom}</style>` +
    `<table data-rustsheet="1" style="border-collapse:collapse;table-layout:fixed;font-family:'맑은 고딕',sans-serif;font-size:11pt">${cols}${body}</table>`
  );
}

/** Plain rows from an HTML table (fallback when the clipboard has no text). */
export function parseHTMLTable(html: string): string[][] | null {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const table = doc.querySelector("table");
  if (!table) return null;
  const rows: string[][] = [];
  table.querySelectorAll("tr").forEach((tr) => {
    const row: string[] = [];
    tr.querySelectorAll("td,th").forEach((td) => {
      row.push((td as HTMLElement).innerText ?? td.textContent ?? "");
      const span = Number(td.getAttribute("colspan") ?? 1);
      for (let i = 1; i < span; i++) row.push("");
    });
    rows.push(row);
  });
  return rows;
}
