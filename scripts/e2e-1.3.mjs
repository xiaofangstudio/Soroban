import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import JSZip from "jszip";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "review-1.3");
const saved = path.join(out, "M13-格式刷与样式库.xlsx");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const cdp = process.env.SOROBAN_CDP || "9445";

fs.mkdirSync(out, { recursive: true });

const browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${cdp}`, defaultViewport: null });
const pages = await browser.pages();
const page = pages.find((p) => p.url().includes("1421") || p.url().includes("tauri")) || pages[0];
if (!page) throw new Error("找不到 Soroban 窗口页面");

let errors = [];
page.on("console", (m) => {
  if (m.type() === "error" && !m.text().startsWith("Failed to load resource")) errors.push(m.text());
});
page.on("pageerror", (e) => errors.push(e.stack || String(e)));

const waitReady = async () => {
  await page.waitForSelector(".sheet-tab", { timeout: 60000 });
  await page.waitForFunction(() => !document.querySelector(".sheet-loading"), { timeout: 30000 });
  await sleep(800);
};

const alignText = (raw) => {
  if (typeof raw === "number") return raw === 2 ? "center" : raw === 3 ? "right" : "left";
  if (raw === "normal" || raw === "right") return "right";
  return raw || "left";
};

const normStyle = (raw) => {
  if (!raw) return null;
  const color = raw.cl && typeof raw.cl === "object" ? raw.cl.rgb : raw.cl;
  const bg = raw.bg && typeof raw.bg === "object" ? raw.bg.rgb : raw.bg;
  return {
    bold: Number(raw.bl) > 0,
    italic: Number(raw.it) > 0,
    underline: Boolean(raw.ul && Number(raw.ul.s ?? raw.ul) > 0),
    fontColor: color || null,
    fill: bg || null,
    horizontal: alignText(raw.ht),
  };
};

const cellStyle = async (row, col) =>
  normStyle(await page.evaluate(([r, c]) => window.__soroban.cellStyle(r, c), [row, col]));

const cellValue = async (row, col) => {
  const snap = await page.evaluate(() => window.__soroban.getSnapshot());
  const sheet = snap.sheets[snap.sheetOrder[0]];
  return sheet.cellData?.[row]?.[col]?.v ?? null;
};

const select = async (row, col) => {
  await page.evaluate(([r, c]) => window.__soroban.selectCell(r, c), [row, col]);
  await sleep(180);
};

const setFormat = async (command) => {
  await page.evaluate((cmd) => window.__soroban.setFormat(cmd), command);
  await sleep(160);
};

// 0. 新建空白文档
await page.evaluate(() => window.__soroban.back());
await page.waitForFunction(() => window.__soroban.getState().screen === "welcome", { timeout: 10000 });
await page.evaluate(() => {
  for (const key of Object.keys(localStorage)) if (key.startsWith("soroban:")) localStorage.removeItem(key);
});
await page.evaluate(() => window.__soroban.newDoc());
await waitReady();

const formatSourceA1 = async () => {
  await select(0, 0);
  await page.keyboard.type("源");
  await page.keyboard.press("Enter");
  await sleep(200);
  await select(0, 0);
  await setFormat({ type: "bold" });
  await setFormat({ type: "italic" });
  await setFormat({ type: "underline" });
  await setFormat({ type: "fontColor", value: "#c2413a" });
  await setFormat({ type: "fill", value: "#ffe8d6" });
  await setFormat({ type: "align", value: "center" });
  await setFormat({ type: "numberFormat", value: "0.00" });
  await sleep(200);
  return cellStyle(0, 0);
};

// 1. 源单元格 A1：写值并设置完整格式
let src = await formatSourceA1();
assert.ok(src.bold, "源单元格加粗未生效");
assert.ok(src.italic, "源单元格斜体未生效");
assert.ok(src.underline, "源单元格下划线未生效");
assert.equal(src.fontColor, "#c2413a");
assert.equal(src.fill, "#ffe8d6");
assert.equal(src.horizontal, "center");

// 2. 单次格式刷：B1 套用格式，值不被复制，刷完自动退出
const b1Baseline = await cellStyle(0, 1);
let brush = await page.evaluate(() => window.__soroban.armBrush("single"));
assert.equal(brush.ok, true);
let state = await page.evaluate(() => window.__soroban.brushState());
assert.equal(state.mode, "single");
assert.equal(state.source, "A1");

await select(0, 1);
await sleep(300);
const b1 = await cellStyle(0, 1);
assert.equal(b1.bold, src.bold, "单次刷：加粗未套用");
assert.equal(b1.italic, src.italic, "单次刷：斜体未套用");
assert.equal(b1.underline, src.underline, "单次刷：下划线未套用");
assert.equal(b1.fontColor, src.fontColor, "单次刷：字色未套用");
assert.equal(b1.fill, src.fill, "单次刷：填充未套用");
assert.equal(b1.horizontal, src.horizontal, "单次刷：对齐未套用");
assert.equal(await cellValue(0, 1), null, "格式刷复制了源值");

state = await page.evaluate(() => window.__soroban.brushState());
assert.equal(state.mode, "off", "单次刷刷完未自动退出");

// 3. 撤销粒度：一次套用 = 一条撤销记录。
//    只按一次 Ctrl+Z，B1 全部格式字段必须回到刷前基线；再按一次 Ctrl+Y 全部恢复。
const STYLE_FIELDS = ["bold", "italic", "underline", "fontColor", "fill", "horizontal"];
const diffFields = (a, b) => STYLE_FIELDS.filter((k) => a[k] !== b[k]);

await page.click('.tb-btn[title="撤销 Ctrl+Z"]');
await sleep(300);
const b1Undone = await cellStyle(0, 1);
const undoneDiff = diffFields(b1Undone, b1Baseline);
assert.equal(undoneDiff.length, 0, `一次撤销后仍有字段未回退：${undoneDiff.join(", ")}`);

await page.click('.tb-btn[title="重做 Ctrl+Y"]');
await sleep(300);
const b1Redo = await cellStyle(0, 1);
const redoDiff = diffFields(b1Redo, b1);
assert.equal(redoDiff.length, 0, `一次重做后字段未恢复：${redoDiff.join(", ")}`);
assert.equal(b1Redo.bold, true, "重做未恢复格式刷套用的加粗");

// 重置文档，避免逐命令撤销 / 重做的残留格式影响后续断言
await page.evaluate(() => window.__soroban.back());
await page.waitForFunction(() => window.__soroban.getState().screen === "welcome", { timeout: 10000 });
await page.evaluate(() => {
  for (const key of Object.keys(localStorage)) if (key.startsWith("soroban:")) localStorage.removeItem(key);
});
await page.evaluate(() => window.__soroban.newDoc());
await waitReady();
src = await formatSourceA1();

// 4. 锁定连续刷：C1、D1 连续生效，Esc 退出
const lockedBrush = await page.evaluate(() => window.__soroban.armBrush("locked"));
assert.equal(lockedBrush.ok, true);
state = await page.evaluate(() => window.__soroban.brushState());
assert.equal(state.mode, "locked");

await select(0, 2);
await sleep(300);
const c1 = await cellStyle(0, 2);
assert.equal(c1.bold, src.bold, "连续刷：C1 加粗未套用");
assert.equal(c1.fill, src.fill, "连续刷：C1 填充未套用");

await select(0, 3);
await sleep(300);
const d1 = await cellStyle(0, 3);
assert.equal(d1.bold, src.bold, "连续刷：D1 加粗未套用");
assert.equal(d1.fill, src.fill, "连续刷：D1 填充未套用");

state = await page.evaluate(() => window.__soroban.brushState());
assert.equal(state.mode, "locked", "连续刷：第二次套用后仍应锁定");

await page.keyboard.press("Escape");
await sleep(200);
state = await page.evaluate(() => window.__soroban.brushState());
assert.equal(state.mode, "off", "Esc 未退出连续刷");

// 5. 保存命名样式
await select(0, 0);
let savedStyle = await page.evaluate(() => window.__soroban.saveStyle("标题样式"));
assert.equal(savedStyle.ok, true, savedStyle.message);
let styles = await page.evaluate(() => window.__soroban.listStyles());
assert.equal(styles.length, 1);
assert.equal(styles[0].name, "标题样式");
assert.equal(styles[0].style.bold, true);
assert.equal(styles[0].style.fill, "#ffe8d6");
assert.equal(styles[0].style.numberFormat, "0.00");

// 名称校验：空名 / 重名
const emptyName = await page.evaluate(() => window.__soroban.saveStyle("   "));
assert.equal(emptyName.ok, false);
const dupName = await page.evaluate(() => window.__soroban.saveStyle("标题样式"));
assert.equal(dupName.ok, false);

// 6. 跨工作表套用样式
await page.evaluate(() => window.__soroban.addSheet());
await sleep(500);
const sheetNames = await page.evaluate(() => window.__soroban.sheetNames());
assert.ok(sheetNames.length >= 2, "新建工作表失败");
await select(0, 0);
const applyRes = await page.evaluate((id) => window.__soroban.applyStyle(id), styles[0].id);
assert.equal(applyRes.ok, true, applyRes.message);
await sleep(200);
const s2a1 = await cellStyle(0, 0);
assert.equal(s2a1.bold, src.bold, "跨 sheet：加粗未套用");
assert.equal(s2a1.fill, src.fill, "跨 sheet：填充未套用");

// 7. 重命名 / 删除
const renameRes = await page.evaluate(([id, name]) => window.__soroban.renameStyle(id, name), [styles[0].id, "重点样式"]);
assert.equal(renameRes.ok, true, renameRes.message);
styles = await page.evaluate(() => window.__soroban.listStyles());
assert.equal(styles[0].name, "重点样式");

const deleteRes = await page.evaluate((id) => window.__soroban.deleteStyle(id), styles[0].id);
assert.equal(deleteRes.ok, true, deleteRes.message);
styles = await page.evaluate(() => window.__soroban.listStyles());
assert.equal(styles.length, 0, "删除样式后列表应为空");

// 8. 重新保存一个样式用于落盘验证
await page.evaluate((name) => {
  const tab = [...document.querySelectorAll(".sheet-tab")].find((item) => item.textContent?.trim() === name);
  if (tab instanceof HTMLElement) tab.click();
}, sheetNames[0]);
await sleep(400);
await select(0, 0);
savedStyle = await page.evaluate(() => window.__soroban.saveStyle("落盘样式"));
assert.equal(savedStyle.ok, true, savedStyle.message);
styles = await page.evaluate(() => window.__soroban.listStyles());
assert.equal(styles.length, 1);

// 9. 导出 xlsx，解压断言 styles.xml 与自定义部件
const saveRes = await page.evaluate((p) => window.__soroban.savePath(p), saved);
assert.ok(saveRes.size > 1000, "导出文件过小");
await sleep(300);

const zip = await JSZip.loadAsync(fs.readFileSync(saved));
const stylesXml = await zip.file("xl/styles.xml")?.async("string");
assert.ok(stylesXml, "缺少 xl/styles.xml");
assert.ok(/<fonts[\s>]/.test(stylesXml), "styles.xml 缺少字体表");
assert.ok(/<fills[\s>]/.test(stylesXml), "styles.xml 缺少填充表");

const customXml = await zip.file("docProps/custom.xml")?.async("string");
assert.ok(customXml, "缺少 docProps/custom.xml");
const match = customXml.match(/name="SorobanData"[^>]*>\s*<vt:lpwstr>([^<]+)<\/vt:lpwstr>/);
assert.ok(match, "自定义部件缺少 SorobanData");
const metaJson = JSON.parse(Buffer.from(match[1], "base64").toString("utf8"));
assert.ok(Array.isArray(metaJson.styles), "元数据中 styles 字段缺失");
assert.equal(metaJson.styles.length, 1);
assert.equal(metaJson.styles[0].name, "落盘样式");
assert.equal(metaJson.styles[0].style.bold, true);
assert.equal(metaJson.styles[0].style.fill, "#ffe8d6");

// 10. 导入路径读回：样式库仍在
await page.evaluate((p) => window.__soroban.openPath(p), saved);
await waitReady();
styles = await page.evaluate(() => window.__soroban.listStyles());
assert.equal(styles.length, 1, "重开后样式库丢失");
assert.equal(styles[0].name, "落盘样式");
assert.equal(styles[0].style.numberFormat, "0.00");

assert.equal(errors.length, 0, `页面错误：${errors.join(" | ")}`);
console.log("PASS e2e-1.3：格式刷 + 命名样式库");
