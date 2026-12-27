// What Circle's RefundProtocol does on its own, tested against the unmodified source. These tests explain why the Till
// exists. The refund after a withdrawal was reported before by others: circlefin/refund-protocol#18, circlefin/arc-escrow#40.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { create } from "../../scripts/net.mjs";
import { USDC, start } from "./world.mjs";

let w, P;
before(async () => {
  w = await start(8551);
  // A protocol whose arbiter is a plain account, as Circle leaves it.
  const { address } = await create(w.pub, w.deployer, w.built.protocol, [w.keeper.account.address, w.token.address, "Refund Protocol", "1"]);
  P = { address, abi: w.built.protocol.abi };
});
after(() => w.node.kill());

async function pay(who, to, amount, refundTo = who.account.address) {
  await w.fund(who, amount, P.address);
  const id = await w.read(P, "nonce");
  await w.run(who, P, "pay", [to, amount, refundTo]);
  return id;
}
const lock = (to, s) => w.run(w.keeper, P, "setLockupSeconds", [to, BigInt(s)]);

test("confirmed: a recipient can refund a payment it already withdrew, out of money that backs locked payments", async () => {
  const s = w.shop.account.address;
  await lock(s, 100);
  const own = await pay(w.shop, s, 50n * USDC);
  await w.pass(200);
  const victim = await pay(w.buyer, s, 50n * USDC); // locked for another 100 seconds
  await w.run(w.shop, P, "withdraw", [[own]]);
  await w.run(w.shop, P, "refundByRecipient", [own]);
  assert.equal(await w.balance(P.address), 0n);
  assert.equal(await w.balance(s), 100n * USDC, "the shop holds its own payment twice");
  // Nothing is left for the buyer, not even through the arbiter.
  await w.refuses(w.run(w.keeper, P, "refundByArbiter", [victim]), "InsufficientFunds");
});

test("confirmed: the arbiter can refund a released and withdrawn payment, and its own balance pays for it", async () => {
  const s = w.stranger.account.address;
  await lock(s, 10);
  const id = await pay(w.buyer, s, 20n * USDC);
  await w.pass(20);
  await w.run(w.stranger, P, "withdraw", [[id]]);
  await w.fund(w.keeper, 20n * USDC, P.address);
  await w.run(w.keeper, P, "depositArbiterFunds", [20n * USDC]);
  await w.run(w.keeper, P, "refundByArbiter", [id]);
  const [balance, debt] = await Promise.all([w.read(P, "balances", [w.keeper.account.address]), w.read(P, "debts", [s])]);
  assert.deepEqual([balance, debt], [0n, 20n * USDC]);
});

test("confirmed: without a lock setting a payment is free at once, and a later setting does not lock it", async () => {
  const s = w.buyer2.account.address;
  const id = await pay(w.buyer, s, 5n * USDC);
  await lock(s, 1000);
  await w.run(w.buyer2, P, "withdraw", [[id]]);
  assert.equal(await w.balance(s), 5n * USDC);
});

test("confirmed: a transfer that fails without reverting is booked as a payment", async () => {
  await w.run(w.deployer, w.token, "setSilent", [true]);
  const id = await w.read(P, "nonce");
  await w.run(w.stranger, P, "pay", [w.stranger.account.address, 999n * USDC, w.stranger.account.address]);
  await w.run(w.deployer, w.token, "setSilent", [false]);
  assert.equal((await w.read(P, "payments", [id]))[1], 999n * USDC);
  assert.equal(await w.balance(P.address), 0n);
});

test("confirmed: a refund to a blocked address reverts", async () => {
  const id = await pay(w.buyer, w.shop.account.address, 5n * USDC, w.stranger.account.address);
  await w.run(w.deployer, w.token, "setBlocked", [w.stranger.account.address, true]);
  await w.refuses(w.run(w.keeper, P, "refundByArbiter", [id]), "blocked");
  await w.run(w.deployer, w.token, "setBlocked", [w.stranger.account.address, false]);
});
