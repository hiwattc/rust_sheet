// Screenshots / smoke test: the built frontend in headless Chrome with a mocked Tauri backend
// (fixtures from `cargo run --example dump`). Needs puppeteer-core (npm i -D puppeteer-core).
//
//   (cd src-tauri && cargo run -q --example dump > ../scripts/fixtures.json)
//   npx vite build && node scripts/screenshots.mjs [outdir]
import { createServer } from "node:http";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { join, extname } from "node:path";
import puppeteer from "puppeteer-core";

const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const OUT = process.argv[2] ?? "docs/images";
mkdirSync(OUT, { recursive: true });
const fx = JSON.parse(readFileSync("scripts/fixtures.json", "utf8"));

const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
const server = createServer((req, res) => {
  let p = join("dist", decodeURIComponent(req.url.split("?")[0]));
  if (!existsSync(p) || p.endsWith("/") || p === "dist") p = "dist/index.html";
  res.writeHead(200, { "content-type": types[extname(p)] ?? "application/octet-stream" });
  res.end(readFileSync(p));
});
await new Promise((r) => server.listen(4188, r));

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--lang=ko-KR"] });
const page = await browser.newPage();
await page.setViewport({ width: 1360, height: 860, deviceScaleFactor: 2 });
page.on("console", (m) => m.type() === "error" && console.log("console:", m.text()));
page.on("pageerror", (e) => console.log("pageerror:", e.message));
await page.evaluateOnNewDocument((fx) => {
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    transformCallback: () => 0,
    invoke: async (cmd, args) => {
      switch (cmd) {
        case "list_templates": return fx.list;
        case "load_template": return fx.sheets[args.id];
        case "scan_template": {
          const id = Object.keys(fx.sheets).find((k) => fx.sheets[k].name === args.sheet.name.replace(/ \(원본\)$/, ""));
          return fx.infos[id] ?? { fields: [], columns: [], repeatRows: [] };
        }
        case "generate": return fx.generated;
        case "parse_table": return args.text.trim().split(/\r?\n/).map((l) => l.split("\t"));
        case "startup_file": return null;
        default: return null;
      }
    },
  };
}, fx);
await page.goto("http://localhost:4188/", { waitUntil: "networkidle0" });
await page.evaluate(() => document.fonts.ready);
const shot = (name) => page.screenshot({ path: join(OUT, name) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 1) gallery
await page.click("#toolbar .tb.label-btn");
await sleep(300);
await shot("gallery.png");
// 2) form dialog for server-resource
const cards = await page.$$(".tcard");
await cards[1].click();
await sleep(400);
await page.evaluate(() => {
  const ta = document.querySelector(".inp.data");
  ta.value = "서버명\t환경\tOS\tCPU\t메모리\t디스크\tIP\t비고\nmes-was01\t운영\tRHEL 9.4\t8\t32\t200\t10.10.1.11\tWAS (Tomcat)\nmes-was02\t운영\tRHEL 9.4\t8\t32\t200\t10.10.1.12\tWAS (Tomcat)\nmes-db01\t운영\tRocky 9.4\t16\t128\t2000\t10.10.2.21\tPostgreSQL 16\nmes-batch01\t검증\tRHEL 9.4\t4\t16\t100\t10.20.1.31\t배치";
  ta.dispatchEvent(new Event("input"));
  const vals = { 신청자: "홍길동", 부서: "생산정보팀", 시스템명: "MES 고도화" };
  document.querySelectorAll(".gen-fields .field").forEach((f) => {
    const k = f.querySelector("span").textContent;
    if (vals[k]) f.querySelector(".inp").value = vals[k];
  });
});
await sleep(500);
await shot("generate.png");
// 3) generated sheet
await page.click(".dlg-foot .btn.primary");
await sleep(600);
await shot("sheet.png");
// 4) select a range, open border menu
await page.mouse.click(300, 400);
await page.mouse.down();
await page.mouse.move(600, 480);
await page.mouse.up();
await sleep(200);
await shot("selection.png");
// 5) type Korean-free text + edit
await page.keyboard.type("hello");
await sleep(150);
await shot("editing.png");
await page.keyboard.press("Enter");
await sleep(150);
// 6) template raw
await page.click("#toolbar .tb.label-btn");
await sleep(300);
const more = await page.$$(".tc-more");
await more[3].click();
await sleep(200);
await page.click(".menu .menu-item");
await sleep(500);
await shot("template-raw.png");
console.log("ok", OUT);
await browser.close();
server.close();
