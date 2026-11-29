import puppeteer from "puppeteer-core";
import path from "node:path";

const out = path.resolve("review-features");
const browser = await puppeteer.launch({
  executablePath: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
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
await new Promise((r) => setTimeout(r, 1200));
const tabs = await page.evaluate(() => [...document.querySelectorAll(".ribbon-tabs button")].map((node) => node.textContent?.trim()));
console.log("tabs", tabs.join(" / "), "header", await page.evaluate(() => Math.round(document.querySelector(".topbar")?.getBoundingClientRect().height || 0) + Math.round(document.querySelector(".ribbon-tabs")?.getBoundingClientRect().height || 0) + Math.round(document.querySelector(".sheet-ribbon")?.getBoundingClientRect().height || 0)));
for (const tab of tabs) {
  await page.evaluate((name) => {
    const button = [...document.querySelectorAll(".ribbon-tabs button")].find((node) => node.textContent?.trim() === name);
    button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  }, tab);
  await new Promise((r) => setTimeout(r, 300));
  console.log(tab, "groups", await page.evaluate(() => document.querySelectorAll(".sheet-ribbon .rb-group").length), "scroll", await page.evaluate(() => (document.querySelector(".sheet-ribbon")?.scrollWidth || 0) + "/" + (document.querySelector(".sheet-ribbon")?.clientWidth || 0)));
  await page.screenshot({ path: path.join(out, `soroban-1.2-${tab}.png`) });
}
await page.setViewport({ width: 900, height: 760, deviceScaleFactor: 1 });
await page.evaluate(() => {
  const button = [...document.querySelectorAll(".ribbon-tabs button")].find((node) => node.textContent?.trim() === "开始");
  button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
});
await new Promise((r) => setTimeout(r, 500));
console.log("900 width", await page.evaluate(() => [document.body.scrollWidth, window.innerWidth]));
await page.screenshot({ path: path.join(out, "soroban-1.2-900.png") });
await browser.close();
