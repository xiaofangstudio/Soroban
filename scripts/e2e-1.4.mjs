import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import JSZip from "jszip";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "review-1.4");
const saved = path.join(out, "M14-名称管理器.xlsx");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const cdp = process.env.SOROBAN_CDP || "9445";

fs.mkdirSync(out, { recursive: true });

const browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${cdp}`, defaultViewport: null });
const pages = await browser.pages();
const page = pages.find((p) => p.url().includes("1421") || p.url().includes("tauri")) || pages[0];
if (!page) throw new Error("找不到 Soroban 窗口页面");

let errors = [];
await page.waitForFunction(() => window.__soroban && typeof window.__soroban.back === "function", { timeout: 15000 });
page.on("console", (m) => {
  if (m.type() === "error" && !m.text().startsWith("Failed to load resource")) errors.push(m.text());
});
page.on("pageerror", (e) => errors.push(e.stack || String(e)));

const waitReady = async () => {
  await page.waitForSelector(".sheet-tab", { timeout: 60000 });
  await page.waitForFunction(() => !document.querySelector(".sheet-loading"), { timeout: 30000 });
  await sleep(800);
};

const cellInSheet = async (sheetName, row, col) => {
  const snap = await page.evaluate(() => window.__soroban.getSnapshot());
  const sheetId = snap.sheetOrder.find((id) => snap.sheets[id].name === sheetName);
  const sheet = snap.sheets[sheetId ?? snap.sheetOrder[0]];
  return sheet.cellData?.[row]?.[col] ?? null;
};

const setCell = async (row, col, text) => {
  await page.evaluate(([r, c, t]) => window.__soroban.setCell(r, c, t), [row, col, text]);
  await sleep(420);
};

const switchSheet = async (name) => {
  await page.evaluate((n) => {
    const tab = [...document.querySelectorAll(".sheet-tab")].find((item) => item.textContent?.trim() === n);
    if (tab instanceof HTMLElement) tab.click();
  }, name);
  await sleep(400);
};

// 0. 新建空白文档
await page.evaluate(() => window.__soroban.back());
await page.waitForFunction(() => window.__soroban.getState().screen === "welcome", { timeout: 10000 });
await page.evaluate(() => {
  for (const key of Object.keys(localStorage)) if (key.startsWith("soroban:")) localStorage.removeItem(key);
});
await page.evaluate(() => window.__soroban.newDoc());
await waitReady();

const sheetNames0 = await page.evaluate(() => window.__soroban.sheetNames());
const sheet1 = sheetNames0[0];

// 1. 准备数据：A1=10 A2=20 A3=30
await setCell(0, 0, "10");
await setCell(1, 0, "20");
await setCell(2, 0, "30");

// 2. 定义区域名「销售额」= A1:A3
let dn = await page.evaluate(([n, r]) => window.__soroban.saveDefinedName(n, r), ["销售额", "A1:A3"]);
assert.equal(dn.ok, true, dn.message);
let names = await page.evaluate(() => window.__soroban.listDefinedNames());
assert.equal(names.length, 1);
assert.equal(names[0].name, "销售额");
assert.equal(names[0].formulaOrRefString, "A1:A3");

// 3. 公式求值：=SUM(销售额) = 60
await setCell(0, 2, "=SUM(销售额)");
let c1 = await cellInSheet(sheet1, 0, 2);
assert.equal(c1.f, "=SUM(销售额)");
assert.equal(c1.v, 60, `=SUM(销售额) 求值错误：${JSON.stringify(c1)}`);

// 单单元格名称「单价」= A1（10），=单价*2 = 20
dn = await page.evaluate(([n, r]) => window.__soroban.saveDefinedName(n, r), ["单价", "A1"]);
assert.equal(dn.ok, true, dn.message);
await setCell(1, 2, "=单价*2");
let c2 = await cellInSheet(sheet1, 1, 2);
assert.equal(c2.v, 20, `=单价*2 求值错误：${JSON.stringify(c2)}`);

// 4. 跨 sheet 名称
await page.evaluate(() => window.__soroban.addSheet());
await sleep(500);
const sheetNames = await page.evaluate(() => window.__soroban.sheetNames());
const sheet2 = sheetNames[1];
await setCell(0, 0, "100");
await switchSheet(sheet1);
dn = await page.evaluate(([n, r]) => window.__soroban.saveDefinedName(n, r), ["跨表", `${sheet2}!A1`]);
assert.equal(dn.ok, true, dn.message);
await setCell(2, 2, "=跨表*1");
let c3 = await cellInSheet(sheet1, 2, 2);
assert.equal(c3.v, 100, `跨表名称求值错误：${JSON.stringify(c3)}`);

// 5. 重命名「单价」→「单价2」，原公式仍正确
const priceId = (await page.evaluate(() => window.__soroban.listDefinedNames())).find((i) => i.name === "单价").id;
const renameRes = await page.evaluate(([id, n]) => window.__soroban.renameDefinedName(id, n), [priceId, "单价2"]);
assert.equal(renameRes.ok, true, renameRes.message);
await sleep(300);
names = await page.evaluate(() => window.__soroban.listDefinedNames());
assert.ok(names.some((i) => i.name === "单价2"), "重命名后列表未更新");
c2 = await cellInSheet(sheet1, 1, 2);
assert.equal(c2.v, 20, `重命名后公式结果未保持：${JSON.stringify(c2)}`);

// 6. 删除「跨表」：引用公式结果须为可解释错误（#NAME?）
const crossId = names.find((i) => i.name === "跨表").id;
const delRes = await page.evaluate((id) => window.__soroban.deleteDefinedName(id), crossId);
assert.equal(delRes.ok, true, delRes.message);
await sleep(300);
c3 = await cellInSheet(sheet1, 2, 2);
const c3text = String(c3?.v ?? "");
assert.ok(/#NAME|NAME\?|错误|#REF/.test(c3text), `删除名称后公式未给出可解释错误：${JSON.stringify(c3)}`);

// 7. 非法名称逐个拦截（确认前拦截，带理由文案）
const illegal = [
  ["A1", "A1"],
  ["1销售额", "A1:A3"],
  ["销售 额", "A1:A3"],
  ["销售额-1", "A1:A3"],
  ["销售额", "A1:A3"],
];
for (const [n, r] of illegal) {
  const res = await page.evaluate(([name, ref]) => window.__soroban.saveDefinedName(name, ref), [n, r]);
  assert.equal(res.ok, false, `非法名称「${n}」未被拦截`);
  assert.ok(res.message && res.message.length > 0, `非法名称「${n}」缺少理由文案`);
}
// 非法引用
const badRef = await page.evaluate(([n, r]) => window.__soroban.saveDefinedName(n, r), ["合法名", "A1:B"]);
assert.equal(badRef.ok, false, "非法引用未被拦截");

// 8. 导出 xlsx，解压断言 workbook.xml <definedNames>
const saveRes = await page.evaluate((p) => window.__soroban.savePath(p), saved);
assert.ok(saveRes.size > 1000, "导出文件过小");
await sleep(300);

const zip = await JSZip.loadAsync(fs.readFileSync(saved));
const wbXml = await zip.file("xl/workbook.xml")?.async("string");
assert.ok(wbXml, "缺少 xl/workbook.xml");
const dnBlock = wbXml.match(/<definedNames[^>]*>([\s\S]*?)<\/definedNames>/);
assert.ok(dnBlock, "workbook.xml 缺少 <definedNames>");
const dnTags = [...dnBlock[1].matchAll(/<definedName([^>]*)>([\s\S]*?)<\/definedName>/g)];
assert.ok(dnTags.length >= 2, `definedNames 条目数不足：${dnTags.length}`);
const xmlNames = dnTags.map((t) => ({
  name: t[1].match(/name="([^"]*)"/)?.[1],
  ref: t[2],
  scoped: /localSheetId=/.test(t[1]),
}));
assert.ok(xmlNames.some((i) => i.name === "销售额" && i.ref === "A1:A3" && !i.scoped), `区域名未落盘：${JSON.stringify(xmlNames)}`);
assert.ok(xmlNames.some((i) => i.name === "单价2" && i.ref === "A1"), `单格名未落盘：${JSON.stringify(xmlNames)}`);

// 9. 导入回读：名称与引用仍在，公式仍可求值
await page.evaluate((p) => window.__soroban.openPath(p), saved);
await waitReady();
names = await page.evaluate(() => window.__soroban.listDefinedNames());
assert.ok(names.length >= 2, `重开后名称丢失：${names.length}`);
assert.ok(names.some((i) => i.name === "销售额" && i.formulaOrRefString === "A1:A3"), "回读区域名不符");
assert.ok(names.some((i) => i.name === "单价2" && i.formulaOrRefString === "A1"), "回读单格名不符");
const reopenC1 = await cellInSheet(sheet1, 0, 2);
assert.equal(reopenC1.v, 60, `回读后 =SUM(销售额) 求值错误：${JSON.stringify(reopenC1)}`);

assert.equal(errors.length, 0, `页面错误：${errors.join(" | ")}`);
console.log("PASS e2e-1.4：名称管理器 definedNames");
