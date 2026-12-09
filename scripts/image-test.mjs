// Regression test: pasting a screenshot (image on the clipboard) adds a picture at the active
// cell; click / drag / corner-resize / Delete / undo / copy-paste work. Headless Chrome.
//   npx vite build && node scripts/image-test.mjs [screenshot-dir]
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
await new Promise((r) => server.listen(4195, r));
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true,
});
const page = await browser.newPage();
await page.setViewport({ width: 1200, height: 800, deviceScaleFactor: 1 });
page.on("pageerror", (e) => console.log("pageerror", e.message));
await page.evaluateOnNewDocument(() => {
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    transformCallback: () => 0,
    invoke: async () => null,
  };
});
await page.goto("http://localhost:4195/?test", { waitUntil: "networkidle0" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail && !ok ? "  " + detail : ""}`);
  if (!ok) failed++;
};
const images = () => page.evaluate(() => window.__rs.doc.sheets[window.__rs.doc.active].images.map(({ data, ...r }) => ({ ...r, bytes: data.length })));
const sel = () => page.evaluate(() => window.__rs.grid.selImage);
/** Screen point of a picture's corner / centre. */
const pt = (which) =>
  page.evaluate((which) => {
    const g = window.__rs.grid;
    const s = window.__rs.doc.sheets[window.__rs.doc.active];
    const i = s.images[s.images.length - 1];
    const box = document.querySelector(".grid-canvas").getBoundingClientRect();
    const r = g.cellRect(i.r, i.c);
    const x = box.left + r.x + i.dx;
    const y = box.top + r.y + i.dy;
    return which === "se" ? { x: x + i.w, y: y + i.h } : { x: x + i.w / 2, y: y + i.h / 2 };
  }, which);

// A 300×150 PNG made in the page (a "screenshot").
const pastePng = () =>
  page.evaluate(async () => {
    const cv = document.createElement("canvas");
    cv.width = 300;
    cv.height = 150;
    const ctx = cv.getContext("2d");
    ctx.fillStyle = "#3EC9A7";
    ctx.fillRect(0, 0, 300, 150);
    ctx.fillStyle = "#fff";
    ctx.font = "bold 40px sans-serif";
    ctx.fillText("캡처", 100, 90);
    const blob = await new Promise((r) => cv.toBlob(r, "image/png"));
    const dt = new DataTransfer();
    dt.items.add(new File([blob], "image.png", { type: "image/png" }));
    window.__rs.grid.editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });

await page.evaluate(() => window.__rs.grid.select(2, 1)); // B3
await pastePng();
await sleep(300);
let im = await images();
check("paste screenshot adds a picture at B3", im.length === 1 && im[0].r === 2 && im[0].c === 1 && im[0].w === 300 && im[0].h === 150 && im[0].bytes > 100, JSON.stringify(im));
check("new picture is selected", (await sel()) === im[0].id);

// Drag it by its middle.
let a = await pt("mid");
await page.mouse.move(a.x, a.y);
await page.mouse.down();
await page.mouse.move(a.x + 60, a.y + 30, { steps: 5 });
await page.mouse.move(a.x + 100, a.y + 50, { steps: 5 });
await page.mouse.up();
im = await images();
const moved = await page.evaluate(() => {
  const s = window.__rs.doc.sheets[0];
  const i = s.images[0];
  return { x: s.colX(i.c) + i.dx, y: s.rowY(i.r) + i.dy };
});
const base = await page.evaluate(() => ({ x: window.__rs.doc.sheets[0].colX(1), y: window.__rs.doc.sheets[0].rowY(2) }));
check("drag moves by (100, 50)", moved.x === base.x + 100 && moved.y === base.y + 50, JSON.stringify({ moved, base, im }));

// Resize from the bottom-right corner: aspect ratio kept.
a = await pt("se");
await page.mouse.move(a.x, a.y);
await page.mouse.down();
await page.mouse.move(a.x + 100, a.y + 10, { steps: 6 });
await page.mouse.up();
im = await images();
check("corner resize keeps 2:1", im[0].w === 400 && im[0].h === 200, JSON.stringify(im[0]));
if (OUT) await page.screenshot({ path: OUT + "/image.png" });

// Copy / paste duplicates it at the active cell.
await page.evaluate(() => {
  const dt = new DataTransfer();
  window.__rs.grid.editor.dispatchEvent(new ClipboardEvent("copy", { clipboardData: dt, bubbles: true, cancelable: true }));
  window.__clip = { html: dt.getData("text/html"), text: dt.getData("text/plain") };
});
await page.keyboard.press("Escape");
await page.evaluate(() => {
  window.__rs.grid.select(20, 6);
  const dt = new DataTransfer();
  dt.setData("text/html", window.__clip.html);
  dt.setData("text/plain", window.__clip.text);
  window.__rs.grid.editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
});
im = await images();
check("copy + paste duplicates at G21", im.length === 2 && im[1].r === 20 && im[1].c === 6 && im[1].w === 400 && im[1].id !== im[0].id, JSON.stringify(im));

// Delete, then undo.
await page.keyboard.press("Delete");
im = await images();
check("Delete removes the selected picture", im.length === 1, JSON.stringify(im));
await page.evaluate(() => {
  window.__rs.doc.sheets[0].undo();
  window.__rs.grid.changed();
});
im = await images();
check("undo brings it back", im.length === 2);

// A table on the clipboard wins over an image (Excel copies both).
await page.evaluate(async () => {
  window.__rs.grid.select(30, 1);
  const cv = document.createElement("canvas");
  cv.width = 10;
  cv.height = 10;
  const blob = await new Promise((r) => cv.toBlob(r, "image/png"));
  const dt = new DataTransfer();
  dt.items.add(new File([blob], "image.png", { type: "image/png" }));
  dt.setData("text/plain", "a\tb");
  dt.setData("text/html", "<html><body><table><tr><td>a</td><td>b</td></tr></table></body></html>");
  window.__rs.grid.editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
});
await sleep(100);
im = await images();
const v = await page.evaluate(() => window.__rs.doc.sheets[0].get(30, 1)?.v);
check("table + image on clipboard pastes the table", im.length === 2 && v === "a", JSON.stringify({ n: im.length, v }));

// Pictures survive toData/from (what is saved / sent to Rust).
const round = await page.evaluate(() => {
  const s = window.__rs.doc.sheets[0];
  const d = s.toData();
  return d.images.length === 2 && d.images[0].data.length > 100;
});
check("toData keeps pictures", round);

// Off-screen snapshot (app_screenshot): PNG of a range, view and selection untouched.
const shot = await page.evaluate(() => {
  const { grid, doc } = window.__rs;
  const s = doc.sheets[0];
  grid.select(5, 5);
  const before = JSON.stringify(s.sel) + grid.scroller?.scrollTop;
  const a = grid.snapshot(s, { r1: 0, c1: 0, r2: 9, c2: 3 }, 1800);
  const b = grid.snapshot(s, null, 400);
  const after = JSON.stringify(s.sel) + grid.scroller?.scrollTop;
  return { a: a.png.slice(0, 22), aw: a.width, ah: a.height, bw: b.width, bh: b.height, same: before === after };
});
check("snapshot gives a PNG of the range", shot.a === "data:image/png;base64,", JSON.stringify(shot));
// 4 columns (72px) + row header, 10 rows (22px) + column header, at scale 2 (capped).
check("snapshot size follows the range", shot.aw > 300 && shot.ah > 200 && Math.max(shot.bw, shot.bh) <= 400, JSON.stringify(shot));
check("snapshot leaves the view alone", shot.same, JSON.stringify(shot));

console.log(failed ? `${failed} failed` : "all passed");
await browser.close();
server.close();
process.exit(failed ? 1 : 0);
