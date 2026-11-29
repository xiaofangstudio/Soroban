import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import puppeteer from "puppeteer-core";

const checks = [];
const check = (ok, message) => { assert.ok(ok, message); checks.push(message); };

// 1.2 回归：Edge 在本机 headless=new 下启动即退（进程退出码 0、stderr 为空）。
// 优先使用 puppeteer 缓存的 Chrome（`npx puppeteer browsers install chrome` 安装），
// 其次系统 Chrome / Edge；可通过 SOROBAN_CHROME 覆盖可执行文件路径。
function resolveChrome() {
  const explicit = process.env.SOROBAN_CHROME;
  const candidates = [explicit];
  const cacheRoot = path.join(os.homedir(), ".cache", "puppeteer", "chrome");
  if (fs.existsSync(cacheRoot)) {
    for (const versionDir of fs.readdirSync(cacheRoot)) {
      const exe = path.join(cacheRoot, versionDir, "chrome-win64", "chrome.exe");
      if (fs.existsSync(exe)) candidates.push(exe);
    }
  }
  candidates.push(
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  );
  return candidates.find((item) => item && fs.existsSync(item));
}

const executablePath = resolveChrome();
if (!executablePath) throw new Error("未找到可用的 Chrome / Edge 可执行文件");
const browser = await puppeteer.launch({
  executablePath,
  headless: "new",
  args: ["--no-sandbox", "--disable-gpu", "--hide-scrollbars"],
});
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 1000, deviceScaleFactor: 1 });
await page.goto("http://127.0.0.1:1423/", { waitUntil: "networkidle0" });
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: "networkidle0" });
await page.waitForSelector(".btn-primary", { timeout: 12000 });
await page.click(".btn-primary");
await page.waitForSelector(".ribbon-tabs", { timeout: 15000 });
await new Promise((r) => setTimeout(r, 900));

const tabs = await page.evaluate(() => [...document.querySelectorAll(".ribbon-tabs button")].map((node) => node.textContent?.trim()));
check(tabs.join("/") === "开始/数据/插入/公式/审阅/视图/导出", "七个页签顺序正确");
const header = await page.evaluate(() => Math.round(document.querySelector(".topbar")?.getBoundingClientRect().height || 0) + Math.round(document.querySelector(".ribbon-tabs")?.getBoundingClientRect().height || 0) + Math.round(document.querySelector(".sheet-ribbon")?.getBoundingClientRect().height || 0));
check(header === 146, "头部总高 146px（42 + 28 + 74 + 边框）");

const clickTab = async (name) => {
  await page.evaluate((tab) => {
    const button = [...document.querySelectorAll(".ribbon-tabs button")].find((node) => node.textContent?.trim() === tab);
    button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  }, name);
  await new Promise((r) => setTimeout(r, 220));
};

const startLabels = await page.evaluate(() => [...document.querySelectorAll(".sheet-ribbon.is-format .fmt-group")].map((node) => node.getAttribute("data-label")).filter(Boolean));
check(startLabels.join("/") === "数字格式/字体/对齐与边框", "开始页签三组真实格式分组");

await clickTab("数据");
const data = await page.evaluate(() => ({
  toolbar: Boolean(document.querySelector(".sheet-ribbon .data-toolbar")),
  buttons: [...document.querySelectorAll(".sheet-ribbon .data-btn")].map((node) => node.textContent?.trim()).filter(Boolean),
}));
check(data.toolbar, "数据页签显示数据工具栏");
check(data.buttons.some((text) => text?.includes("排序")) && data.buttons.some((text) => text?.includes("筛选")) && data.buttons.some((text) => text?.includes("冻结")), "排序 / 筛选 / 冻结命令在数据页签");
await page.evaluate(() => {
  const button = [...document.querySelectorAll(".sheet-ribbon .data-btn")].find((node) => node.textContent?.trim() === "排序");
  button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
});
await new Promise((r) => setTimeout(r, 220));
check(await page.evaluate(() => Boolean(document.querySelector(".sort-pop"))), "点击排序弹出真实排序面板");
await page.keyboard.press("Escape");

const counts = {};
for (const tab of ["插入", "公式", "审阅", "视图", "导出"]) {
  await clickTab(tab);
  counts[tab] = await page.evaluate(() => ({
    groups: document.querySelectorAll(".sheet-ribbon .rb-group").length,
    tools: document.querySelectorAll(".sheet-ribbon .rb-large, .sheet-ribbon .rb-choice").length,
  }));
}
check(counts["插入"].groups === 3, "插入页签 3 个分组");
check(counts["公式"].groups === 3, "公式页签 3 个分组");
check(counts["审阅"].groups === 3, "审阅页签 3 个分组");
check(counts["视图"].groups === 3, "视图页签 3 个分组");
check(counts["导出"].groups === 3, "导出页签 3 个分组");
check(Object.values(counts).reduce((sum, item) => sum + item.tools, 0) >= 18, "其余页签共 18+ 个命令按钮");

await clickTab("视图");
await page.evaluate(() => {
  const button = [...document.querySelectorAll(".sheet-ribbon .rb-choice")].find((node) => node.textContent?.trim() === "冻结首行");
  button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
});
await new Promise((r) => setTimeout(r, 320));
check(await page.evaluate(() => [...document.querySelectorAll(".sheet-ribbon .rb-choice")].find((node) => node.textContent?.trim() === "冻结首行")?.classList.contains("active")), "冻结首行命令真实生效并回显");

await clickTab("开始");
await page.setViewport({ width: 900, height: 760, deviceScaleFactor: 1 });
await new Promise((r) => setTimeout(r, 400));
check(await page.evaluate(() => document.body.scrollWidth === window.innerWidth), "900 宽无横向溢出");
check(await page.evaluate(() => [...document.querySelectorAll(".ribbon-tabs button")].length === 7), "900 宽七个页签仍可见");

await page.setViewport({ width: 1600, height: 1000, deviceScaleFactor: 1 });
await new Promise((r) => setTimeout(r, 300));
await page.screenshot({ path: path.resolve("review-features/soroban-1.2-features.png") });
for (const tab of ["数据", "插入", "公式", "审阅", "视图", "导出"]) {
  await clickTab(tab);
  await page.screenshot({ path: path.resolve(`review-features/soroban-1.2-${tab}.png`) });
}
await clickTab("开始");
await new Promise((r) => setTimeout(r, 250));
await page.screenshot({ path: path.resolve("review-features/soroban-1.2-开始.png") });

await browser.close();
fs.writeFileSync("review-features/soroban-1.2-features.txt", `${checks.map((line, i) => `${String(i + 1).padStart(2, "0")} PASS · ${line}`).join("\n")}\n\n合计 ${checks.length} PASS / 0 FAIL\n`, "utf8");
console.log(checks.map((line, i) => `${String(i + 1).padStart(2, "0")} PASS · ${line}`).join("\n"));
console.log(`\n${checks.length} PASS / 0 FAIL`);
