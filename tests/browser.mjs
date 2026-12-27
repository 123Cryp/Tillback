// Opens the finished page in a real browser against a local chain: layout at five widths in both themes, and the
// whole path of a buyer and a shop by clicking. Pictures go to build/shots.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { ROOT } from "../scripts/compile.mjs";
import { HOUR } from "../scripts/stack.mjs";
import { NOT_OWED, OWED, USDC, start } from "./evm/world.mjs";

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || "playwright");
const PORT = 8591, WEB = 8592, shots = path.join(ROOT, "build", "shots");
fs.mkdirSync(shots, { recursive: true });
const w = await start(PORT);
let deployed = null;
const server = http.createServer((q, r) => {
  const p = q.url.split("?")[0];
  if (p === "/") return r.setHeader("content-type", "text/html"), r.end(fs.readFileSync(path.join(ROOT, "index.html")));
  if (p === "/deployment.json" && deployed) return r.end(JSON.stringify(deployed));
  r.statusCode = 404;
  r.end();
}).listen(WEB);
const browser = await chromium.launch();
const url = `http://127.0.0.1:${WEB}/?rpc=http://127.0.0.1:${PORT}`;
const errors = [];
const open = async (width, scheme = "light") => {
  const page = await browser.newPage({ viewport: { width, height: 860 }, colorScheme: scheme });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/404/.test(m.text())) errors.push(m.text()); });
  await page.goto(url);
  return page;
};
const layout = async (page, name) => {
  const bad = await page.evaluate(() => {
    const out = [];
    if (document.documentElement.scrollWidth > innerWidth) out.push(`page is ${document.documentElement.scrollWidth} wide`);
    for (const e of document.querySelectorAll("button,summary,input,select,textarea,a.btn")) {
      const b = e.getBoundingClientRect();
      if (b.width && (b.height < 36 || b.width < 36)) out.push(`${e.tagName} ${e.textContent.slice(0, 20)} ${b.width}x${b.height}`);
      if (b.width && (b.right > innerWidth + 1 || b.left < -1)) out.push(`${e.textContent.slice(0, 20)} leaves the screen`);
    }
    return out;
  });
  assert.deepEqual(bad, [], name);
};
const TABS = ["home", "buy", "shop", "cases"];

// 1. Before any deployment the page explains itself and the policy check works.
{
  const page = await open(390);
  await page.waitForSelector("text=Not deployed yet");
  assert.match(await page.textContent("#verdict"), /point to a refund/);
  await page.click("text=I changed my mind");
  assert.match(await page.textContent("#verdict"), /point against a refund/);
  await page.fill("#ptext", "We may refund within a reasonable time.");
  assert.match(await page.textContent("#verdict"), /leaves this open/);
  for (const t of TABS) { await page.click(`nav [data-go=${t}]`); await layout(page, `empty ${t}`); }
  await page.close();
}

// 2. Real contract data.
deployed = { seat: w.seat.address, protocol: w.protocol.address, factory: w.factory.address, checkout: w.checkout.address, mailbox: w.mailbox.address, ism: w.hyp.ism, usdc: w.token.address, outbox: w.outbox, court: w.court, outboxBlock: "0" };
const till = await w.open({ lock: 2 * HOUR, claimWindow: HOUR });
const a = await w.pay(till, 12_500_000n), b = await w.pay(till, 40n * USDC), c = await w.pay(till, 3n * USDC, w.buyer2);
for (const p of [a, b]) { await w.claim(p); await w.answer(p); }
await w.rule(a, OWED);
await w.rule(b, NOT_OWED);
await w.claim(c);
for (const width of [320, 480, 720, 1024, 1440]) {
  for (const scheme of ["light", "dark"]) {
    const page = await open(width, scheme);
    await page.waitForSelector("text=Live on Arc Testnet");
    for (const t of TABS) {
      await page.click(`nav [data-go=${t}]`);
      await layout(page, `${t} ${width} ${scheme}`);
      if ([320, 1440].includes(width)) await page.screenshot({ path: path.join(shots, `${t}-${width}-${scheme}.png`), fullPage: width === 320 ? false : true });
    }
    await page.close();
  }
}

// 3. A buyer and a shop, by clicking.
const HD = (i) => { const k = w.wallet(i).account.getHdKey().privateKey; return `0x${Buffer.from(k).toString("hex")}`; };
const connect = async (page, key) => {
  await page.click("#wallet");
  await layout(page, "wallet");
  await page.click("text=Use a test key");
  await page.fill("#key", key);
  await page.click("#useKey");
};
const doneAndClose = async (page) => {
  await page.waitForSelector("text=Final. A block on Arc", { timeout: 30_000 }).catch(async () => { throw new Error(`stuck at: ${await page.textContent("dialog")} ${await page.textContent("#toast")}`); });
  await page.click("dialog [data-close]");
};
const buyer = await open(390);
await buyer.waitForSelector("text=Live on Arc Testnet");
await buyer.click("nav [data-go=buy]");
await w.run(w.deployer, w.token, "mint", [w.buyer.account.address, 9n * USDC]);
await connect(buyer, HD(2));
await buyer.waitForSelector("text=Order ORDER-1");
await buyer.click("text=Policy and payment");
await layout(buyer, "till dialog");
await buyer.screenshot({ path: path.join(shots, "pay-390.png") });
await buyer.fill("#amt", "2.5");
await buyer.fill("#ref", "CLICK-1");
await buyer.click("[data-pay]");
await buyer.click("#yes");
await buyer.waitForSelector("text=Order CLICK-1", { timeout: 30_000 });
await buyer.waitForSelector("text=Pay: done", { timeout: 30_000 });
await buyer.click("dialog [data-close]");
assert.equal(await w.read(w.token, "allowance", [w.buyer.account.address, w.checkout.address]), 0n, "no approval is left behind");
await buyer.click("[data-claim]");
await buyer.fill("#reason", "The guide doesn\u2019t open.");
await buyer.fill("#links", "https://evil.example/x");
await layout(buyer, "claim dialog");
await buyer.screenshot({ path: path.join(shots, "claim-390.png") });
await buyer.click("[data-sendclaim]");
await buyer.waitForSelector("text=not on an allowed host");
await buyer.click("dialog [data-close]");
await buyer.click("[data-claim]");
await buyer.fill("#reason", "The guide doesn\u2019t open.");
await buyer.click("[data-sendclaim]");
await doneAndClose(buyer);
const id = (await w.read(w.checkout, "ordersOfBuyer", [w.buyer.account.address, 0n, 1n]))[0];
assert.equal((await w.read(w.seat, "getCase", [id]))[3][0].text, "The guide doesn't open.");

const shop = await open(390, "dark");
await shop.waitForSelector("text=Live on Arc Testnet");
await shop.click("nav [data-go=shop]");
await connect(shop, HD(1));
await shop.waitForSelector("text=Waiting for your answer");
await layout(shop, "shop with a wallet");
await shop.screenshot({ path: path.join(shots, "shop-390-dark.png"), fullPage: true });
await shop.locator("section", { hasText: "Waiting for your answer" }).locator("[data-case]").first().click();
await shop.click("text=Answer the claim >> nth=0").catch(() => {});
await shop.click("[data-say=answer]");
await shop.fill("#reason", "It opens for us.");
await shop.click("[data-send=answer]");
await doneAndClose(shop);
await shop.click("#newTill");
await layout(shop, "policy form");
await shop.fill("#fname", "Second till");
await shop.fill("#ftext", "Damaged items are refunded in full within 30 days of the payment.");
await shop.click("[data-savepolicy]");
await shop.click("#yes");
await doneAndClose(shop);
assert.equal(await w.read(w.factory, "tillCount"), 2n);

await w.rule({ id }, OWED).catch(() => {});
await w.pass(HOUR / 2);
const anyone = await open(1024);
await anyone.waitForSelector("text=Live on Arc Testnet");
await anyone.click("nav [data-go=cases]");
await anyone.locator("article", { hasText: "Refund ready to pay" }).first().locator("[data-case]").click();
await anyone.waitForSelector("text=Delivered on Arc");
await layout(anyone, "case dialog");
await anyone.screenshot({ path: path.join(shots, "case-1024.png") });

// 4. An empty wallet is told so before it signs, and a refusal in a browser wallet is not an error of the contract.
await anyone.click("dialog [data-close]");
await anyone.click("#wallet");
await anyone.click("#session");
await anyone.locator("article", { hasText: "Refund ready to pay" }).first().locator("[data-case]").click();
await anyone.click("[data-execute]");
await anyone.waitForSelector("text=This wallet has no USDC");
await anyone.click("dialog [data-close]");
const wallet = await open(390);
await wallet.evaluate((address) => {
  window.net = 1;
  window.ethereum = { on() {}, request: async ({ method }) => {
    if (method === "eth_requestAccounts") return [address];
    if (method === "eth_chainId") return `0x${window.net.toString(16)}`;
    if (method === "wallet_switchEthereumChain") { window.net = 5042002; return null; }
    throw Object.assign(new Error("User rejected the request"), { code: 4001 });
  } };
}, w.stranger.account.address);
await wallet.waitForSelector("text=Live on Arc Testnet");
await wallet.click("#wallet");
await wallet.click("#injected");
await wallet.click("nav [data-go=cases]");
const pay = async () => { await wallet.locator("article", { hasText: "Refund ready to pay" }).first().locator("[data-case]").click(); await wallet.click("[data-execute]"); };
await pay();
await wallet.waitForSelector("text=Your wallet is on another network");
await wallet.click("#switch");
await pay();
await wallet.waitForSelector("text=You cancelled in the wallet");

assert.deepEqual(errors, []);
await browser.close();
server.close();
w.node.kill();
console.log("page: layout and clicks passed");
process.exit(0);
