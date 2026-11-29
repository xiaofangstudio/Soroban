import puppeteer from "puppeteer-core";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "review-1.3");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.connect({ browserURL: "http://127.0.0.1:9445", defaultViewport: null });
const pages = await browser.pages();
const page = pages.find((p) => p.url().includes("tauri")) || pages[0];

const reset = async () => {
  await page.evaluate(() => window.__soroban.back());
  await page.waitForFunction(() => window.__soroban.getState().screen === "welcome", { timeout: 10000 });
  await page.evaluate(() => {
    for (const k of Object.keys(localStorage)) if (k.startsWith("soroban:")) localStorage.removeItem(k);
  });
  await page.evaluate(() => window.__soroban.newDoc());
  await page.waitForSelector(".sheet-tab", { timeout: 60000 });
  await page.waitForFunction(() => !document.querySelector(".sheet-loading"), { timeout: 30000 });
  await sleep(800);
};

const formatSource = async () => {
  await page.evaluate(() => window.__soroban.selectCell(0, 0));
  await page.evaluate(() => window.__soroban.setFormat({ type: "bold" }));
  await page.evaluate(() => window.__soroban.setFormat({ type: "fill", value: "#ffe8d6" }));
  await page.evaluate(() => window.__soroban.setFormat({ type: "align", value: "center" }));
  await sleep(200);
};

const openStyles = async () => {
  await page.evaluate(() => document.querySelector(".fmt-btn.styles")?.click());
  await sleep(300);
};
const closeStyles = async () => {
  await page.evaluate(() => document.querySelector(".ct-close")?.click());
  await sleep(200);
};

const shoot = async (name) => {
  await sleep(300);
  await page.screenshot({ path: path.join(out, name) });
  console.log("shot", name);
};

for (const [w, h, tag] of [[1600, 1000, "1600"], [900, 760, "900"]]) {
  await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
  await reset();
  await formatSource();

  // 1. 格式刷待命态
  await shoot(`${tag}-brush-idle.png`);

  // 2. 格式刷锁定态
  await page.evaluate(() => window.__soroban.armBrush("locked"));
  await sleep(300);
  await shoot(`${tag}-brush-locked.png`);
  await page.evaluate(() => window.__soroban.cancelBrush());
  await sleep(200);

  // 3. 样式库空状态
  await openStyles();
  await shoot(`${tag}-styles-empty.png`);
  await closeStyles();

  // 4. 保存一个样式，列表态
  await page.evaluate(() => window.__soroban.saveStyle("标题样式"));
  await sleep(200);
  await openStyles();
  await sleep(200);
  // 选中第一条样式，展示启用的套用 / 重命名 / 删除
  await page.evaluate(() => document.querySelector(".sl-item")?.click());
  await sleep(200);
  await shoot(`${tag}-styles-list.png`);

  // 5. 未选中样式时操作按钮 disabled（重新打开面板，不选中条目）
  await closeStyles();
  await openStyles();
  await sleep(200);
  await shoot(`${tag}-styles-disabled.png`);
  await closeStyles();
}

browser.disconnect();
console.log("shots done");
