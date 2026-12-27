// The whole path on two local chains: the real court file, the real outbox and Mailbox on a GenLayer-like chain, signed
// checkpoints, the real ISM and Mailbox on an Arc-like chain, the real keeper and the steps of the live proof.
// Not covered here: GenVM itself, Hyperlane's validator and its storage, and Arc's own USDC.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { after, before, test } from "node:test";
import { decodeEventLog, encodeFunctionData, keccak256, toHex, zeroAddress } from "viem";
import { Keeper } from "../../keeper/index.mjs";
import { ROOT } from "../../scripts/compile.mjs";
import { DISPATCH_ABI, checkpointHash, checkpointUrl, decodeMessage, encodeMessage, readCheckpoint } from "../../scripts/hyperlane.mjs";
import { create, same, send } from "../../scripts/net.mjs";
import { AMOUNT, EVIDENCE, prove } from "../../scripts/proof.mjs";
import { isDelivered, outgoing, relay } from "../../scripts/relay.mjs";
import { HOUR } from "../../scripts/stack.mjs";
import { CLAUSE, LINK, UNCLEAR, USDC, account, chain, start } from "./world.mjs";

let w, g, glx;
const COVERED = "refunded in full within 14 days if the download does not open";
const MODEL = {
  "does not open for any buyer": ["OWED", COVERED, "does not open for any buyer"],
  "does not open on phones": ["OWED", COVERED, "The download of this guide does not open on phones"],
  "I changed my mind": ["NOT_OWED", "No refund is given because a buyer changed their mind", "I changed my mind about the trip"],
  "error 500": ["OWED", CLAUSE, "the download fails with error 500"],
};
const page = (f) => execFileSync("cat", [path.join(ROOT, "evidence", f)], { encoding: "utf8" });

/** The court of a local run: the real Python file, and an account in the place of its ghost contract. */
function localCourt(opts = {}) {
  const rulings = new Map();
  const ghost = glx.wallet(6);
  const out = { rulings, decided: 0, resent: 0, held: false, pages: { [LINK]: "Order 1001: the download fails with error 500.", [`${EVIDENCE}/order-silent.txt`]: page("order-silent.txt") }, ...opts };
  const publish = async ([destination, recipient, payload, refundTo]) => {
    if (out.held) return null;
    const { hash } = await send(glx.pub, ghost, { ...g.outbox, functionName: "publish", args: [destination, recipient, payload, refundTo] });
    return hash;
  };
  out.ruling = async (id, round) => rulings.get(`${id}:${round}`)?.ruling ?? null;
  out.looks = async () => ({ done: 0, last: 0 });
  out.decide = async (id) => {
    out.decided++;
    const calldata = encodeFunctionData({ ...w.seat, functionName: "brief", args: [id] });
    const { data } = await w.pub.call({ to: w.seat.address, data: calldata });
    // Saved pages live in the court. The local stand-in starts empty, so the link is read live instead.
    const job = { payment_id: String(id), outbox: g.outbox.address, seat: w.seat.address, calldata, brief: data, pages: out.pages, model: MODEL };
    const r = JSON.parse(execFileSync("python3", [path.join(ROOT, "tests", "run_court.py")], { input: JSON.stringify(job), encoding: "utf8" }));
    if (r.error) throw new Error(r.error);
    rulings.set(`${id}:${r.ruling.round}`, r);
    await publish(r.sent);
    return keccak256(toHex(`decide ${id}`));
  };
  out.resend = async (id, round) => { out.resent++; await publish(rulings.get(`${id}:${round}`).sent); return "0x"; };
  return out;
}

const checkpoint = async ({ m }) => {
  const receipt = await glx.pub.getTransactionReceipt({ hash: m.tx });
  let index;
  for (const l of receipt.logs.filter((x) => same(x.address, g.hook))) {
    const e = decodeEventLog({ abi: DISPATCH_ABI, data: l.data, topics: l.topics });
    if (e.args.messageId === m.id) index = e.args.index;
  }
  const root = keccak256(toHex("root"));
  const serialized_signature = await w.validator.signMessage({ message: { raw: checkpointHash({ origin: 4221, tree: g.hook, root, index, messageId: m.id }) } });
  return { value: { checkpoint: { merkle_tree_hook_address: g.hook, mailbox_domain: 4221, root, index }, message_id: m.id }, serialized_signature };
};

function keeperFor(court, options = {}, state = {}) {
  return new Keeper({
    arc: w.pub, seat: w.seat, checkout: w.checkout, protocol: w.protocol, court, state,
    outgoing: () => outgoing({ gl: glx.pub, outbox: g.outbox.address, seat: w.seat.address, court: w.court, fromBlock: 0n, mailbox: g.mailbox }),
    delivered: (id) => isDelivered(w.pub, w.mailbox, id),
    relay: (m) => relay({ gl: glx.pub, arc: w.pub, wallet: w.keeper, mailbox: w.mailbox, m, checkpoint, tree: g.hook, validator: w.validator.address }),
    send: async (r) => (await send(w.pub, w.keeper, r)).hash, ...options,
  });
}

before(async () => {
  // The origin chain comes first: the seat pins the outbox address.
  glx = await chain(8561, 4221);
  w = await start(8562);
  const d = glx.wallet(0), b = w.built;
  const mailbox = (await create(glx.pub, d, b.mailbox, [4221])).address;
  const outbox = (await create(glx.pub, d, b.outbox, [mailbox])).address;
  const hook = (await create(glx.pub, d, b.merkleHook, [mailbox])).address;
  g = { mailbox, hook, outbox: { address: outbox, abi: b.outbox.abi } };
  // Same steps as the deployment, now with the outbox that exists.
  const { deployTillback } = await import("../../scripts/stack.mjs");
  const at = await deployTillback({ pub: w.pub, wallet: w.deployer, built: b, step: (_, run) => run(), mailbox: w.hyp.mailbox, ism: w.hyp.ism, outbox, token: w.token.address });
  for (const k of ["seat", "protocol", "factory", "checkout"]) w[k].address = at[k];
  await w.run(w.deployer, w.seat, "setCourt", [w.court]);
});
after(() => { w?.node.kill(); glx?.node.kill(); });

test("a message that the Mailbox does not take is kept by the outbox and can be sent by anyone later", async () => {
  // The origin Mailbox has no hooks yet, so a dispatch fails, as it would if the attached value were too small.
  const ghost = glx.wallet(6), pub = glx.pub;
  const args = [5042002, w.seat.address, "0x1234", ghost.account.address];
  const { hash } = await send(pub, ghost, { ...g.outbox, functionName: "publish", args });
  assert.equal((await pub.getTransactionReceipt({ hash })).logs.length, 1);
  await send(pub, glx.wallet(0), { address: g.mailbox, abi: w.built.mailbox.abi, functionName: "initialize", args: [glx.wallet(0).account.address, w.hyp.ism, g.hook, g.hook].map((a, i) => (i === 1 ? g.hook : a)) });
  await send(pub, glx.wallet(3), { ...g.outbox, functionName: "relay", args: [1n] });
  const all = await pub.getLogs({ address: g.mailbox, event: DISPATCH_ABI[0], fromBlock: 0n });
  assert.equal(all.length, 1);
});

test("the keeper decides, delivers and pays, and does nothing twice", async () => {
  const t = await w.open();
  const p = await w.pay(t);
  await w.claim(p);
  await w.answer(p);
  const court = localCourt(), k = keeperFor(court);
  assert.deepEqual((await k.pass()).map((x) => x.kind), ["decide"]);
  assert.deepEqual((await k.pass()).map((x) => x.kind), ["deliver"]);
  assert.equal(await w.stage(p), "AppealOpen");
  assert.deepEqual(await k.pass(), []);
  await w.pass(HOUR / 2);
  assert.deepEqual((await k.pass()).map((x) => x.kind), ["refund"]);
  assert.deepEqual(await k.pass(), []);
  assert.equal(await w.stage(p), "Refunded");
  assert.equal(court.decided, 1);
});

test("a message that never left is sent again after a while, at most twice", async () => {
  const t = await w.open();
  const p = await w.pay(t);
  await w.claim(p);
  await w.answer(p);
  const court = localCourt({ held: true }), k = keeperFor(court);
  await k.pass();
  assert.deepEqual(await k.pass(), []);
  for (let i = 0; i < 2; i++) { await w.pass(91 * 60); await k.pass(); }
  assert.equal(court.resent, 2);
  await w.goto((await w.caseOf(p)).deadline - 60n);
  await k.pass();
  assert.equal(court.resent, 2);
});

test("strangers cannot drain the keeper: a budget per run and per shop, bigger payments first", async () => {
  const spam = await w.open({}, w.stranger, "Spam shop"), real = await w.open();
  const claims = [];
  for (let i = 0; i < 5; i++) { const p = await w.pay(spam, 100_000n, w.stranger); await w.claim(p); await w.answer(p, "x", "", w.stranger); claims.push(p); }
  const p = await w.pay(real, 20n * USDC);
  await w.claim(p);
  await w.answer(p);
  const court = localCourt(), k = keeperFor(court, { maxDecisions: 3 });
  const done = (await k.pass()).filter((x) => x.kind === "decide");
  assert.equal(done.length, 3);
  assert.equal(done[0].id, p.id);
  const free = keeperFor(localCourt(), { maxDecisions: 50 });
  assert.equal((await free.pass()).filter((x) => x.kind === "decide").length, 3, "one shop gets at most three rulings in a run");
});

test("messages of other senders through the open outbox are not carried", async () => {
  const before = (await keeperFor(localCourt()).outgoing()).length;
  const body = encodeFunctionData({ ...w.seat, functionName: "brief", args: [1n] });
  await send(glx.pub, glx.wallet(3), { ...g.outbox, functionName: "publish", args: [5042002, w.seat.address, body, w.court] });
  await send(glx.pub, glx.wallet(3), { ...g.outbox, functionName: "publish", args: [5042002, w.seat.address, `0x${"00".repeat(128)}`, w.court] });
  assert.equal((await keeperFor(localCourt()).outgoing()).length, before);
});

test("a blocked refund does not stop the other work of the keeper", async () => {
  const t = await w.open();
  const p = await w.pay(t), q = await w.pay(t, USDC, w.buyer2);
  for (const x of [p, q]) { await w.claim(x); await w.answer(x); }
  const k = keeperFor(localCourt());
  await k.pass();
  await k.pass();
  await w.pass(HOUR / 2);
  await w.run(w.deployer, w.token, "setBlocked", [w.buyer.account.address, true]);
  const done = await k.pass(); // earlier tests left other refunds behind; they are paid here too
  const mine = (list) => list.filter((x) => x.kind === "refund" && [p.id, q.id].includes(x.id)).map((x) => x.id);
  assert.deepEqual(mine(done), [q.id]);
  assert.deepEqual(mine(await k.pass()), []);
  await w.run(w.deployer, w.token, "setBlocked", [w.buyer.account.address, false]);
  await w.pass(86401);
  assert.deepEqual(mine(await k.pass()), [p.id]);
});

test("the seat accepts an unclear ruling from the court and follows the default", async () => {
  const t = await w.open({ refundByDefault: true });
  const p = await w.pay(t);
  await w.claim(p, { links: "", reason: "It is somehow not what I expected." });
  await w.answer(p, "We disagree.");
  const k = keeperFor(localCourt());
  await k.pass();
  await k.pass();
  assert.equal((await w.caseOf(p)).verdict, UNCLEAR);
  await w.pass(HOUR / 2);
  assert.equal(await w.stage(p), "RefundDue");
});

test("the steps of the live proof, stopped after every single step and started again", async () => {
  const court = localCourt({ pages: { [`${EVIDENCE}/order-owed.txt`]: page("order-owed.txt"), [`${EVIDENCE}/order-silent.txt`]: page("order-silent.txt") } });
  const keeper = keeperFor(court);
  const failing = async (who, request, name) => { await w.refuses(send(w.pub, who, request), name); return { tx: keccak256(toHex(name)) }; };
  await w.run(w.deployer, w.token, "mint", [w.buyer.account.address, 10n * USDC]);
  const net = {
    arc: w.pub, seat: w.seat, factory: w.factory, checkout: w.checkout, protocol: w.protocol, token: w.token, tillAbi: w.built.till.abi,
    shop: w.shop, buyer: w.buyer, ruling: court.ruling, sendFailing: failing, fund: async () => "0x00",
    send: async (who, r) => (await send(w.pub, who, r)).hash,
    // The stand-in court of this test holds no saved pages, so the link number points at none and the page is not read.
    savePage: async () => ({ number: 1, chain: "genlayer", tx: "0x00" }),
  };
  // Saved pages are tested in the court tests. Here the claim cites the page live.
  const real = net.send;
  net.send = (who, r) => real(who, r.functionName === "openClaim" ? { ...r, args: r.args.map((a) => (typeof a === "string" ? a.replace(/#1$/, "") : a)) } : r);
  let saved = "{}", runs = 0, proof;
  for (;;) {
    proof = JSON.parse(saved);
    const before = Object.keys(proof.steps ?? {}).length;
    try {
      await prove(net, proof, {
        keeper, waitUntil: async (t) => { if ((await w.now()) < t) await w.goto(t); }, pause: () => w.pass(300),
        save: (p) => { saved = JSON.stringify(p); if (Object.keys(p.steps).length > before && !p.finishedAt) throw new Error("STOPPED"); },
      });
      break;
    } catch (e) {
      if (e.message !== "STOPPED") throw e;
      assert.ok(++runs < 80);
    }
  }
  assert.ok(runs > 15, `${runs} restarts`);
  assert.deepEqual(proof.stages, { owed: "Refunded", unfounded: "Kept", silent: "Refunded" });
  assert.equal(proof.steps.balances.tillBalance, String(AMOUNT));
  for (const name of ["late.claim", "doubleRefund", "owed.deliver1", "owed.dispatch1", "silent.refund", "unfounded.withdraw"]) assert.ok(proof.steps[name]?.tx, name);
  assert.equal(proof.steps["silent.answer"], undefined);
  assert.equal(proof.steps["owed.decide1"].ruling.verdict, "OWED");
});

test("message and checkpoint formats", async () => {
  const m = encodeMessage({ nonce: 9, origin: 4221, sender: g.outbox.address, destination: 5042002, recipient: w.seat.address, body: "0xabcd" });
  const d = decodeMessage(m);
  assert.deepEqual([d.nonce, d.origin, d.destination, d.body, d.id], [9, 4221, 5042002, "0xabcd", keccak256(m)]);
  assert.ok(same(d.sender, g.outbox.address) && same(d.recipient, w.seat.address));
  assert.equal(checkpointUrl("s3://bucket-a/us-east-1/some/folder", 5), "https://bucket-a.s3.us-east-1.amazonaws.com/some/folder/checkpoint_5_with_id.json");
  assert.equal(checkpointUrl("s3://bucket-a/us-east-1", 5), "https://bucket-a.s3.us-east-1.amazonaws.com/checkpoint_5_with_id.json");
  assert.throws(() => checkpointUrl("file:///etc/passwd", 1));
  const root = keccak256("0x01"), args = { origin: 4221, tree: g.hook, messageId: d.id, validator: w.validator.address };
  const file = async (signer) => ({ value: { checkpoint: { root, index: 3 }, message_id: d.id }, serialized_signature: await signer.signMessage({ message: { raw: checkpointHash({ ...args, root, index: 3 }) } }) });
  await readCheckpoint(await file(w.validator), args);
  await assert.rejects(readCheckpoint(await file(account(9)), args), /and not by/);
  await assert.rejects(readCheckpoint(await file(w.validator), { ...args, messageId: root }), /another message/);
  assert.notEqual(zeroAddress, w.seat.address);
});
