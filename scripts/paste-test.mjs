// Regression test: pasting clipboard HTML from Excel / Google Sheets / LibreOffice keeps
// styles, borders, merges, number formats and sizes. Fixtures: scripts/clipboard/*.html.
//   npx vite build && node scripts/paste-test.mjs [screenshot-dir]
import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { join, extname } from "node:path";
import puppeteer from "puppeteer-core";

const OUT = process.argv[2];
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
const server = createServer((req, res) => {
  let p = join("dist", decodeURIComponent(req.url.split("?")[0]));
  if (!existsSync(p) || p.endsWith("/")) p = "dist/index.html";
  res.writeHead(200, { "content-type": types[extname(p)] ?? "application/octet-stream" });
  res.end(readFileSync(p));
});
await new Promise((r) => server.listen(4193, r));
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true,
});
const page = await browser.newPage();
await page.setViewport({ width: 1360, height: 860 });
page.on("pageerror", (e) => console.log("pageerror", e.message));
await page.evaluateOnNewDocument(() => {
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    transformCallback: () => 0,
    invoke: async () => null,
  };
});
await page.goto("http://localhost:4193/?test", { waitUntil: "networkidle0" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail && !ok ? "  " + detail : ""}`);
  if (!ok) failed++;
};
const sorted = (x) => (x && typeof x === "object" ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sorted(x[k])])) : x);
const eq = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

/** Select (r, c), dispatch a paste event with these flavours, return the sheet state. */
const paste = (r, c, text, html) =>
  page.evaluate(
    (r, c, text, html) => {
      const { doc, grid } = window.__rs;
      grid.select(r, c);
      const dt = new DataTransfer();
      if (text) dt.setData("text/plain", text);
      if (html) dt.setData("text/html", html);
      grid.editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    },
    r,
    c,
    text,
    html,
  );
const cell = (r, c) =>
  page.evaluate((r, c) => {
    const s = window.__rs.doc.sheets[window.__rs.doc.active];
    return s.get(r, c) ?? null;
  }, r, c);
const sheet = () =>
  page.evaluate(() => {
    const s = window.__rs.doc.sheets[window.__rs.doc.active];
    return { merges: s.merges, colW: Object.fromEntries(s.colW), rowH: Object.fromEntries(s.rowH) };
  });
const fixture = (n) => readFileSync(`scripts/clipboard/${n}.html`, "utf8");

// ---- Excel ----
const excelTsv = "서버 자원 신청서\t\t\t\r\n서버명\tCPU\t사번\t비고\r\nmes-was01\t1,234\t00123\t\"첫 줄\n둘째  줄\"\r\n2025-01-10\t15.3%\t12,500원\t\r\n";
await paste(1, 1, excelTsv, fixture("excel")); // B2
let st = await sheet();
check("excel: title merge B2:E2", st.merges.some((m) => eq(m, { r1: 1, c1: 1, r2: 1, c2: 4 })), JSON.stringify(st.merges));
check("excel: rowspan merge E4:E5", st.merges.some((m) => eq(m, { r1: 3, c1: 4, r2: 4, c2: 4 })), JSON.stringify(st.merges));
let c = await cell(1, 1);
check("excel: title 18pt bold centered, middle", c.v === "서버 자원 신청서" && c.s.fs === 18 && c.s.b && c.s.ha === "center" && c.s.va === "middle", JSON.stringify(c));
c = await cell(2, 1);
check("excel: header fill + bold + thin borders", c.s.bg === "#D9E1F2" && c.s.b && c.s.bt?.s === "thin" && c.s.bl?.s === "thin", JSON.stringify(c));
c = await cell(2, 2);
check("excel: border-left:none inline override", !c.s.bl && c.s.br?.s === "thin", JSON.stringify(c));
c = await cell(3, 2);
check("excel: x:num raw number + #,##0", c.v === "1234" && c.s.nf === "#,##0" && c.s.ha === "right", JSON.stringify(c));
c = await cell(3, 3);
check("excel: text format keeps 00123", c.v === "00123" && c.s.nf === "@", JSON.stringify(c));
c = await cell(3, 4);
check(
  "excel: wrap, <br> newline, nbsp, red italic underline Arial, top",
  c.v === "첫 줄\n둘째  줄" && c.s.wrap && c.s.fc === "#C00000" && c.s.i && c.s.u && c.s.fnm === "Arial" && c.s.va === "top",
  JSON.stringify(c),
);
check("excel: double bottom, dashed blue left, no right", c.s.bb?.s === "double" && c.s.bl?.s === "dashed" && c.s.bl?.c === "#0070C0" && !c.s.br, JSON.stringify(c.s));
c = await cell(4, 1);
check("excel: date kept as shown, no serial", c.v === "2025-01-10" && !c.s.nf, JSON.stringify(c));
c = await cell(4, 2);
check("excel: percent raw 0.153 with 0.0%, 1.5pt = thick border", c.v === "0.153" && c.s.nf === "0.0%" && c.s.br?.s === "thick" && !c.s.bt, JSON.stringify(c));
c = await cell(4, 3);
check("excel: number derived from text 12,500원", c.v === "12500" && c.s.nf === '#,##0"원"', JSON.stringify(c));
check("excel: column widths 120/72/72/152", eq([st.colW[1], st.colW[2], st.colW[3], st.colW[4]], [120, 72, 72, 152]), JSON.stringify(st.colW));
check("excel: row heights 40 / 44 (22 = default skipped)", st.rowH[1] === 40 && st.rowH[3] === 44 && st.rowH[2] === undefined, JSON.stringify(st.rowH));
const shown = await page.evaluate(() => [...document.querySelectorAll(".toast")].map((t) => t.textContent).join("|"));
check("excel: toast offers values-only", shown.includes("값만 붙여넣기"), shown);
if (OUT) await page.screenshot({ path: OUT + "/paste-excel.png", clip: { x: 0, y: 60, width: 900, height: 260 } });

// Values only (toast action): undo the styled paste, keep this sheet's formatting.
await page.evaluate(() => [...document.querySelectorAll(".toast button")].pop()?.click());
await sleep(50);
st = await sheet();
c = await cell(3, 2);
check("values only: no merges, no styles, raw values", st.merges.length === 0 && c.v === "1234" && !c.s && !st.colW[1], JSON.stringify({ c, st }));

// Existing column widths are not overwritten.
await page.evaluate(() => {
  const { doc, grid } = window.__rs;
  const s = doc.sheets[doc.active];
  s.edit(() => s.colW.set(21, 200));
  grid.changed();
});
await paste(30, 21, excelTsv, fixture("excel")); // V31
st = await sheet();
check("excel: a sized column keeps its width", st.colW[21] === 200 && st.colW[22] === 72 && st.colW[24] === 152, JSON.stringify(st.colW));

// ---- Google Sheets ----
await paste(40, 1, "제목\t\t\na\t98,765.50\t파랑", fixture("sheets"));
st = await sheet();
c = await cell(40, 1);
check("sheets: merge + fill + 14pt bold, default font dropped", st.merges.some((m) => eq(m, { r1: 40, c1: 1, r2: 40, c2: 2 })) && c.s.bg === "#FFF2CC" && c.s.fs === 14 && c.s.b && !c.s.fnm, JSON.stringify(c));
c = await cell(40, 3);
check("sheets: td gridline rule is not a border", !c?.s?.bt, JSON.stringify(c));
c = await cell(41, 1);
check("sheets: 2px red bottom = medium, Arial 10 inherited", c.s.bb?.s === "medium" && c.s.bb?.c === "#FF0000" && !c.s.bt && c.s.fnm === "Arial" && c.s.fs === 10, JSON.stringify(c));
c = await cell(41, 2);
check("sheets: data-sheets-value number + format", c.v === "98765.5" && c.s.nf === "#,##0.00", JSON.stringify(c));
c = await cell(41, 3);
check("sheets: blue italic", c.s.fc === "#0000FF" && c.s.i, JSON.stringify(c));
check("sheets: col widths from colgroup", st.colW[1] === 140 && st.colW[2] === 100, JSON.stringify(st.colW));

// ---- LibreOffice ----
await paste(50, 1, "항목\t1,500", fixture("libreoffice"));
c = await cell(50, 1);
check("libreoffice: bgcolor, <b>, <font color face>, align attrs", c.s.bg === "#FFFF00" && c.s.b && c.s.fc === "#FF0000" && !c.s.fnm && c.s.ha === "center" && c.s.va === "middle" && c.s.bt?.s === "thin", JSON.stringify(c));
c = await cell(50, 2);
check("libreoffice: sdval + sdnum", c.v === "1500" && c.s.nf === "#,##0", JSON.stringify(c));

// ---- Apple Numbers (real clipboard: the server-decommission form opened in Numbers) ----
await page.evaluate(() => {
  const { doc, grid } = window.__rs;
  doc.sheets[doc.active].edit(() => {});
  grid.changed();
});
await page.evaluate(() => window.__rs.grid.clip = null);
const numbersHtml = fixture("numbers");
await paste(100, 0, "", numbersHtml); // A101
st = await sheet();
c = await cell(100, 0);
check("numbers: title merge A101:F102", st.merges.some((m) => eq(m, { r1: 100, c1: 0, r2: 101, c2: 5 })), JSON.stringify(st.merges.slice(-3)));
check("numbers: title 18pt bold centered, Apple fonts dropped, white fill dropped", c.v === "서버 반납·폐기 신청서" && c.s.fs === 18 && c.s.b && c.s.ha === "center" && !c.s.fnm && !c.s.bg, JSON.stringify(c));
check("numbers: grey gridline sides dropped, black right kept", c.s.br?.s === "thin" && !c.s.bt && !c.s.bl && !c.s.bb, JSON.stringify(c.s));
c = await cell(100, 6);
check("numbers: 결재 fill #EFEFEF, black borders, two lines", c.v === "결\n재" && c.s.bg === "#EFEFEF" && c.s.bt?.s === "thin" && c.s.bl?.s === "thin" && c.s.b, JSON.stringify(c));
const blue = await page.evaluate(() => {
  const s = window.__rs.doc.sheets[window.__rs.doc.active];
  return [...s.cells.values()].filter((x) => x.s?.bg === "#D5E6F5").length;
});
check("numbers: header fills #D5E6F5 (9 cells)", blue === 9, String(blue));
check("numbers: column widths from cell boxes", st.colW[6] === 131 && st.colW[7] === 100, JSON.stringify(st.colW));

// ---- Web table (not a spreadsheet): values only, as before ----
await paste(60, 1, "x\ty", '<table><tr><td style="background:#ff0000">x</td><td>y</td></tr></table>');
c = await cell(60, 1);
check("web table: values only", c.v === "x" && !c.s, JSON.stringify(c));

// ---- Our own copy HTML round-trips (another RustSheet window) ----
const ours = await page.evaluate(() => {
  const { doc, grid } = window.__rs;
  grid.select(1, 1, 4, 4);
  const dt = new DataTransfer();
  grid.editor.dispatchEvent(new ClipboardEvent("copy", { clipboardData: dt, bubbles: true, cancelable: true }));
  return { text: dt.getData("text/plain"), html: dt.getData("text/html") };
});
// Undo the values-only state? B2:E5 now has plain values; restyle via a fresh Excel paste first.
await paste(1, 1, excelTsv, fixture("excel"));
const ours2 = await page.evaluate(() => {
  const { grid } = window.__rs;
  grid.select(1, 1, 4, 4);
  const dt = new DataTransfer();
  grid.editor.dispatchEvent(new ClipboardEvent("copy", { clipboardData: dt, bubbles: true, cancelable: true }));
  return { text: dt.getData("text/plain"), html: dt.getData("text/html") };
});
check("copy html carries Office CSS", ours2.html.includes("mso-number-format") && ours2.html.includes("data-rustsheet") && ours2.html.includes("<col width="), ours2.html.slice(0, 300));
await page.evaluate(() => (window.__rs.grid.clip = null)); // as if it came from another window
await paste(70, 1, ours2.text, ours2.html);
st = await sheet();
c = await cell(72, 4);
const a = await cell(3, 4);
check("rustsheet → rustsheet keeps style + merge", eq(c.s, a.s) && c.v === a.v && st.merges.some((m) => eq(m, { r1: 72, c1: 4, r2: 73, c2: 4 })), JSON.stringify({ c, a }));
void ours;

console.log(failed ? `${failed} failed` : "all passed");
await browser.close();
server.close();
process.exit(failed ? 1 : 0);
