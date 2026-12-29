import puppeteer from "puppeteer-core";
import { execSync, spawn } from "node:child_process";
import fs from "node:fs"; import path from "node:path";
const root = process.cwd();
const chrome = execSync("find ~/workspace/shot-tool/chrome-headless-shell -name chrome-headless-shell -type f | head -1").toString().trim();
const server = spawn("python3", ["-m", "http.server", "8794"], { cwd: root, stdio: "ignore" });
await new Promise(r => setTimeout(r, 800));
const browser = await puppeteer.launch({ executablePath: chrome, args: ["--no-sandbox", "--disable-gpu"] });
const page = await browser.newPage();
await page.setRequestInterception(true);
page.on("request", (req) => {
  const url = req.url();
  if (!url.includes("cyberjapandata.gsi.go.jp")) { req.continue(); return; }
  const file = path.join(root, "tests/out/tiles", url.replace(/[^a-zA-Z0-9]+/g, "_"));
  if (fs.existsSync(file)) req.respond({ status: 200, contentType: "image/png",
    headers: { "Access-Control-Allow-Origin": "*" }, body: fs.readFileSync(file) });
  else req.abort();
});
await page.setViewport({ width: 1400, height: 900, deviceScaleFactor: 1.3 });
await page.goto("http://127.0.0.1:8794/index.html", { waitUntil: "load" });
await page.evaluate(() => { localStorage.clear(); location.reload(); });
await new Promise(r => setTimeout(r, 600));
await page.evaluate(() => window.__tabiato.loadSample());
await new Promise(r => setTimeout(r, 1500));
for (const [name, patch] of [
  ["whole", { camera: "whole", pitch: 0, heading: "north" }],
  ["tilt", { camera: "follow", pitch: 42, heading: "smooth" }],
]) {
  await page.evaluate((patch) => {
    const T = window.__tabiato;
    Object.assign(T.settings, patch);
    T.state.progress = 0.45;
    document.querySelector("#scrub").value = 450;
    document.querySelector("#scrub").dispatchEvent(new Event("input"));
  }, patch);
  await new Promise(r => setTimeout(r, 900));
  await page.screenshot({ path: `tests/out/shot-${name}.png` });
  console.log(name);
}
await browser.close(); server.kill();
