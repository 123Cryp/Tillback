import assert from "node:assert/strict";
import fs from "node:fs";
import { after, before, test } from "node:test";
import { keccak256, toHex, zeroAddress } from "viem";
import { create, same } from "../../scripts/net.mjs";
import { HOUR } from "../../scripts/stack.mjs";
import { CLAUSE, HOST, LINK, NOT_OWED, OWED, POLICY, UNCLEAR, USDC, account, policy, start } from "./world.mjs";

let w, till;
const at = (x) => x.account.address;
before(async () => { w = await start(Number(process.env.WORLD_PORT || 8552)); till = await w.open(); });
after(() => w.node.kill());

const judged = async (verdict, p) => {
  p ??= await w.pay(till);
  await w.claim(p);
  await w.answer(p);
  await w.rule(p, verdict);
  return p;
};
const appealOver = () => w.pass(HOUR / 2);

// ------------------------------------------------------------------ the seat and its power

test("the seat has no way to reach the early withdrawal or the arbiter's funds", () => {
  const s = w.built.protocol.selectors, code = w.built.seat.runtime;
  const has = (name) => code.includes(s[Object.keys(s).find((k) => k.startsWith(`${name}(`))]);
  for (const f of ["earlyWithdrawByArbiter", "withdrawArbiterFunds", "depositArbiterFunds"]) assert.equal(has(f), false, f);
  for (const f of ["refundByArbiter", "setLockupSeconds"]) assert.equal(has(f), true, f);
  for (const op of ["selfdestruct", "delegatecall"]) assert.ok(!JSON.stringify(w.built.seat.abi).includes(op));
});

test("the wiring is set once, by the deployer, and checked", async () => {
  await w.refuses(w.run(w.deployer, w.seat, "setCourt", [at(w.stranger)]), "AlreadySet");
  await w.refuses(w.run(w.stranger, w.seat, "setCourt", [at(w.stranger)]), "NotAllowed");
  await w.refuses(w.run(w.deployer, w.seat, "wire", [w.protocol.address, w.factory.address, w.checkout.address]), "AlreadySet");
  await w.refuses(w.run(w.stranger, w.seat, "setLock", [till.address, 0n]), "NotAllowed");
  const args = (r, a, box = w.mailbox.address, d = 4221) => [box, w.hyp.ism, d, w.outbox, w.token.address, BigInt(r), BigInt(a)];
  for (const bad of [args(60, 1800), args(8 * 86400, 1800), args(7200, 60), args(7200, 8 * 86400), args(7200, 1800, at(w.stranger)), args(7200, 1800, undefined, 0)]) {
    await w.refuses(create(w.pub, w.deployer, w.built.seat, bad), "BadConfig");
  }
  const { address } = await create(w.pub, w.deployer, w.built.seat, args(7200, 1800));
  const fresh = { address, abi: w.built.seat.abi };
  await w.refuses(w.run(w.stranger, fresh, "wire", [w.protocol.address, w.factory.address, w.checkout.address]), "NotAllowed");
  await w.refuses(w.run(w.deployer, fresh, "wire", [w.protocol.address, w.factory.address, w.checkout.address]), "BadConfig");
  await w.refuses(w.run(w.deployer, fresh, "setCourt", [zeroAddress]), "BadConfig");
});

test("the seat names its own ISM, and the Mailbox uses it instead of its default", async () => {
  assert.ok(same(await w.read(w.seat, "interchainSecurityModule"), w.hyp.ism));
  assert.ok(same(await w.read(w.mailbox, "recipientIsm", [w.seat.address]), w.hyp.ism));
});

// ------------------------------------------------------------------ Tills and policies

test("a Till is opened with its lock in the same transaction, and every setting has bounds", async () => {
  assert.equal(await w.read(w.protocol, "lockupSeconds", [till.address]), 24n * 3600n);
  const no = (change, error) => w.refuses(w.open(change), error);
  await no({ lock: 60, claimWindow: 1800 }, "BadLock");
  await no({ lock: 91 * 86400 }, "BadLock");
  await no({ claimWindow: 60 }, "BadClaimWindow");
  await no({ claimWindow: 24 * HOUR - 599 }, "BadClaimWindow");
  await no({ answerWindow: 1 }, "BadAnswerWindow");
  await no({ answerWindow: 8 * 86400 }, "BadAnswerWindow");
  await no({ text: "Too short." }, "BadText");
  await no({ text: "x".repeat(4001) }, "BadText");
  await no({ hosts: "localhost" }, "BadHost");
  await w.refuses(w.open({}, w.shop, "x"), "BadText");
  await w.open({ claimWindow: 24 * HOUR - 600 });
});

test("a new policy counts for later payments only, and an old payment keeps its lock and text", async () => {
  const t = await w.open();
  const old = await w.pay(t);
  await w.refuses(w.run(w.stranger, w.factory, "publish", [t.address, policy()]), "OnlyShop");
  await w.run(w.shop, w.factory, "publish", [t.address, policy({ text: "All sales are final. No refund is ever given to anyone.", lock: 2 * HOUR, claimWindow: HOUR })]);
  await w.fund(w.buyer, USDC, w.checkout.address);
  await w.refuses(w.run(w.buyer, w.checkout, "pay", [t.address, 1, USDC, "LATE"]), "PolicyChanged");
  const next = await w.pay(t);
  assert.equal((await w.payment(next.id)).release - BigInt(await w.now()), 7200n);
  await w.claim(old); // the clause is only in version 1
  await w.refuses(w.claim(next), "ClauseNotInPolicy");
  const [n, texts] = await w.read(w.seat, "brief", [old.id]);
  assert.equal(n[6], 1n);
  assert.equal(texts[1], POLICY);
});

test("a payment records buyer, version, amount and order, and leaves nothing in the helper", async () => {
  const p = await w.pay(till, 7n * USDC, w.buyer, "A-77");
  const o = await w.read(w.checkout, "order", [p.id]);
  assert.deepEqual([o.buyer, o.till, o.version, o.amount, o.ref], [at(w.buyer), till.address, 1, 7n * USDC, "A-77"]);
  assert.equal(await w.balance(w.checkout.address), 0n);
  assert.equal(await w.read(w.token, "allowance", [w.checkout.address, w.protocol.address]), 0n);
  await w.fund(w.buyer, 300n * USDC, w.checkout.address);
  const pay = (t, v, a, r) => w.run(w.buyer, w.checkout, "pay", [t, v, a, r]);
  await w.refuses(pay(till.address, 1, 7n * USDC, "A-77"), "OrderAlreadyPaid");
  await w.refuses(pay(till.address, 1, 1n, "dust"), "BadAmount");
  await w.refuses(pay(till.address, 1, 201n * USDC, "big"), "BadAmount");
  await w.refuses(pay(at(w.stranger), 1, USDC, "nowhere"), "UnknownTill");
  await w.refuses(pay(till.address, 1, USDC, ""), "BadText");
  const other = await w.pay(till, USDC, w.buyer2, "A-77"); // nobody can take another buyer's reference
  assert.ok(other.id > p.id);
});

test("a payment that moved no money is not recorded", async () => {
  await w.run(w.deployer, w.token, "setSilent", [true]);
  await w.refuses(w.run(w.buyer, w.checkout, "pay", [till.address, 1, USDC, "GHOST"]), "PaymentNotRecorded");
  await w.run(w.deployer, w.token, "setSilent", [false]);
});

// ------------------------------------------------------------------ the Till

test("the double refund fails: a payment that was withdrawn cannot be refunded from a Till", async () => {
  const t = await w.open({ lock: HOUR, claimWindow: HOUR / 2 });
  const own = await w.pay(t, 50n * USDC, w.shop);
  await w.pass(HOUR);
  const victim = await w.pay(t, 50n * USDC, w.buyer);
  await w.run(w.shop, t, "withdraw", [[own.id], at(w.shop)]);
  await w.refuses(w.run(w.shop, t, "refund", [own.id]), "AlreadyWithdrawn");
  await w.refuses(w.run(w.shop, w.protocol, "refundByRecipient", [own.id]), "CallerNotAllowed");
  assert.equal(await w.read(w.protocol, "balances", [t.address]), 50n * USDC);
  await w.claim(victim);
  await w.answer(victim);
  await w.rule(victim, OWED);
  await appealOver();
  const before = await w.balance(at(w.buyer));
  await w.run(w.stranger, w.seat, "execute", [victim.id]);
  assert.equal((await w.balance(at(w.buyer))) - before, 50n * USDC);
});

test("a shop takes out released payments only, to any address, once, and nobody else can", async () => {
  const t = await w.open({ lock: HOUR, claimWindow: HOUR / 2 });
  const p = await w.pay(t);
  const take = (who, ids, to) => w.run(who, t, "withdraw", [ids, to]);
  await w.refuses(take(w.shop, [p.id], at(w.shop)), "PaymentIsStillLocked");
  await w.pass(HOUR);
  await w.refuses(take(w.stranger, [p.id], at(w.stranger)), "OnlyShop");
  await w.refuses(w.run(w.stranger, t, "refund", [p.id]), "OnlyShop");
  await w.refuses(take(w.shop, [p.id], zeroAddress), "NoReceiver");
  await w.run(w.deployer, w.token, "setBlocked", [at(w.shop), true]);
  await w.refuses(take(w.shop, [p.id], at(w.shop)), "blocked");
  await take(w.shop, [p.id, p.id], at(w.keeper));
  await w.run(w.deployer, w.token, "setBlocked", [at(w.shop), false]);
  assert.equal(await w.balance(at(w.keeper)), p.amount);
  assert.equal(await w.balance(t.address), 0n);
});

// ------------------------------------------------------------------ claims: the hard rules

test("the hard rules are decided in code and never reach the court", async () => {
  const p = await w.pay(till);
  await w.refuses(w.claim(p, { who: w.stranger }), "NotBuyer");
  await w.refuses(w.claim(p, { ref: "ORDER-X" }), "WrongOrder");
  await w.refuses(w.claim(p, { clause: "refunded within 99 days" }), "ClauseNotInPolicy");
  await w.refuses(w.claim(p, { clause: "14 days" }), "BadText");
  await w.refuses(w.claim(p, { reason: "" }), "BadText");
  await w.refuses(w.claim(p, { links: "https://evil.example/x" }), "BadLink");
  await w.claim(p);
  await w.refuses(w.claim(p), "AlreadyClaimed");
  const refunded = await w.pay(till);
  await w.run(w.shop, till, "refund", [refunded.id]);
  await w.refuses(w.claim(refunded), "AlreadyRefunded");
  await w.refuses(w.claim({ id: 9999n, ref: "x", who: w.buyer }), "NotBuyer");
});

test("a late claim is refused to the second, and claiming never overlaps with withdrawing", async () => {
  const p = await w.pay(till), q = await w.pay(till);
  const paid = Number((await w.read(w.checkout, "order", [p.id])).paidAt);
  const args = (x) => [x.id, x.ref, CLAUSE, "The file does not open.", ""];
  assert.equal(await w.sendAt(paid + 12 * HOUR - 1, w.buyer, w.seat, "openClaim", args(p)), true);
  const r = await w.pay(till), paidR = Number((await w.read(w.checkout, "order", [r.id])).paidAt);
  assert.equal(await w.sendAt(paidR + 12 * HOUR, w.buyer, w.seat, "openClaim", args(r)), false);
  await w.refuses(w.claim(q), "ClaimTooLate");
  await w.refuses(w.run(w.shop, till, "withdraw", [[q.id], at(w.shop)]), "PaymentIsStillLocked");
});

// ------------------------------------------------------------------ rulings

test("an owed refund is paid to the buyer after the appeal window, by anyone", async () => {
  const p = await judged(OWED);
  assert.equal(await w.stage(p), "AppealOpen");
  await w.refuses(w.run(w.keeper, w.seat, "execute", [p.id]), "WrongStage");
  await appealOver();
  assert.equal(await w.stage(p), "RefundDue");
  const before = await w.balance(at(w.buyer));
  await w.run(w.stranger, w.seat, "execute", [p.id]);
  assert.equal((await w.balance(at(w.buyer))) - before, p.amount);
  assert.equal(await w.stage(p), "Refunded");
  await w.refuses(w.run(w.keeper, w.seat, "execute", [p.id]), "WrongStage");
});

test("an unfounded claim is refused and the shop gets its money, but not while the case is open", async () => {
  const t = await w.open({ lock: HOUR, claimWindow: HOUR / 2 });
  const p = await w.pay(t), free = await w.pay(t);
  await w.claim(p);
  await w.pass(HOUR);
  await w.refuses(w.run(w.shop, t, "withdraw", [[free.id, p.id], at(w.shop)]), "PaymentDisputed");
  await w.run(w.shop, t, "withdraw", [[free.id], at(w.shop)]); // only the disputed payment is paused
  await w.rule(p, NOT_OWED);
  await w.refuses(w.run(w.shop, t, "withdraw", [[p.id], at(w.shop)]), "PaymentDisputed");
  await appealOver();
  assert.equal(await w.stage(p), "Kept");
  await w.refuses(w.run(w.keeper, w.seat, "execute", [p.id]), "WrongStage");
  await w.run(w.shop, t, "withdraw", [[p.id], at(w.shop)]);
  await w.refuses(w.claim(p), "AlreadyClaimed");
});

test("unclear follows the default the shop published", async () => {
  for (const refundByDefault of [true, false]) {
    const t = await w.open({ refundByDefault });
    const p = await judged(UNCLEAR, await w.pay(t));
    await appealOver();
    assert.equal(await w.stage(p), refundByDefault ? "RefundDue" : "Kept");
  }
});

test("a silent shop only loses its turn: the court may rule after the answer time and not before", async () => {
  const p = await w.pay(till);
  await w.claim(p);
  const { answerEnd } = await w.caseOf(p);
  const early = await w.message({ body: await w.ruling(p, OWED) });
  await w.goto(Number(answerEnd) - 2);
  assert.equal(await w.read(w.seat, "roundOpen", [p.id]), 0n);
  assert.equal((await w.read(w.seat, "brief", [p.id]))[0][3], 0n);
  await w.deliver(early);
  assert.equal(await w.stage(p), "Answering");
  await w.goto(answerEnd);
  await w.refuses(w.answer(p), "WrongStage");
  await w.rule(p, OWED);
  assert.equal(await w.stage(p), "AppealOpen");
});

test("the time to answer and the time to appeal end to the second", async () => {
  const [p, q] = [await w.pay(till), await w.pay(till)];
  await w.claim(p);
  await w.claim(q);
  assert.equal(await w.sendAt((await w.caseOf(p)).answerEnd - 1n, w.shop, w.seat, "answer", [p.id, "In time.", ""]), true);
  assert.equal(await w.sendAt((await w.caseOf(q)).answerEnd, w.shop, w.seat, "answer", [q.id, "Too late.", ""]), false);
  await w.rule(p, OWED);
  await w.fund(w.shop, 2n * USDC, w.seat.address);
  assert.equal(await w.sendAt((await w.caseOf(p)).ruledAt + 1800n, w.shop, w.seat, "appeal", [p.id, "Too late.", ""]), false);
  await w.rule(q, OWED);
  assert.equal(await w.sendAt((await w.caseOf(q)).ruledAt + 1799n, w.shop, w.seat, "appeal", [q.id, "In time.", ""]), true);
  await w.goto((await w.caseOf(q)).deadline2);
  await w.run(w.keeper, w.seat, "settleBond", [q.id]);
  await w.run(w.shop, w.seat, "collect", [at(w.shop)]);
});

test("only the shop answers, and only once", async () => {
  const p = await w.pay(till);
  await w.claim(p);
  await w.refuses(w.answer(p, "me", "", w.stranger), "NotAllowed");
  await w.answer(p);
  await w.refuses(w.answer(p), "WrongStage");
});

test("without a ruling in time the published default applies, and a late ruling moves nothing", async () => {
  const p = await w.pay(till);
  await w.claim(p);
  const late = await w.ruling(p, OWED);
  const { deadline } = await w.caseOf(p);
  await w.goto(Number(deadline) - 1);
  assert.equal(await w.stage(p), "Judging");
  await w.goto(deadline);
  assert.equal(await w.stage(p), "Kept");
  await w.deliver(await w.message({ body: late }));
  const c = await w.caseOf(p);
  assert.deepEqual([c.verdict, c.lateVerdict], [0, OWED]);
  assert.equal(await w.stage(p), "Kept");
  const t = await w.open({ refundByDefault: true });
  const q = await w.pay(t);
  await w.claim(q);
  await w.goto((await w.caseOf(q)).deadline);
  assert.equal(await w.stage(q), "RefundDue");
});

test("a ruling made on other facts, for another round or without a case changes nothing", async () => {
  const p = await w.pay(till);
  await w.claim(p);
  const old = await w.ruling(p, OWED);
  await w.answer(p, "The answer is a new fact.");
  await w.deliver(await w.message({ body: old }));
  assert.equal((await w.caseOf(p)).verdict, 0);
  await w.rule(p, OWED, { round: 2 });
  await w.rule(p, 7);
  await w.rule({ id: 9999n }, OWED, { facts: 1n });
  assert.equal(await w.stage(p), "Judging");
  await w.rule(p, NOT_OWED);
  await w.rule(p, OWED);
  assert.deepEqual([(await w.caseOf(p)).verdict, (await w.caseOf(p)).lateVerdict], [NOT_OWED, 0]); // a repeat is not a late ruling
  const q = await w.pay(till);
  await w.claim(q);
  await w.answer(q, "The answer is a new fact.");
  await w.rule(q, OWED, { facts: await w.read(w.seat, "digest", [p.id, 1n]) });
  assert.equal(await w.stage(q), "Judging");
});

// ------------------------------------------------------------------ forged messages

test("a forged message is refused at every check", async () => {
  const p = await w.pay(till);
  await w.claim(p);
  await w.answer(p);
  const body = await w.ruling(p, OWED);
  await w.refuses(w.run(w.stranger, w.seat, "handle", [4221, `0x${w.outbox.slice(2).padStart(64, "0")}`, body]), "NotAllowed");
  await w.refuses(w.deliver(await w.message({ body, signer: account(9) })), "!threshold");
  await w.refuses(w.deliver(await w.message({ body, sender: at(w.stranger) })), "NotAllowed");
  await w.refuses(w.deliver(await w.message({ body, origin: 84532 })), "NotAllowed");
  await w.refuses(w.rule(p, OWED, { source: at(w.stranger) }), "NotAllowed");
  await w.refuses(w.rule(p, OWED, { version: 2 }), "NotAllowed");
  await w.refuses(w.rule(p, OWED, { chain: 1 }), "NotAllowed");
  const good = await w.message({ body });
  const changed = { ...good, message: good.message.slice(0, -1) + (good.message.endsWith("0") ? "1" : "0") };
  await w.refuses(w.deliver(changed), "!threshold");
  await w.deliver(good);
  await w.refuses(w.deliver(good), "already delivered");
  assert.equal(await w.stage(p), "AppealOpen");
});

test("the most a forged ruling can do is refund a payment that its buyer has disputed", async () => {
  const quiet = await w.pay(till);
  await w.rule(quiet, OWED, { facts: 0n });
  await w.refuses(w.run(w.keeper, w.seat, "execute", [quiet.id]), "WrongStage");
  assert.equal((await w.payment(quiet.id)).refunded, false);
});

test("value sent with a message is refused", async () => {
  const p = await w.pay(till);
  await w.claim(p);
  await w.answer(p);
  const m = await w.message({ body: await w.ruling(p, OWED) });
  await assert.rejects(w.pub.simulateContract({ ...w.mailbox, functionName: "process", args: [m.meta, m.message], value: 5n, account: w.keeper.account }));
});

// ------------------------------------------------------------------ appeals and bonds

test("one appeal, by the losing side, with a reply window and a bond that comes back if the result changes", async () => {
  const p = await judged(NOT_OWED);
  await w.fund(w.shop, 20n * USDC, w.seat.address);
  await w.refuses(w.run(w.shop, w.seat, "appeal", [p.id, "I won", ""]), "NotAllowed");
  await w.appeal(p, w.buyer);
  assert.equal(await w.stage(p), "Replying");
  await w.refuses(w.run(w.buyer, w.seat, "reply", [p.id, "me again", ""]), "NotAllowed");
  await w.run(w.shop, w.seat, "reply", [p.id, "We stand by it.", ""]);
  await w.refuses(w.run(w.shop, w.seat, "reply", [p.id, "Again.", ""]), "WrongStage");
  await w.refuses(w.run(w.keeper, w.seat, "settleBond", [p.id]), "WrongStage");
  await w.rule(p, OWED, { round: 2 });
  assert.equal(await w.stage(p), "RefundDue");
  await w.refuses(w.run(w.buyer, w.seat, "appeal", [p.id, "more", ""]), "WrongStage");
  await w.run(w.keeper, w.seat, "settleBond", [p.id]);
  await w.refuses(w.run(w.keeper, w.seat, "settleBond", [p.id]), "NothingToDo");
  const before = await w.balance(at(w.stranger));
  await w.run(w.buyer, w.seat, "collect", [at(w.stranger)]);
  assert.equal((await w.balance(at(w.stranger))) - before, USDC);
  await w.refuses(w.run(w.buyer, w.seat, "collect", [at(w.buyer)]), "NothingToDo");
});

test("an appeal that changes nothing costs the bond, and nobody receives it", async () => {
  const p = await judged(OWED);
  await w.appeal(p, w.shop);
  await w.pass(HOUR);
  const [, , lost] = await w.read(w.seat, "accounting");
  await w.rule(p, OWED, { round: 2 });
  await w.run(w.keeper, w.seat, "settleBond", [p.id]);
  const [held, , forfeited, , balanced] = await w.read(w.seat, "accounting");
  assert.deepEqual([held, forfeited - lost, balanced], [0n, USDC, true]);
  await w.refuses(w.run(w.shop, w.seat, "collect", [at(w.shop)]), "NothingToDo");
});

test("an appeal without a second ruling keeps the first one and returns the bond", async () => {
  const p = await judged(OWED);
  await w.appeal(p, w.shop);
  await w.goto((await w.caseOf(p)).deadline2);
  assert.equal(await w.stage(p), "RefundDue");
  await w.run(w.keeper, w.seat, "settleBond", [p.id]);
  await w.run(w.shop, w.seat, "collect", [at(w.shop)]);
  // The same where the first ruling and the default agree.
  const q = await judged(NOT_OWED);
  await w.appeal(q, w.buyer);
  await w.goto((await w.caseOf(q)).deadline2);
  await w.run(w.keeper, w.seat, "settleBond", [q.id]);
  await w.run(w.buyer, w.seat, "collect", [at(w.buyer)]);
});

test("an appeal is too late to the second", async () => {
  const p = await judged(OWED);
  await w.goto((await w.caseOf(p)).ruledAt + 1800n);
  await w.fund(w.shop, USDC, w.seat.address);
  await w.refuses(w.run(w.shop, w.seat, "appeal", [p.id, "late", ""]), "WrongStage");
});

test("a shop that appeals and then refunds loses the bond, whenever it is settled", async () => {
  const p = await judged(OWED);
  await w.appeal(p, w.shop);
  await w.run(w.shop, till, "refund", [p.id]);
  await w.goto((await w.caseOf(p)).deadline2 + 10n);
  const [, back] = await w.read(w.seat, "accounting");
  await w.run(w.shop, w.seat, "settleBond", [p.id]);
  assert.equal((await w.read(w.seat, "accounting"))[1], back);
});

test("a buyer who appeals gets the bond back if the shop then refunds", async () => {
  const p = await judged(NOT_OWED);
  await w.appeal(p, w.buyer);
  await w.run(w.shop, till, "refund", [p.id]);
  await w.run(w.keeper, w.seat, "settleBond", [p.id]);
  await w.run(w.buyer, w.seat, "collect", [at(w.buyer)]);
  await w.rule(p, NOT_OWED, { round: 2 });
  assert.equal(await w.stage(p), "Refunded");
});

test("bonds stay within what somebody can pay", async () => {
  const bond = (a) => w.read(w.seat, "bondFor", [a]);
  assert.deepEqual([await bond(100_000n), await bond(50n * USDC), await bond(200n * USDC), await bond(900n * USDC)], [100_000n, 5n * USDC, 20n * USDC, 20n * USDC]);
  const p = await judged(OWED);
  await w.run(w.shop, w.token, "approve", [w.seat.address, 0n]);
  await w.refuses(w.run(w.shop, w.seat, "appeal", [p.id, "no money", ""]), "allowance");
  await w.run(w.deployer, w.token, "setSilent", [true]);
  await w.refuses(w.run(w.shop, w.seat, "appeal", [p.id, "no money", ""]), "BondNotPaid");
  await w.run(w.deployer, w.token, "setSilent", [false]);
});

// ------------------------------------------------------------------ receivers

test("a buyer who changes the refund address during a claim is paid there, and nobody else can change it", async () => {
  const p = await judged(OWED);
  await w.refuses(w.run(w.shop, w.protocol, "updateRefundTo", [p.id, at(w.shop)]), "CallerNotAllowed");
  await w.run(w.buyer, w.protocol, "updateRefundTo", [p.id, at(w.buyer2)]);
  await appealOver();
  const before = await w.balance(at(w.buyer2));
  await w.run(w.keeper, w.seat, "execute", [p.id]);
  assert.equal((await w.balance(at(w.buyer2))) - before, p.amount);
});

test("a blocked buyer holds up only their own refund, can name another address, and not for ever", async () => {
  const t = await w.open({ lock: HOUR, claimWindow: HOUR / 2 });
  const p = await judged(OWED, await w.pay(t)), other = await w.pay(t, USDC, w.buyer2);
  await w.run(w.deployer, w.token, "setBlocked", [at(w.buyer), true]);
  await appealOver();
  await w.refuses(w.run(w.keeper, w.seat, "execute", [p.id]), "blocked");
  await w.pass(HOUR);
  await w.run(w.shop, t, "withdraw", [[other.id], at(w.shop)]);
  await w.refuses(w.run(w.shop, t, "withdraw", [[p.id], at(w.shop)]), "PaymentDisputed");
  const { ruledAt } = await w.caseOf(p);
  await w.goto(ruledAt + 1800n + 30n * 86400n - 1n);
  assert.equal(await w.stage(p), "RefundDue");
  await w.goto(ruledAt + 1800n + 30n * 86400n);
  assert.equal(await w.stage(p), "Expired");
  await w.refuses(w.run(w.keeper, w.seat, "execute", [p.id]), "WrongStage");
  await w.run(w.shop, t, "withdraw", [[p.id], at(w.shop)]);
  await w.run(w.deployer, w.token, "setBlocked", [at(w.buyer), false]);
});

test("a refund that moves no money is not reported as paid", async () => {
  const p = await judged(OWED);
  await appealOver();
  await w.run(w.deployer, w.token, "setSilent", [true]);
  await w.refuses(w.run(w.keeper, w.seat, "execute", [p.id]), "ProtocolStateChanged");
  await w.run(w.deployer, w.token, "setSilent", [false]);
  await w.run(w.keeper, w.seat, "execute", [p.id]);
});

// ------------------------------------------------------------------ floods and lists

test("payments a shop makes to itself change no case, no list of cases and no other payment", async () => {
  const before = await w.read(w.seat, "caseCount", [till.address]);
  for (let i = 0; i < 5; i++) await w.pay(till, 100_000n, w.shop);
  await w.fund(w.stranger, USDC, w.protocol.address);
  const direct = await w.read(w.protocol, "nonce");
  await w.run(w.stranger, w.protocol, "pay", [till.address, USDC, at(w.stranger)]); // past the helper
  assert.deepEqual(await w.read(w.seat, "caseCount", [till.address]), before);
  await w.refuses(w.claim({ id: direct, ref: "x", who: w.stranger }), "NotBuyer");
  assert.equal((await w.read(w.checkout, "ordersOfTill", [till.address, 0n, 3n])).length, 3);
  assert.equal((await w.read(w.checkout, "ordersOfTill", [till.address, 9999n, 3n])).length, 0);
  const all = await w.read(w.seat, "caseIds", [zeroAddress, 0n, 1000n]);
  assert.equal(BigInt(all.length), before[0]);
  assert.equal(new Set(all).size, all.length);
});

// ------------------------------------------------------------------ text rules

test("host names: lowercase ASCII, two labels, and a last label that starts with a letter", async () => {
  const p = { address: (await create(w.pub, w.deployer, w.built.text)).address, abi: w.built.text.abi };
  const hosts = (s) => w.read(p, "hosts", [s]);
  for (const ok of ["", "a.bc", "status.shop.example", "a-b.example,c.example"]) await hosts(ok);
  for (const bad of ["Shop.example", "\u017fhop.example", "\u212aaffee.example", "127.0.0.1", "127.0.0.0x1", "localhost", "a..example", ".example.com", "-a.example", "a-.example", "a.example-", "a.example,", "a.example, b.example", "a.example:443", "u@a.example", "a,b.example", "a.b.c.example,b.example,c.example,d.example,e.example,f.example", `${"a".repeat(120)}.example`]) {
    await w.refuses(hosts(bad), "BadHost");
  }
  const links = (s, h = HOST) => w.read(p, "links", [s, h]);
  // The court reads the same list, so no link can be accepted here and be dropped there in silence.
  const shared = JSON.parse(fs.readFileSync(new URL("../links.json", import.meta.url), "utf8")).ok;
  for (const ok of ["", `${LINK}\n${LINK}2`, ...shared]) await links(ok);
  for (const bad of ["http://status.shop.example/x", `https://${HOST}`, `https://x.${HOST}/a`, `https://${HOST}.evil.example/a`, `https://${HOST}@evil.example/a`, `https://${HOST}:80/a`, `https://${HOST}//a`, `https://${HOST}/./a`, `https://${HOST}/../a`, `https://${HOST}/a?b=c`, `https://${HOST}/%61`, `${LINK}#`, `${LINK}#0`, `${LINK}#1a`, `${LINK}#1#2`, `${LINK}#1234567890`, `${LINK}\n`, ` ${LINK}`, `${LINK}\n${LINK}\n${LINK}\n${LINK}`, `https://${HOST}/${"a".repeat(200)}`]) {
    await w.refuses(links(bad), "BadLink");
  }
  await w.refuses(links(LINK, ""), "BadLink");
  await w.refuses(links(LINK, `${HOST}x`), "BadLink");
  const text = (s, lines = true) => w.read(p, "check", [s, 1n, 50n, lines]);
  await text("Plain text\nwith a line");
  for (const bad of ["", "   ", "\n", "caf\u00e9", "line\u2028break", "tab\there", "zero\u200bwidth", "x".repeat(51)]) await w.refuses(text(bad), "BadText");
  await w.refuses(text("two\nlines", false), "BadText");
  assert.equal(await w.read(p, "contains", ["aab", "ab"]), true);
  assert.equal(await w.read(p, "contains", ["aab", "aabb"]), false);
  assert.equal(await w.read(p, "contains", ["aab", ""]), false);
  const has = (a, b) => w.read(p, "contains", [a, b]);
  const long = "The quick brown fox jumps over the lazy dog, and then it sleeps.";
  for (let i = 0; i < 20; i += 3) for (const n of [1, 8, 31, 32, 33, 40]) assert.equal(await has(long, long.slice(i, i + n)), true, `${i} ${n}`);
  for (const no of ["The quick brown fox jumps over the lazy cat", "sleeps..", "Q", `${long}.`, long.slice(20) + "T"]) assert.equal(await has(long, no), false, no);
});

test("the brief carries every fact, counted by code", async () => {
  const p = await w.pay(till, 12n * USDC, w.buyer, "B-1");
  await w.claim(p, { links: `${LINK}#4` });
  await w.answer(p, "Our answer", LINK);
  const [n, t] = await w.read(w.seat, "brief", [p.id]);
  const c = await w.caseOf(p);
  assert.deepEqual([n[0], n[2], n[4], n[6], n[7], n[8], n[9], n[10], n[11], n[15]], [5042002n, 1n, 12n * USDC, 1n, 86400n, 43200n, c.openedAt, 1n, 0n, c.deadline]);
  assert.equal(toHex(n[3], { size: 32 }), await w.read(w.seat, "digest", [p.id, 1n]));
  assert.deepEqual(t.slice(0, 9), ["Paper Lantern Guides", POLICY, `${HOST},docs.shop.example`, "B-1", CLAUSE, "The file does not open.", `${LINK}#4`, "Our answer", LINK]);
  assert.equal(keccak256("0x").length, 66);
});

test("the longest texts still fit into a block", async () => {
  const text = `${"a".repeat(3990)} refunded.`; // the worst case for the search of a clause
  const t = await w.open({ text });
  const p = await w.pay(t);
  const { receipt } = await w.claim(p, { clause: `${"a".repeat(299)}`, reason: "r".repeat(1000), links: `${LINK}\n${LINK}2\n${LINK}3` });
  assert.ok(receipt.gasUsed < 30_000_000n, `${receipt.gasUsed} gas`);
  const { receipt: worst } = await w.claim(await w.pay(t), { clause: `${"a".repeat(150)} refunded.` });
  console.log(`gas: matching clause ${receipt.gasUsed}, worst clause ${worst.gasUsed}`);
  assert.ok(worst.gasUsed < 30_000_000n, `${worst.gasUsed} gas`);
});
