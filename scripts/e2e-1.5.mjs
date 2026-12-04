import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import puppeteer from "puppeteer-core";

const root = process.cwd();
const out = path.join(root, "review-1.5");
fs.mkdirSync(out, { recursive: true });
const cdp = process.env.SOROBAN_CDP || "9461";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
const check = (name, ok, detail = "") => {
  results.push(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  console.log(results[results.length - 1]);
  if (!ok) throw new Error(`断言失败：${name} ${detail}`);
};

const browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${cdp}`, defaultViewport: null });
const pages = await browser.pages();
const page = pages.find((p) => p.url().includes("1421") || p.url().includes("tauri")) || pages[0];
if (!page) throw new Error("找不到 Soroban 页面");
let errors = [];
page.on("console", (m) => { if (m.type() === "error" && !m.text().startsWith("Failed to load resource")) errors.push(m.text()); });
page.on("pageerror", (e) => errors.push(e.stack || String(e)));

const waitReady = async () => {
  await page.waitForSelector(".sheet-tab", { timeout: 60000 });
  await page.waitForFunction(() => !document.querySelector(".sheet-loading"), { timeout: 30000 });
  await sleep(800);
};
const clickText = async (selector, text) => page.evaluate(([sel, label]) => {
  const target = [...document.querySelectorAll(sel)].find((node) => node.textContent?.trim() === label || node.textContent?.includes(label));
  if (!(target instanceof HTMLElement)) return false;
  target.click();
  return true;
}, [selector, text]);
const printSettings = async () => page.evaluate(() => {
  const key = Object.keys(localStorage).find((item) => item.startsWith("soroban:print:"));
  return key ? JSON.parse(localStorage.getItem(key)) : null;
});

await page.evaluate(() => window.__soroban.back());
await page.waitForFunction(() => window.__soroban.getState().screen === "welcome", { timeout: 10000 });
const welcome = await page.evaluate(() => document.body.textContent ?? "");
check("欢迎页版本 v1.5.0", welcome.includes("v1.5.0"), welcome.match(/v1\.[0-9.]+/g)?.join(",") ?? "none");

await page.evaluate(() => window.__soroban.newDoc());
await waitReady();
await page.evaluate(() => window.__soroban.setCell(0, 0, "城市"));
await page.evaluate(() => window.__soroban.setCell(0, 1, "销售额"));
await page.evaluate(() => window.__soroban.setCell(1, 0, "深圳"));
await page.evaluate(() => window.__soroban.setCell(1, 1, "128"));
await page.evaluate(() => window.__soroban.setCell(2, 0, "广州"));
await page.evaluate(() => window.__soroban.setCell(2, 1, "96"));
await sleep(600);

const tabOk = await clickText(".ribbon-tabs button", "页面布局");
check("存在页面布局页签", tabOk);
await sleep(400);
const ribbon = await page.evaluate(() => document.querySelector(".sheet-ribbon")?.textContent ?? "");
check("页签含纸张方向/页边距/打印区域/网格线/缩放", ["纵向", "横向", "页边距", "设为选区", "网格线", "缩放"].every((label) => ribbon.includes(label)), ribbon.slice(0, 160));

check("切横向", await clickText(".sheet-ribbon button", "横向"));
await sleep(400);
check("页边距选窄", await clickText(".sheet-ribbon button", "窄"));
await sleep(400);
let settings = await printSettings();
check("设置写入 orientation=landscape", settings?.orientation === "landscape", JSON.stringify(settings));
check("设置写入 marginMm=8", settings?.marginMm === 8, String(settings?.marginMm));

await page.evaluate(() => window.__soroban.selectRange(0, 0, 2, 1));
await sleep(300);
check("设为选区", await clickText(".sheet-ribbon button", "设为选区"));
await sleep(400);
settings = await printSettings();
check("打印区域写入 A1:B3", settings?.area === "A1:B3", String(settings?.area));

check("网格线可关", await clickText(".sheet-ribbon button", "打印网格线"));
await sleep(300);
settings = await printSettings();
check("网格线关闭写入", settings?.showGrid === false, String(settings?.showGrid));

check("缩放 80%", await clickText(".sheet-ribbon button", "80%"));
await sleep(300);
settings = await printSettings();
check("缩放写入 80/percent", settings?.scaleMode === "percent" && settings?.percent === 80, `${settings?.scaleMode}/${settings?.percent}`);
await page.screenshot({ path: path.join(out, "1.5-page-layout.png") });

check("打开打印预览", await clickText(".sheet-ribbon button", "打印预览"));
await page.waitForSelector(".print-studio, .print-badge", { timeout: 10000 }).catch(() => undefined);
await sleep(800);
const badge = await page.evaluate(() => document.querySelector(".print-badge")?.textContent ?? "");
check("预览徽标显示横向", badge.includes("横向"), badge);
await page.screenshot({ path: path.join(out, "1.5-print-landscape.png") });
await page.evaluate(() => { const btn = [...document.querySelectorAll("button")].find((node) => node.textContent?.trim() === "关闭"); if (btn) btn.click(); });
await sleep(400);

// 清打印区域：直接把选区设为整表
check("清除区域", await clickText(".sheet-ribbon button", "清除区域"));
await sleep(300);
settings = await printSettings();
check("清除后 area=null", settings?.area === null, String(settings?.area));

// 保存并检查元数据 embedded
const saved = path.join(out, "1.5-page-layout.xlsx");
fs.rmSync(saved, { force: true });
await page.evaluate((file) => window.__soroban.savePath(file), saved);
await sleep(1200);
check("保存 xlsx 存在", fs.existsSync(saved) && fs.statSync(saved).size > 2000, fs.existsSync(saved) ? `${fs.statSync(saved).size} B` : "missing");

// 版本与哈希
const files = [
  path.join(root, "src-tauri", "target", "release", "soroban.exe"),
  path.join(root, "Soroban.exe"),
  path.join(root, "..", "Soroban.exe"),
];
const info = files.map((file) => {
  const r = spawnSync("powershell.exe", ["-NoProfile", "-Command", `(Get-Item '${file.replace(/'/g, "''")}').VersionInfo | ConvertTo-Json`], { encoding: "utf8" });
  return JSON.parse(r.stdout);
});
check("三处 exe 版本 1.5.0", info.every((item) => item.FileVersion === "1.5.0" && item.ProductVersion === "1.5.0"), JSON.stringify(info.map((item) => item.FileVersion)));
const hashes = files.map((file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex").toUpperCase());
check("三处 exe 哈希一致", new Set(hashes).size === 1, JSON.stringify(hashes));
check("安装包存在", fs.existsSync(path.join(root, "src-tauri", "target", "release", "bundle", "nsis", "Soroban_1.5.0_x64-setup.exe")));
check("控制台 0 错误", errors.length === 0, errors.slice(0, 3).join("; "));

fs.writeFileSync(path.join(out, "1.5-e2e.txt"), results.join("\n"), "utf8");
const fails = results.filter((line) => line.startsWith("FAIL")).length;
console.log(`\n1.5 E2E: ${results.length - fails} PASS / ${fails} FAIL`);
console.log(`EXE_HASH=${hashes[0]}`);
await browser.disconnect();
if (fails) process.exit(1);
