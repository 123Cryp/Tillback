// The keeper asks the court to rule, carries the ruling to Arc and triggers what follows. It holds no special right:
// every call it makes is open to everybody, so a dead keeper delays a case and never blocks it.
import { zeroAddress } from "viem";

export const STAGE = ["None", "Answering", "Judging", "AppealOpen", "Replying", "JudgingAppeal", "RefundDue", "Kept", "Refunded", "Expired"];
const FINAL = new Set(["RefundDue", "Kept", "Refunded", "Expired"]);
const LOOK_GAP = 600n;
/** Finalizing takes about half an hour. If no message is out long after that, the ruling is sent once more. */
const RESEND_AFTER = 90n * 60n;

export class Keeper {
  constructor({ arc, seat, checkout, protocol, court, outgoing, delivered, relay, send, state = {}, log = () => {}, maxDecisions = 8, maxPerTill = 3, maxArcTx = 40, maxResends = 2 }) {
    Object.assign(this, { arc, seat, checkout, protocol, court, outgoing, delivered, relay, send, state, log, maxDecisions, maxPerTill, maxArcTx, maxResends });
    state.resent ??= {};
    state.refundFailed ??= {};
  }

  read(c, functionName, args = []) {
    return this.arc.readContract({ ...c, functionName, args });
  }

  async allIds() {
    const out = [];
    for (;;) {
      const page = await this.read(this.seat, "caseIds", [zeroAddress, BigInt(out.length), 100n]);
      out.push(...page);
      if (page.length < 100) return out;
    }
  }

  async load(id) {
    const [[c, stage], order] = await Promise.all([this.read(this.seat, "getCase", [id]), this.read(this.checkout, "order", [id])]);
    return { id, c, stage: STAGE[Number(stage)], order };
  }

  /** Bigger payments and earlier deadlines first. */
  queue(cases) {
    return cases.sort((a, b) => (a.order.amount === b.order.amount ? Number(this.deadline(a) - this.deadline(b)) : a.order.amount > b.order.amount ? -1 : 1));
  }

  deadline(x) {
    return x.stage === "JudgingAppeal" ? x.c.deadline2 : x.c.deadline;
  }

  async pass() {
    const done = [];
    let arcTx = 0;
    const now = (await this.arc.getBlock()).timestamp;
    const act = async (kind, x, run, extra = {}) => {
      try {
        const tx = await run();
        done.push({ kind, id: x.id, tx, ...extra });
        this.log(kind, String(x.id), tx ?? "");
        return true;
      } catch (e) {
        this.log(`${kind} of ${x.id} failed:`, String(e.shortMessage ?? e.message).slice(0, 300));
        return false;
      }
    };
    const cases = [];
    for (const id of await this.allIds()) cases.push(await this.load(id));

    // 1. Money that is already decided.
    for (const x of cases) {
      if (arcTx >= this.maxArcTx) break;
      if (x.stage === "RefundDue") {
        // A blocked refund address makes this fail. Try again about once a day, not in every run.
        const last = BigInt(this.state.refundFailed[x.id] ?? 0);
        if (now >= last + 86400n || last === 0n) {
          arcTx++;
          if (!(await act("refund", x, () => this.send({ ...this.seat, functionName: "execute", args: [x.id] })))) this.state.refundFailed[x.id] = String(now);
        }
      }
      if (x.c.appellant !== zeroAddress && !x.c.bondSettled && (FINAL.has(x.stage))) {
        arcTx++;
        await act("bond", x, () => this.send({ ...this.seat, functionName: "settleBond", args: [x.id] }));
      }
    }

    // 2. Rulings that are out but not yet on Arc. One that would arrive for a closed round is not worth the gas.
    const waiting = cases.filter((x) => x.stage === "Judging" || x.stage === "JudgingAppeal");
    const roundOf = (x) => (x.stage === "Judging" ? 1 : 2);
    const messages = waiting.length ? await this.outgoing() : [];
    const out = new Set(messages.map((m) => `${m.ruling.id}:${m.ruling.round}`));
    const sentNow = new Set();
    for (const x of waiting) {
      const key = `${x.id}:${roundOf(x)}`;
      for (const m of messages.filter((v) => `${v.ruling.id}:${v.ruling.round}` === key)) {
        if (arcTx >= this.maxArcTx || sentNow.has(key) || (await this.delivered(m.id))) continue;
        arcTx++;
        if (await act("deliver", x, () => this.relay(m), { round: roundOf(x), dispatchTx: m.tx, messageId: m.id })) sentNow.add(key);
      }
    }

    // 3. Cases that still need a ruling.
    let decisions = 0;
    const perTill = new Map(); // no shop can use up a run alone
    for (const x of this.queue(waiting.filter((v) => !out.has(`${v.id}:${roundOf(v)}`)))) {
      if (decisions >= this.maxDecisions) break;
      const round = roundOf(x), key = `${x.id}:${round}`;
      const ruling = await this.court.ruling(x.id, round);
      if (ruling) {
        const tries = this.state.resent[key] ?? { n: 0, at: ruling.arc_time };
        if (now >= BigInt(tries.at) + RESEND_AFTER && tries.n < this.maxResends) {
          decisions++;
          if (await act("resend", x, () => this.court.resend(x.id, round), { round })) this.state.resent[key] = { n: tries.n + 1, at: Number(now) };
        }
        continue;
      }
      const looks = await this.court.looks(x.id, round);
      if (looks.done && now < BigInt(looks.last) + LOOK_GAP) continue;
      const used = perTill.get(x.order.till) ?? 0;
      if (used >= this.maxPerTill) continue;
      perTill.set(x.order.till, used + 1);
      decisions++;
      await act("decide", x, () => this.court.decide(x.id), { round });
    }
    return done;
  }
}
