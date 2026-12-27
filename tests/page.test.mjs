// The page's own encoder, ABIs, policy check and links, tested from the finished index.html.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { abi } from "genlayer-js";
import { bytesToHex, hexToBytes, toRlp } from "viem";
import { ROOT } from "../scripts/compile.mjs";
import { pageAbis } from "../scripts/page.mjs";

const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const cut = (from, to) => html.slice(html.indexOf(from), html.indexOf(to, html.indexOf(from)));
const app = cut("<!-- app -->", "<!-- /app -->");

test("court reads are encoded and decoded as the current SDK does it", () => {
  const { glEncode, glText, glCall } = new Function("CW", `${cut("function glEncode", "async function courtRead")} return { glEncode, glText, glCall }`)({ hexToBytes });
  for (const [method, args] of [["list_rulings", [0, 50]], ["get_ruling", [2n ** 200n, 1]], ["get_ruling", [0n, 2]], ["get_page", [300]], ["get_config", []]]) {
    const mine = new Uint8Array(glEncode(glCall(method, args)));
    const theirs = abi.calldata.encode(abi.calldata.makeCalldataObject(method, args, undefined));
    assert.deepEqual([...mine], [...theirs]);
    assert.equal(toRlp([bytesToHex(mine), "0x00"]), abi.transactions.serialize([theirs, false]));
  }
  const text = JSON.stringify({ quote: "x".repeat(4000) });
  assert.equal(glText(bytesToHex(abi.calldata.encode(text))), text);
});

test("the ABIs in the page are the ones of the compiled contracts, and web/ is built into the page", () => {
  assert.equal(cut("const ABI=", ";</script>\n<!-- /abi -->").slice("const ABI=".length), JSON.stringify(pageAbis()));
  for (const f of ["app.js", "policy.js"]) assert.ok(html.includes(fs.readFileSync(path.join(ROOT, "web", f), "utf8").trim()), `run npm run page: ${f}`);
});

test("no link and no stored setting can choose a contract", () => {
  const uses = [...app.matchAll(/Q\.get\(([^)]*)\)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(uses)], ['"rpc"']);
  assert.deepEqual([...new Set([...app.matchAll(/store\.get\(([^)]*)\)/g)].map((m) => m[1]))], ['"theme"']);
  assert.ok(app.includes('["127.0.0.1","localhost"].includes(location.hostname)'));
});

test("approvals are exact and decimals are read from the token", () => {
  assert.ok(!/maxUint|2n\*\*256n|f{64}/i.test(app));
  assert.ok(app.includes('read("token","decimals"'));
});

test("nothing is loaded from another host, and there is no filler", () => {
  assert.ok(!/<(script|link|img|iframe)[^>]+(src|href)="https?:/i.test(html));
  assert.ok(!/@import|fonts\.googleapis/.test(html));
  const own = html.replace(/<!-- lib -->[\s\S]*<!-- \/abi -->/, "");
  assert.ok(!/lorem|TODO/i.test(own));
});

const PolicyCheck = new Function(`${fs.readFileSync(path.join(ROOT, "web", "policy.js"), "utf8")} return PolicyCheck`)();
test("the policy check separates clear rules from open wording", () => {
  const v = (text, s) => PolicyCheck.check(text, s).verdict;
  const guide = "A guide is refunded in full within 14 days if the download does not open. No refund is given because a buyer changed their mind.";
  assert.equal(v(guide, { days: 5, reason: "broken", proof: true }), "yes");
  assert.equal(v(guide, { days: 14, reason: "broken", proof: true }), "yes");
  assert.equal(v(guide, { days: 15, reason: "broken", proof: true }), "no");
  assert.equal(v(guide, { days: 1, reason: "mind", proof: true }), "no");
  assert.equal(v(guide, { days: 1, reason: "broken", proof: false }), "ask");
  assert.equal(v(guide, { days: 1, reason: "twice", proof: true }), "ask");
  assert.equal(v("We may refund a broken item within a reasonable time.", { days: 1, reason: "broken", proof: true }), "ask");
  assert.equal(v("Broken items are refunded within 7 days. Refund claims are accepted for 30 days.", { days: 20, reason: "broken", proof: true }), "ask");
  assert.equal(v("All sales are final.", { days: 1, reason: "broken", proof: true }), "no");
  assert.equal(v("Broken items are refunded within two weeks. A photo is required.", { days: 3, reason: "broken", proof: false }), "no");
  assert.equal(v("Unwanted items can be returned for a refund within 30 days. The refund is paid within 5 days.", { days: 20, reason: "mind", proof: true }), "yes");
  assert.equal(v("  \n", {}), "empty");
  assert.ok(PolicyCheck.check("We may refund at our discretion.", {}).vague.length >= 1);
});
