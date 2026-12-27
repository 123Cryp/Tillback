import { encodeFunctionData, decodeErrorResult, formatUnits, parseUnits } from "viem";
import { ARC, PROOF_FILE, loadJson, log, saveJson, send, sleep } from "./net.mjs";
import { prove } from "./proof.mjs";
import { STATE_FILE, connect, keeperOf } from "./setup.mjs";

const net = await connect();
const { arc, built, court, seat, shop, buyer } = net;
const proof = loadJson(PROOF_FILE, { seat: seat.address, court: court.address });
if (proof.seat !== seat.address) throw new Error("results/proof.json belongs to another deployment. Delete it to start a new proof.");
if (proof.finishedAt) { log("the proof is already complete"); process.exit(0); }
const state = loadJson(STATE_FILE, {});
const started = Date.now(), limit = Number(process.env.PROVE_MINUTES || 320) * 60_000;
const inTime = () => { if (Date.now() - started > limit) throw new Error("This run's time is over. Start 2 Prove again; finished steps are kept."); };

/** Sends a call that must be refused, so that the refusal itself is a transaction anyone can look up. */
async function sendFailing(wallet, request, expected) {
  const errors = Object.values(built).flatMap((x) => x.abi).filter((x) => x.type === "error");
  let name = "it was accepted";
  try {
    await arc.simulateContract({ ...request, account: wallet.account });
  } catch (e) {
    for (let x = e; x; x = x.cause) {
      const data = [x.raw, x.data?.data, x.data].find((v) => typeof v === "string" && /^0x[0-9a-f]{8}/i.test(v));
      if (data) { name = decodeErrorResult({ abi: errors, data }).errorName; break; }
    }
  }
  if (name !== expected) throw new Error(`${request.functionName}: expected ${expected}, but ${name}`);
  const price = await arc.getGasPrice();
  const hash = await wallet.sendTransaction({
    to: request.address, data: encodeFunctionData(request), gas: 600_000n,
    maxFeePerGas: price * 2n > parseUnits("25", 9) ? price * 2n : parseUnits("25", 9), maxPriorityFeePerGas: parseUnits("1", 9),
  });
  const receipt = await arc.waitForTransactionReceipt({ hash, timeout: 180_000 });
  if (receipt.status !== "reverted") throw new Error(`${hash} was not refused`);
  return { tx: hash, status: "reverted" };
}

const done = await prove({
  ...net, tillAbi: built.till.abi, sendFailing,
  send: async (wallet, request) => (await send(arc, wallet, request)).hash,
  ruling: (id, round) => court.ruling(id, round),
  // Gas and payments on Arc are the same USDC balance, so one transfer funds both.
  fund: async () => {
    const have = await arc.readContract({ ...net.token, functionName: "balanceOf", args: [buyer.account.address] });
    log("buyer", buyer.account.address, formatUnits(have, 6), "USDC");
    return (await send(arc, shop, { ...net.token, functionName: "transfer", args: [buyer.account.address, 5_000_000n] })).hash;
  },
  savePage: async (url) => {
    const tx = await court.write("save_page", [url]);
    const { saved_pages: count } = JSON.parse(await court.read("get_config"));
    for (let number = Number(count); number > 0; number--) {
      const page = JSON.parse(await court.read("get_page", [number]));
      if (page.url === url) return { chain: "genlayer", tx, number, url };
    }
    throw new Error("The court has not stored the page");
  },
}, proof, {
  log,
  save: (p) => { saveJson(PROOF_FILE, p); saveJson(STATE_FILE, state); },
  keeper: keeperOf(net, state),
  pause: async () => { inTime(); await sleep(60_000); },
  waitUntil: async (t) => { while (Number((await arc.getBlock()).timestamp) < t) { inTime(); await sleep(30_000); } },
});
log("proof complete", done.finishedAt, `${ARC.explorer}/address/${seat.address}`);
