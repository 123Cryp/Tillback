import { loadJson, log, saveJson, sleep } from "./net.mjs";
import { STATE_FILE, connect, keeperOf } from "./setup.mjs";

const until = Date.now() + Number(process.env.KEEPER_MINUTES || 45) * 60_000;
const net = await connect();
const state = loadJson(STATE_FILE, {});
const keeper = keeperOf(net, state, { maxDecisions: Number(process.env.MAX_DECISIONS || 8) });
for (;;) {
  const done = await keeper.pass();
  saveJson(STATE_FILE, state);
  log(`${done.length} actions`);
  // The budget is for the whole run, not for each pass.
  keeper.maxDecisions -= done.filter((x) => x.kind === "decide" || x.kind === "resend").length;
  keeper.maxArcTx -= done.filter((x) => ["refund", "bond", "deliver"].includes(x.kind)).length;
  if (Date.now() + 120_000 > until) break;
  await sleep(120_000);
}
