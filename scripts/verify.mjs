// Needs no key. Checks the deployment and the proof against public chain data instead of trusting results/proof.json.
import fs from "node:fs";
import { encodeDeployData } from "viem";
import { STAGE } from "../keeper/index.mjs";
import { ARC, GENLAYER, PROOF_FILE, loadJson, same } from "./net.mjs";
import { AMOUNT, EXPECT } from "./proof.mjs";
import { connect } from "./setup.mjs";
import { APPEAL_WINDOW, RULING_WINDOW } from "./stack.mjs";
import { checkVendor } from "./vendor.mjs";

const lines = [];
let failed = 0;
const say = (t) => { console.log(t); lines.push(t); };
const check = async (name, run) => {
  let ok = false, why = "";
  try { ok = await run(); } catch (e) { why = `: ${String(e.shortMessage ?? e.message).slice(0, 200)}`; }
  say(`${ok ? "PASS" : "FAIL"} ${name}${why}`);
  if (!ok) failed++;
};
await check("third-party sources equal their upstream git objects", () => checkVendor().problems.length === 0);
const net = await connect({ readOnly: true });
const { arc, gl, d, built, seat, protocol, checkout, court } = net;
const read = (c, functionName, args = []) => arc.readContract({ ...c, functionName, args });
const createdFrom = async (pub, name, args) => {
  const [tx, receipt] = await Promise.all([pub.getTransaction({ hash: d[name].tx }), pub.getTransactionReceipt({ hash: d[name].tx })]);
  return receipt.status === "success" && same(receipt.contractAddress, d[name].address)
    && same(tx.input, encodeDeployData({ abi: built[name].abi, bytecode: built[name].bytecode, args }));
};
await check("RefundProtocol was created from Circle's unmodified source, with the seat as arbiter", () => createdFrom(arc, "protocol", [d.seat.address, ARC.usdc, "Refund Protocol", "1"]));
await check("the seat was created from the source in this repository", () => createdFrom(arc, "seat", [d.mailbox.address, d.ism.address, 4221, d.outbox.address, ARC.usdc, BigInt(RULING_WINDOW), BigInt(APPEAL_WINDOW)]));
await check("factory and checkout were created from the source in this repository", async () => (await createdFrom(arc, "factory", [d.protocol.address, d.seat.address])) && createdFrom(arc, "checkout", [d.protocol.address, d.factory.address]));
await check("the outbox was created from the foundation's unmodified source", () => createdFrom(gl, "outbox", [GENLAYER.mailbox]));
if (!d.mailbox.reused) await check("the Mailbox was created from Hyperlane's unmodified source", () => createdFrom(arc, "mailbox", [5042002]));
await check("the seat is the arbiter", async () => same(await read(protocol, "arbiter"), seat.address));
await check("the ISM trusts exactly the announced GenLayer validator", async () => {
  const [validators, threshold] = await arc.readContract({ address: d.ism.address, abi: built.ism.abi, functionName: "validatorsAndThreshold", args: ["0x"] });
  return threshold === 1 && validators.length === 1 && same(validators[0], GENLAYER.validator) && same(await read(seat, "interchainSecurityModule"), d.ism.address);
});
await check("the seat accepts only this court, and the court serves only this seat", async () => same(await read(seat, "court"), d.court.address) && same(JSON.parse(await court.read("get_config")).seat, seat.address));
await check("bond accounting is balanced", async () => (await read(seat, "accounting"))[4]);

const proof = loadJson(PROOF_FILE, null);
if (!proof?.finishedAt) say("INFO the live proof is not finished");
else {
  const s = proof.steps;
  for (const [name, stage] of Object.entries(EXPECT)) {
    const id = BigInt(s[`${name}.pay`].id);
    await check(`${name}: ended as ${stage} on Arc, and the court's own record fits`, async () => {
      const [[c, now], order] = await Promise.all([read(seat, "getCase", [id]), read(checkout, "order", [id])]);
      const ruling = await court.ruling(id, 1);
      return STAGE[Number(now)] === stage && order.amount === AMOUNT && ruling.verdict === (stage === "Refunded" ? "OWED" : "NOT_OWED") && c.verdict === (stage === "Refunded" ? 1 : 2) && ruling.policy_quote.length > 7;
    });
  }
  await check("silent: the shop did not answer", async () => !(await read(seat, "getCase", [BigInt(s["silent.pay"].id)]))[0].answered);
  for (const [name, x] of Object.entries(s)) {
    if (!x.tx || x.chain === "genlayer") continue;
    await check(`transaction ${name} ${x.expectedToFail ? `was refused (${x.expectedToFail})` : "succeeded"}`, async () =>
      (await (x.chain === "arc" ? arc : gl).getTransactionReceipt({ hash: x.tx })).status === (x.expectedToFail ? "reverted" : "success"));
  }
  await check("the payment of the late claim is untouched and has no case", async () => {
    const id = BigInt(s["late.pay"].id);
    return STAGE[Number(await read(seat, "stage", [id]))] === "None" && !(await read(protocol, "payments", [id]))[5];
  });
}
say(failed ? `${failed} checks failed` : "all checks passed");
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\`\`\`\n${lines.join("\n")}\n\`\`\`\n`);
process.exit(failed ? 1 : 0);
