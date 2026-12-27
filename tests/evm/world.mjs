// A local Arc-like chain with Circle's unmodified RefundProtocol, an unmodified Hyperlane Mailbox and ISM, and Tillback.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import { createPublicClient, createTestClient, createWalletClient, decodeErrorResult, defineChain, encodeFunctionData, http, keccak256, toHex } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { compile } from "../../scripts/compile.mjs";
import { checkpointHash, encodeEnvelope, encodeMessage, encodeRuling, metadata } from "../../scripts/hyperlane.mjs";
import { create, send } from "../../scripts/net.mjs";
import { HOUR, deployHyperlane, deployTillback } from "../../scripts/stack.mjs";

const MNEMONIC = "test test test test test test test test test test test junk";
export const account = (i) => mnemonicToAccount(MNEMONIC, { addressIndex: i });
export const USDC = 1_000_000n;
export const STAGE = ["None", "Answering", "Judging", "AppealOpen", "Replying", "JudgingAppeal", "RefundDue", "Kept", "Refunded", "Expired"];
export const OWED = 1, NOT_OWED = 2, UNCLEAR = 3;
export const POLICY = [
  "Digital guides are refunded within 14 days if the download does not open or a chapter is missing.",
  "No refund is given because a buyer changed their mind.",
].join("\n");
export const CLAUSE = "refunded within 14 days if the download does not open";
export const HOST = "status.shop.example";
export const LINK = `https://${HOST}/orders/1001`;
export const policy = (change = {}) => ({
  text: POLICY, hosts: `${HOST},docs.shop.example`, lock: 24 * HOUR, claimWindow: 12 * HOUR, answerWindow: HOUR, refundByDefault: false, since: 0n, ...change,
});

export async function chain(port, id = 5042002, { bin = process.env.ANVIL_BIN || "anvil", args = ["--chain-id", String(id)] } = {}) {
  const node = spawn(bin, ["--port", String(port), ...args, "--silent"], { stdio: "inherit" });
  node.on("error", (e) => console.error(`${bin} does not start: ${e.message}`));
  node.unref(); // a failed setup must end the test run and not hang it
  process.on("exit", () => node.kill());
  const transport = http(`http://127.0.0.1:${port}`, { retryCount: 0 });
  const def = defineChain({ id, name: "local", nativeCurrency: { name: "X", symbol: "X", decimals: 18 }, rpcUrls: { default: { http: [`http://127.0.0.1:${port}`] } } });
  const pub = createPublicClient({ chain: def, transport, pollingInterval: 20, cacheTime: 0 });
  for (let i = 0; ; i++) {
    try { await pub.getBlockNumber(); break; } catch (e) {
      if (i > 150) throw e;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  return { node, pub, test: createTestClient({ chain: def, mode: "anvil", transport }), wallet: (i) => createWalletClient({ account: account(i), chain: def, transport }) };
}

export async function start(port) {
  const { node, pub, test, wallet } = await chain(port);
  const [deployer, shop, buyer, buyer2, keeper, stranger] = [0, 1, 2, 3, 4, 5].map(wallet);
  // The mutation test points this at deliberately broken contracts.
  const built = { ...compile(), ...(process.env.MUTANT ? JSON.parse(fs.readFileSync(process.env.MUTANT, "utf8")) : {}) };
  const step = (_, run) => run();
  const validator = account(8);
  const outbox = account(7).address, court = account(6).address, tree = "0x667DE0814C8f9B8e25a10182933dD573A6C21bbE";
  const usdc = (await create(pub, deployer, built.token)).address;
  const hyp = await deployHyperlane({ pub, wallet: deployer, built, step, validators: [validator.address] });
  const at = await deployTillback({ pub, wallet: deployer, built, step, mailbox: hyp.mailbox, ism: hyp.ism, outbox, token: usdc });
  const c = {
    token: { address: usdc, abi: built.token.abi }, seat: { address: at.seat, abi: built.seat.abi },
    protocol: { address: at.protocol, abi: built.protocol.abi }, factory: { address: at.factory, abi: built.factory.abi },
    checkout: { address: at.checkout, abi: built.checkout.abi }, mailbox: { address: hyp.mailbox, abi: built.mailbox.abi },
  };
  const w = { node, pub, test, wallet, built, deployer, shop, buyer, buyer2, keeper, stranger, validator, outbox, court, tree, hyp, at, ...c };
  w.read = (k, functionName, args = []) => pub.readContract({ ...k, functionName, args });
  w.run = (who, k, functionName, args = []) => send(pub, who, { ...k, functionName, args });
  const errors = Object.values(built).flatMap((x) => x.abi).filter((x) => x.type === "error");
  const revertData = (e) => {
    for (let x = e, i = 0; x && i < 12; x = x.cause, i++) {
      for (const d of [x.raw, x.data?.data, x.data]) if (typeof d === "string" && /^0x[0-9a-f]{8}/i.test(d)) return d;
    }
  };
  w.refuses = (promise, name) => assert.rejects(promise, (e) => {
    let text = e.message;
    const data = revertData(e);
    try { if (data) text = `${decodeErrorResult({ abi: errors, data }).errorName} ${text}`; } catch { /* a plain revert text */ }
    assert.ok(text.includes(name), `expected ${name}, got ${text.slice(0, 400)} ${data ?? ""}`);
    return true;
  });
  w.now = async () => Number((await pub.getBlock()).timestamp);
  w.goto = async (t) => { await test.setNextBlockTimestamp({ timestamp: BigInt(t) }); await test.mine({ blocks: 1 }); };
  /** Sends a call in a block with exactly this time and says whether it succeeded. A simulated call would run later. */
  w.sendAt = async (t, who, k, functionName, args) => {
    const data = encodeFunctionData({ ...k, functionName, args });
    await test.setNextBlockTimestamp({ timestamp: BigInt(t) });
    const hash = await who.sendTransaction({ to: k.address, data, gas: 5_000_000n, maxFeePerGas: 50_000_000_000n, maxPriorityFeePerGas: 1n });
    const receipt = await pub.waitForTransactionReceipt({ hash });
    assert.equal((await pub.getBlock({ blockNumber: receipt.blockNumber })).timestamp, BigInt(t));
    return receipt.status === "success";
  };
  w.pass = async (s) => w.goto((await w.now()) + Number(s));
  w.balance = (a) => w.read(w.token, "balanceOf", [a]);
  w.fund = async (who, amount, spender) => {
    await w.run(deployer, w.token, "mint", [who.account.address, amount]);
    await w.run(who, w.token, "approve", [spender, amount]);
  };
  w.till = (address) => ({ address, abi: built.till.abi });
  w.open = async (change, who = shop, name = "Paper Lantern Guides") => {
    const { receipt } = await w.run(who, w.factory, "openTill", [name, policy(change)]);
    const n = await w.read(w.factory, "tillCount");
    const till = await w.read(w.factory, "tills", [n - 1n]);
    assert.equal(receipt.status, "success");
    return w.till(till);
  };
  let orders = 0;
  w.pay = async (till, amount = 10n * USDC, who = buyer, ref = `ORDER-${++orders}`, version) => {
    await w.fund(who, amount, w.checkout.address);
    const v = version ?? (await w.read(w.factory, "liveVersion", [till.address]));
    const id = await w.read(w.protocol, "nonce");
    await w.run(who, w.checkout, "pay", [till.address, v, amount, ref]);
    return { id, ref, amount, who };
  };
  w.claim = (p, { clause = CLAUSE, reason = "The file does not open.", links = LINK, who = p.who, ref = p.ref } = {}) =>
    w.run(who, w.seat, "openClaim", [p.id, ref, clause, reason, links]);
  w.answer = (p, text = "It opens for us.", links = "", who = shop) => w.run(who, w.seat, "answer", [p.id, text, links]);
  w.appeal = async (p, who, text = "The first ruling missed a line.", links = "") => {
    await w.fund(who, await w.read(w.seat, "bondFor", [p.amount]), w.seat.address);
    return w.run(who, w.seat, "appeal", [p.id, text, links]);
  };
  w.stage = async (p) => STAGE[Number(await w.read(w.seat, "stage", [p.id]))];
  w.caseOf = async (p) => (await w.read(w.seat, "getCase", [p.id]))[0];
  w.payment = async (id) => { const [to, amount, release, refundTo, withdrawn, refunded] = await w.read(w.protocol, "payments", [id]); return { to, amount, release, refundTo, withdrawn, refunded }; };

  let nonce = 0;
  /** A message as Hyperlane would carry it: signed by the validator, checked by the real ISM, delivered by the real Mailbox. */
  w.message = async ({ body, origin = 4221, sender = outbox, recipient = w.seat.address, signer = validator, root = keccak256(toHex("root")), index }) => {
    const m = encodeMessage({ nonce: ++nonce, origin, sender, destination: 5042002, recipient, body });
    const i = index ?? nonce;
    const signature = await signer.signMessage({ message: { raw: checkpointHash({ origin, tree, root, index: i, messageId: keccak256(m) }) } });
    return { message: m, meta: metadata({ tree, root, index: i, signatures: [signature] }) };
  };
  w.deliver = async (m, who = keeper) => w.run(who, w.mailbox, "process", [m.meta, m.message]);
  w.ruling = async (p, verdict, { round = 1, facts, source = court, version, chain: from } = {}) =>
    encodeEnvelope({ source, version, chain: from, payload: encodeRuling(p.id, round, verdict, facts ?? (await w.read(w.seat, "digest", [p.id, BigInt(round)]))) });
  w.rule = async (p, verdict, opts = {}) => w.deliver(await w.message({ body: await w.ruling(p, verdict, opts), ...opts.message }));
  w.skipped = (receipt) => receipt.logs.filter((l) => l.address.toLowerCase() === w.seat.address.toLowerCase()).length;
  await w.run(deployer, w.seat, "setCourt", [court]);
  return w;
}
