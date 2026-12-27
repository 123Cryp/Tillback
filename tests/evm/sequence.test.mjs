// Random actions by shops, buyers and strangers, with every balance checked after every step.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { CLAUSE, STAGE, USDC, start } from "./world.mjs";

const STEPS = Number(process.env.SEQUENCE_STEPS || 250);
const NEXT = {
  None: ["claim", "claim", "pay", "time"], Answering: ["answer", "time", "refund"], Judging: ["rule", "rule", "rule", "time"],
  AppealOpen: ["appeal", "appeal", "time"], Replying: ["reply", "reply", "reply", "time"], JudgingAppeal: ["rule", "rule", "time"],
  RefundDue: ["execute", "execute", "settle", "withdraw"], Kept: ["withdraw", "withdraw", "time", "settle", "refund"], Refunded: ["pay", "settle", "collect"], Expired: ["withdraw"],
};
let w;
const total = {};
before(async () => { w = await start(8571); });
after(() => w.node.kill());

function random(seed) {
  let s = seed;
  return (n) => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return (s >>> 8) % n; };
}

for (const seed of [11, 222, 3333]) {
  test(`${STEPS} random steps, seed ${seed}`, async () => {
    const r = random(seed), pick = (a) => a[r(a.length)];
    const shops = [w.shop, w.stranger], buyers = [w.buyer, w.buyer2, w.shop];
    const tills = [];
    for (const s of shops) tills.push({ ...(await w.open({ lock: 7200, claimWindow: 3600, answerWindow: 900, refundByDefault: r(2) === 1 }, s)), owner: s });
    const pays = [], counts = {}, startedWith = await w.balance(w.protocol.address);
    const actions = {
      pay: async () => { const till = pick(tills); const p = await w.pay(till, BigInt(1 + r(200)) * USDC / 2n, pick(buyers)); pays.push({ ...p, till }); },
      claim: async (p) => w.claim(p, { links: "" }),
      answer: async (p) => w.answer(p, "Answer", "", p.till.owner),
      rule: async (p) => { const round = Number(await w.read(w.seat, "roundOpen", [p.id])) || 1 + r(2); await w.rule(p, 1 + r(3), { round }); },
      appeal: async (p) => {
        for (const who of [p.who, p.till.owner]) { try { return await w.appeal(p, who); } catch (e) { if (who === p.till.owner) throw e; } }
      },
      reply: async (p) => w.run(pick([p.who, p.till.owner]), w.seat, "reply", [p.id, "Reply", ""]),
      execute: async (p) => w.run(w.keeper, w.seat, "execute", [p.id]),
      refund: async (p) => w.run(p.till.owner, p.till, "refund", [p.id]),
      withdraw: async (p) => w.run(p.till.owner, p.till, "withdraw", [[p.id], p.till.owner.account.address]),
      settle: async (p) => w.run(w.keeper, w.seat, "settleBond", [p.id]),
      collect: async (p) => { const who = pick([p.who, p.till.owner]); await w.run(who, w.seat, "collect", [who.account.address]); },
      block: async () => { const who = pick([...buyers, w.stranger]).account.address; await w.run(w.deployer, w.token, "setBlocked", [who, !(await w.read(w.token, "blocked", [who]))]); },
      policy: async () => { const t = pick(tills); await w.run(t.owner, w.factory, "publish", [t.address, { text: `${CLAUSE}. Nothing else is refunded here.`, hosts: "", lock: 7200, claimWindow: 3600, answerWindow: 900, refundByDefault: r(2) === 1, since: 0n }]); },
      time: async () => w.pass(pick([60, 600, 900, 1000, 1800, 7200])),
    };
    const names = ["pay", "pay", "claim", "claim", "claim", "answer", "rule", "rule", "rule", "appeal", "appeal", "reply", "execute", "refund", "withdraw", "withdraw", "settle", "collect", "block", "policy", "time"];
    const wasFinal = new Map();
    for (let i = 0; i < STEPS; i++) {
      const p = pays.length ? (r(3) ? pays[Math.max(0, pays.length - 1 - r(6))] : pick(pays)) : null;
      // Two of three steps fit the state of the payment, so that long paths are reached. The rest is blind.
      const fitting = p && NEXT[STAGE[Number(await w.read(w.seat, "stage", [p.id]))]];
      const name = !p ? "pay" : r(3) ? pick(fitting) : pick(names);
      try {
        await actions[name](p);
        counts[name] = (counts[name] ?? 0) + 1;
      } catch (e) {
        if (!e.name?.startsWith("Contract")) throw e; // refused by a contract is fine, anything else is not
      }
      // A blocked wallet must not end the whole sequence.
      const perTill = new Map(tills.map((t) => [t.address, 0n]));
      let locked = 0n;
      for (const x of pays) {
        const q = await w.payment(x.id);
        assert.ok(!(q.refunded && q.withdrawn), `payment ${x.id} left twice after ${name}`);
        assert.ok(q.withdrawn === 0n || q.withdrawn === q.amount);
        if (!q.refunded && !q.withdrawn) { perTill.set(q.to, perTill.get(q.to) + q.amount); locked += q.amount; }
        const s = STAGE[Number(await w.read(w.seat, "stage", [x.id]))];
        const before = wasFinal.get(x.id);
        if (before === "Kept" || before === "Expired" || before === "Refunded") assert.ok(s === before || s === "Refunded", `${before} became ${s}`);
        if (s === "RefundDue" || s === "Refunded") assert.ok(q.refunded || !q.withdrawn);
        wasFinal.set(x.id, s);
      }
      for (const t of tills) {
        assert.equal(await w.read(w.protocol, "balances", [t.address]), perTill.get(t.address), `Till balance after ${name}`);
        assert.equal(await w.read(w.protocol, "debts", [t.address]), 0n);
        assert.equal(await w.balance(t.address), 0n);
      }
      assert.equal((await w.balance(w.protocol.address)) - startedWith, locked, `money in the protocol after ${name}`);
      assert.equal(await w.read(w.protocol, "balances", [w.seat.address]), 0n);
      const [held, back, lost, balance, ok] = await w.read(w.seat, "accounting");
      assert.ok(ok && held + back + lost === balance, `bonds after ${name}`);
      assert.equal(await w.balance(w.checkout.address), 0n);
    }
    console.log(JSON.stringify(counts));
    for (const [k, n] of Object.entries(counts)) total[k] = (total[k] ?? 0) + n;
    for (const who of [...buyers, w.stranger]) await w.run(w.deployer, w.token, "setBlocked", [who.account.address, false]);
  });
}

test("the sequences reached every kind of action", () => {
  for (const must of ["pay", "claim", "answer", "rule", "appeal", "reply", "execute", "refund", "withdraw", "settle", "block", "policy", "time"]) {
    assert.ok(total[must], `${must} never happened`);
  }
});
