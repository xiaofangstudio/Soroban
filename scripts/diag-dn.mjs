import puppeteer from "puppeteer-core";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cdp = process.env.SOROBAN_CDP || "9445";
const browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${cdp}`, defaultViewport: null });
const pages = await browser.pages();
const page = pages.find((p) => p.url().includes("1421") || p.url().includes("tauri")) || pages[0];
await page.evaluate(() => window.__soroban.back());
await page.waitForFunction(() => window.__soroban.getState().screen === "welcome", { timeout: 10000 });
await page.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith("soroban:")) localStorage.removeItem(k); });
await page.evaluate(() => window.__soroban.newDoc());
await page.waitForSelector(".sheet-tab", { timeout: 60000 });
await page.waitForFunction(() => !document.querySelector(".sheet-loading"), { timeout: 30000 });
await sleep(800);

const setCell = async (r, c, t) => { await page.evaluate(([r, c, t]) => window.__soroban.setCell(r, c, t), [r, c, t]); await sleep(400); };
await setCell(0, 0, "10"); await setCell(1, 0, "20"); await setCell(2, 0, "30");

const res = await page.evaluate(([n, r]) => window.__soroban.saveDefinedName(n, r), ["销售额", "A1:A3"]);
console.log("saveDefinedName:", JSON.stringify(res));
await sleep(300);
console.log("debugDn:", JSON.stringify(await page.evaluate(() => window.__soroban.debugDn())));

await setCell(0, 2, "=SUM(销售额)");
const cell = await page.evaluate(() => { const s = window.__soroban.getSnapshot(); const sh = s.sheets[s.sheetOrder[0]]; return sh.cellData?.[0]?.[2]; });
console.log("C1:", JSON.stringify(cell));

// ASCII name probe
const res2 = await page.evaluate(([n, r]) => window.__soroban.saveDefinedName(n, r), ["Qty", "A1"]);
console.log("save Qty:", JSON.stringify(res2));
await sleep(300);
console.log("debugDn2:", JSON.stringify(await page.evaluate(() => window.__soroban.debugDn())));
await setCell(1, 2, "=Qty*2");
const cell2 = await page.evaluate(() => { const s = window.__soroban.getSnapshot(); const sh = s.sheets[s.sheetOrder[0]]; return sh.cellData?.[1]?.[2]; });
console.log("C2:", JSON.stringify(cell2));
