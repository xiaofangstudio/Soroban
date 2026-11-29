import puppeteer from "puppeteer-core";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cdp = process.env.SOROBAN_CDP || "9445";
const log = (...a) => console.log("[probe]", ...a);
const browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${cdp}`, defaultViewport: null });
const pages = await browser.pages();
const page = pages[0];
log("url", page.url());
await page.waitForFunction(() => window.__soroban, { timeout: 15000 });
log("state", await page.evaluate(() => window.__soroban.getState().screen));

await page.evaluate(() => window.__soroban.back());
await sleep(800);
await page.waitForFunction(() => window.__soroban.getState().screen === "welcome", { timeout: 10000 });
await page.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith("soroban:")) localStorage.removeItem(k); });
await page.evaluate(() => window.__soroban.newDoc());
await page.waitForSelector(".sheet-tab", { timeout: 60000 });
await sleep(1200);

const sheetNames = await page.evaluate(() => window.__soroban.sheetNames());
log("sheets", JSON.stringify(sheetNames));

const setCell = async (r, c, t) => { await page.evaluate(([r, c, t]) => window.__soroban.setCell(r, c, t), [r, c, t]); await sleep(500); };
await setCell(0, 0, "10"); await setCell(1, 0, "20"); await setCell(2, 0, "30");

const sn = sheetNames[0];
const ref = `${sn}!$A$1:$A$3`;
const res = await page.evaluate(([n, r]) => window.__soroban.saveDefinedName(n, r), ["Xing", ref]);
log("save Xing:", JSON.stringify(res));
await sleep(400);
log("debugDn:", JSON.stringify(await page.evaluate(() => window.__soroban.debugDn())));
await setCell(0, 2, "=SUM(Xing)");
log("lexer SUM(Xing):", JSON.stringify(await page.evaluate(() => window.__soroban.debugLexer("=SUM(Xing)"))));
const c1 = await page.evaluate(() => { const s = window.__soroban.getSnapshot(); const sh = s.sheets[s.sheetOrder[0]]; return sh.cellData?.[0]?.[2]; });
log("C1 SUM(Xing):", JSON.stringify(c1));

const res2 = await page.evaluate(([n, r]) => window.__soroban.saveDefinedName(n, r), ["Qty", "A1"]);
log("save Qty:", JSON.stringify(res2));
await sleep(400);
await setCell(1, 3, "=A1*2");
const c2b = await page.evaluate(() => { const s = window.__soroban.getSnapshot(); const sh = s.sheets[s.sheetOrder[0]]; return sh.cellData?.[1]?.[3]; });
log("D2 A1*2:", JSON.stringify(c2b));
await setCell(0, 3, "=SUM(A1:A3)");
const c1b = await page.evaluate(() => { const s = window.__soroban.getSnapshot(); const sh = s.sheets[s.sheetOrder[0]]; return sh.cellData?.[0]?.[3]; });
log("D1 SUM(A1:A3):", JSON.stringify(c1b));
