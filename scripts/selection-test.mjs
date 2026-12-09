// Regression test: formatting / merging a dragged selection applies to every selected cell,
// including cells beyond the used area. Headless Chrome, real mouse drags.
//   npx vite build && node scripts/selection-test.mjs
import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { join, extname } from "node:path";
import puppeteer from "puppeteer-core";

const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
const server = createServer((req, res) => {
  let p = join("dist", decodeURIComponent(req.url.split("?")[0]));
  if (!existsSync(p) || p.endsWith("/")) p = "dist/index.html";
  res.writeHead(200, { "content-type": types[extname(p)] ?? "application/octet-stream" });
  res.end(readFileSync(p));
});
await new Promise((r) => server.listen(4191, r));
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
await page.goto("http://localhost:4191/?test", { waitUntil: "networkidle0" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? "  " + detail : ""}`);
  if (!ok) failed++;
};

// Screen point of the centre of cell (r, c).
const at = (r, c) =>
  page.evaluate(
    (r, c) => {
      const g = window.__rs.grid;
      const box = document.querySelector(".grid-canvas").getBoundingClientRect();
      const rc = g.cellRect(r, c);
      return { x: box.left + rc.x + rc.w / 2, y: box.top + rc.y + rc.h / 2 };
    },
    r,
    c,
  );
const drag = async (r1, c1, r2, c2) => {
  const a = await at(r1, c1);
  const b = await at(r2, c2);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.up();
  await sleep(50);
};
const state = () =>
  page.evaluate(() => {
    const s = window.__rs.doc.sheets[window.__rs.doc.active];
    const bg = [];
    for (const [k, c] of s.cells) if (c.s?.bg) bg.push([Math.floor(k / 16384), k % 16384]);
    const vals = [...s.cells].filter(([, c]) => c.v).map(([k, c]) => [Math.floor(k / 16384), k % 16384, c.v]);
    return { sel: s.sel, bg, merges: s.merges, vals };
  });
const fillColor = async () => {
  await page.click('.tb[title="채우기 색"]');
  await sleep(80);
  const sw = await page.$$(".swatch");
  await sw[20].click();
  await sleep(80);
};
const covers = (cells, r1, c1, r2, c2) => {
  for (let r = r1; r <= r2; r++)
    for (let c = c1; c <= c2; c++) if (!cells.some(([a, b]) => a === r && b === c)) return false;
  return true;
};
const sameSel = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// 1) Empty sheet: drag B2:E6, fill.
await drag(1, 1, 5, 4);
let st = await state();
check("drag selects B2:E6", sameSel(st.sel, { r1: 1, c1: 1, r2: 5, c2: 4 }), JSON.stringify(st.sel));
await fillColor();
st = await state();
check("fill on empty sheet covers all 20 cells", st.bg.length === 20 && covers(st.bg, 1, 1, 5, 4), `${st.bg.length} cells`);

// 2) Some data, selection reaching past the used area.
await page.evaluate(() => {
  const { doc, grid } = window.__rs;
  const s = doc.sheets[doc.active];
  s.edit(() => {
    s.put(8, 1, { v: "a" });
    s.put(9, 2, { v: "b" });
  });
  grid.changed();
});
await drag(8, 1, 14, 7); // B9:H15, data only in B9 and C10
await fillColor();
st = await state();
check("fill past the used area covers B9:H15", covers(st.bg, 8, 1, 14, 7), `${st.bg.filter(([r]) => r >= 8).length}/49 cells`);

// 3) Merge empty cells past the used area.
await drag(17, 1, 18, 5);
await page.click('.tb[title="셀 병합 / 해제"]');
await sleep(100);
st = await state();
check("merge B18:F19 on empty cells", st.merges.some((m) => m.r1 === 17 && m.c1 === 1 && m.r2 === 18 && m.c2 === 5), JSON.stringify(st.merges));

// Merge over two values: confirm dialog, first value kept.
await drag(8, 1, 10, 6); // B9:G11 holds "a" and "b"
await page.click('.tb[title="셀 병합 / 해제"]');
await sleep(150);
const dlg = await page.$(".dialog .btn.primary");
check("merge with 2 values asks first", !!dlg);
await dlg?.click();
await sleep(150);
st = await state();
check("merge B9:G11", st.merges.some((m) => m.r1 === 8 && m.c1 === 1 && m.r2 === 10 && m.c2 === 6), JSON.stringify(st.merges));
check("merge keeps the first value", st.vals.some(([r, c, v]) => r === 8 && c === 1 && v === "a") && !st.vals.some(([, , v]) => v === "b"));

// 4) Drag right-to-left / bottom-to-top.
await drag(25, 6, 22, 2);
await fillColor();
st = await state();
check("reverse drag G26→C23 fills C23:G26", covers(st.bg, 22, 2, 25, 6));

// 5) Shift+click extends.
const p1 = await at(1, 8);
await page.mouse.click(p1.x, p1.y);
const p2 = await at(4, 10);
await page.keyboard.down("Shift");
await page.mouse.click(p2.x, p2.y);
await page.keyboard.up("Shift");
await fillColor();
st = await state();
check("shift+click I2→K5 fills 12 cells", covers(st.bg, 1, 8, 4, 10));

// 6) Keyboard: shift+arrows.
const p3 = await at(20, 8);
await page.mouse.click(p3.x, p3.y);
for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
await page.keyboard.down("Shift");
for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowDown");
for (let i = 0; i < 2; i++) await page.keyboard.press("ArrowRight");
await page.keyboard.up("Shift");
st = await state();
check("shift+arrows selects L21:N24", sameSel(st.sel, { r1: 20, c1: 11, r2: 23, c2: 13 }), JSON.stringify(st.sel));
await fillColor();
st = await state();
check("fill L21:N24", covers(st.bg, 20, 11, 23, 13));

// 7) Whole column header is still limited to the used rows (no million cells).
const hb = await page.evaluate(() => {
  const g = window.__rs.grid;
  const box = document.querySelector(".grid-canvas").getBoundingClientRect();
  return { x: box.left + g.sx(9) + 20, y: box.top + 10 };
});
await page.mouse.click(hb.x, hb.y);
await fillColor();
const n = await page.evaluate(() => window.__rs.doc.sheets[0].cells.size);
check("whole column J fill stays small", n < 500, `${n} cells`);

// 8) Copy shows the dashed marquee; it stays after pasting a copy, Esc removes it, an edit removes it.
const clipEvent = (type, data) =>
  page.evaluate(
    (type, data) => {
      const dt = new DataTransfer();
      if (data) dt.setData("text/plain", data);
      window.__rs.grid.editor.dispatchEvent(new ClipboardEvent(type, { clipboardData: dt, bubbles: true, cancelable: true }));
      return dt.getData("text/plain");
    },
    type,
    data,
  );
const marquee = () => page.evaluate(() => window.__rs.grid.marquee?.range ?? null);
await drag(2, 15, 4, 16); // P3:Q5
const copied = await clipEvent("copy");
check("copy shows marquee P3:Q5", sameSel(await marquee(), { r1: 2, c1: 15, r2: 4, c2: 16 }), JSON.stringify(await marquee()));
if (process.argv[2]) await page.screenshot({ path: process.argv[2] + "/marquee.png", clip: { x: 0, y: 60, width: 1360, height: 260 } });
const p4 = await at(7, 15);
await page.mouse.click(p4.x, p4.y);
await clipEvent("paste", copied);
check("marquee stays after pasting a copy", !!(await marquee()));
await page.keyboard.press("Escape");
check("Esc removes the marquee", !(await marquee()));
await drag(2, 15, 4, 16);
await clipEvent("copy");
await page.keyboard.type("x");
await page.keyboard.press("Enter");
check("typing a value removes the marquee", !(await marquee()));
await drag(2, 15, 4, 16);
await clipEvent("cut");
check("cut shows marquee", !!(await marquee()));
await page.mouse.click(p4.x, p4.y);
await clipEvent("paste", copied);
check("pasting a cut removes the marquee", !(await marquee()));

// 모눈종이: select B2:F6, 서식 → 모눈종이 만들기, 18px + light lines, one undo step.
await page.evaluate(() => {
  const { grid } = window.__rs;
  grid.select(1, 1, 5, 5);
});
const clickText = async (sel, text) => {
  const ok = await page.evaluate((sel, text) => {
    const el = [...document.querySelectorAll(sel)].find((e) => e.textContent.trim().startsWith(text));
    el?.click();
    return !!el;
  }, sel, text);
  await sleep(80);
  return ok;
};
await clickText(".menu-btn", "서식");
await clickText(".menu .mi-label, .menu *", "모눈종이 만들기");
await page.evaluate(() => {
  const inp = document.querySelector('.dialog input[type="number"]');
  inp.value = "18";
  inp.dispatchEvent(new Event("input"));
  [...document.querySelectorAll('.dialog input[type="checkbox"]')].at(-1).click();
});
await clickText(".dialog .btn.primary", "적용");
const gp = await page.evaluate(() => {
  const s = window.__rs.doc.sheets[window.__rs.doc.active];
  return {
    w: [s.colWidth(0), s.colWidth(1), s.colWidth(5), s.colWidth(6)],
    h: [s.rowHeight(1), s.rowHeight(5), s.rowHeight(6)],
    line: s.style(3, 3)?.bb?.c,
    outside: s.style(7, 7)?.bb,
  };
});
check("graph paper makes the selected columns square", gp.w[1] === 18 && gp.w[2] === 18 && gp.w[0] !== 18 && gp.w[3] !== 18, JSON.stringify(gp));
check("graph paper makes the selected rows square", gp.h[0] === 18 && gp.h[1] === 18 && gp.h[2] !== 18, JSON.stringify(gp));
check("graph paper lines only inside the area", gp.line === "#D9D9D9" && !gp.outside, JSON.stringify(gp));
await page.evaluate(() => window.__rs.grid.editor.focus());
await page.keyboard.down("Meta");
await page.keyboard.press("z");
await page.keyboard.up("Meta");
await sleep(80);
const undone = await page.evaluate(() => {
  const s = window.__rs.doc.sheets[window.__rs.doc.active];
  return { w: s.colWidth(1), h: s.rowHeight(1), line: s.style(3, 3)?.bb?.c ?? null };
});
check("one undo restores sizes and lines", undone.w === 72 && undone.h === 22 && undone.line === null, JSON.stringify(undone));

// Sheet tabs: drag left / right to reorder.
await page.click("#tab-add");
await page.click("#tab-add");
await sleep(80);
const names = () => page.evaluate(() => window.__rs.doc.sheets.map((s) => s.name));
const tabBox = (i) => page.evaluate((i) => {
  const r = document.querySelectorAll("#tabs .tab")[i].getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, l: r.left, r: r.right };
}, i);
const n0 = await names();
const dragTab = async (from, x) => {
  const a = await tabBox(from);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  for (let k = 1; k <= 8; k++) await page.mouse.move(a.x + ((x - a.x) * k) / 8, a.y);
  await sleep(30);
  await page.mouse.up();
  await sleep(80);
};
// First tab past the last one.
await dragTab(0, (await tabBox(2)).r - 2);
let n1 = await names();
check("drag first tab to the end", JSON.stringify(n1) === JSON.stringify([n0[1], n0[2], n0[0]]), JSON.stringify({ n0, n1 }));
const act = await page.evaluate(() => window.__rs.doc.active);
check("dragged sheet becomes active", act === 2, String(act));
// Last tab back to the front.
await dragTab(2, (await tabBox(0)).l + 2);
n1 = await names();
check("drag last tab to the front", JSON.stringify(n1) === JSON.stringify(n0), JSON.stringify({ n0, n1 }));
// A short move is a click, not a reorder; Esc cancels a drag.
await dragTab(1, (await tabBox(1)).x + 3);
n1 = await names();
check("small move does not reorder", JSON.stringify(n1) === JSON.stringify(n0) && (await page.evaluate(() => window.__rs.doc.active)) === 1);
{
  const a = await tabBox(0);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(a.x + 120, a.y);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await sleep(80);
  n1 = await names();
  check("Esc cancels a tab drag", JSON.stringify(n1) === JSON.stringify(n0), JSON.stringify(n1));
}

// Zoom: Ctrl + wheel at a point keeps that point, clicks still hit the right cell.
await page.evaluate(() => window.__rs.grid.setZoom(1));
{
  const box = await page.evaluate(() => {
    const r = document.querySelector(".grid-canvas").getBoundingClientRect();
    return { x: r.left, y: r.top };
  });
  // Pointer over the middle of D6 (col 3, row 5) at 100%.
  const p = await page.evaluate(() => {
    const s = window.__rs.doc.sheets[window.__rs.doc.active];
    return { x: 46 + s.colX(3) + 30, y: 24 + s.rowY(5) + 10 };
  });
  await page.mouse.move(box.x + p.x, box.y + p.y);
  await page.keyboard.down("Control");
  for (let k = 0; k < 3; k++) await page.mouse.wheel({ deltaY: -100 });
  await page.keyboard.up("Control");
  await sleep(100);
  const z = await page.evaluate(() => window.__rs.grid.zoom);
  check("ctrl + wheel zooms in", z > 1.4 && z < 1.8, String(z));
  // The cell under the pointer is still D6: click there.
  await page.mouse.click(box.x + p.x, box.y + p.y);
  await sleep(50);
  const a = await page.evaluate(() => window.__rs.doc.sheets[window.__rs.doc.active].active);
  check("zoom keeps the cell under the pointer (click hits D6)", a.r === 5 && a.c === 3, JSON.stringify({ a, z }));
  const chip = await page.evaluate(() => document.querySelector(".zoom-chip").textContent);
  check("status bar shows the zoom", chip === `${Math.round(z * 100)}%`, chip);
  // Typing into a cell at zoom: the editor sits on the cell and is scaled.
  await page.keyboard.type("줌");
  const ed = await page.evaluate(() => {
    const e = window.__rs.grid.editor;
    return { t: e.style.transform, left: parseFloat(e.style.left) };
  });
  await page.keyboard.press("Escape");
  check("editor is scaled with the zoom", ed.t.startsWith("scale("), JSON.stringify(ed));
  // Snapshot ignores the view zoom.
  const shotW = await page.evaluate(() => window.__rs.grid.snapshot(window.__rs.doc.sheets[0], { r1: 0, c1: 0, r2: 9, c2: 3 }, 1800).width);
  check("snapshot is not affected by zoom", shotW > 300 && shotW < 800, String(shotW));
  // Cmd/Ctrl + 0 back to 100%, Cmd/Ctrl + - steps down.
  const MOD = process.platform === "darwin" ? "Meta" : "Control";
  await page.evaluate(() => window.__rs.grid.focus());
  await page.keyboard.down(MOD);
  await page.keyboard.press("0");
  await page.keyboard.up(MOD);
  const z1 = await page.evaluate(() => window.__rs.grid.zoom);
  await page.keyboard.down(MOD);
  await page.keyboard.press("-");
  await page.keyboard.up(MOD);
  const z2 = await page.evaluate(() => window.__rs.grid.zoom);
  check("Mod+0 resets, Mod+- steps to 90%", z1 === 1 && z2 === 0.9, JSON.stringify({ z1, z2 }));
  await page.evaluate(() => window.__rs.grid.setZoom(1));
}

console.log(failed ? `${failed} failed` : "all passed");
await browser.close();
server.close();
process.exit(failed ? 1 : 0);
