// The live scenarios. Every finished step is saved, so a run that stops continues where it was. The end-to-end test
// runs the same code on local chains with the real court file.
import { STAGE } from "../keeper/index.mjs";

export const EVIDENCE = "https://raw.githubusercontent.com/123Cryp/Tillback/main/evidence";
export const POLICY = {
  text: [
    "We sell digital travel guides.",
    "A guide is refunded in full within 14 days if the download does not open or a chapter is missing.",
    "No refund is given because a buyer changed their mind after the download.",
  ].join("\n"),
  hosts: "raw.githubusercontent.com", lock: 3600, claimWindow: 1800, answerWindow: 900, refundByDefault: false, since: 0n,
};
const COVERED = "refunded in full within 14 days if the download does not open";
export const AMOUNT = 500_000n;

/** What each scenario must show. A live run that shows something else is a failed proof, not another result. */
export const EXPECT = { owed: "Refunded", unfounded: "Kept", silent: "Refunded" };

export async function prove(net, proof, { save, waitUntil, pause, keeper, log = () => {}, maxPasses = 400 }) {
  const { arc, seat, factory, checkout, protocol, token, shop, buyer, send, sendFailing, fund, savePage } = net;
  const read = (c, functionName, args = []) => arc.readContract({ ...c, functionName, args });
  proof.steps ??= {};
  proof.startedAt ??= new Date().toISOString();
  const step = async (name, run) => {
    if (!proof.steps[name]) {
      proof.steps[name] = { at: new Date().toISOString(), ...(await run()) };
      save(proof);
      log("done", name);
    }
    return proof.steps[name];
  };
  const now = async () => Number((await arc.getBlock()).timestamp);
  const tag = (proof.tag ??= String(Math.floor(Date.now() / 1000)));
  const till = (address) => ({ address, abi: net.tillAbi });

  await step("fundBuyer", async () => ({ chain: "arc", tx: await fund() }));
  const { address: tillAddress } = await step("openTill", async () => {
    const tx = await send(shop, { ...factory, functionName: "openTill", args: ["Paper Lantern Guides (demo)", POLICY] });
    const n = await read(factory, "tillCount");
    for (let i = n - 1n; ; i--) {
      const address = await read(factory, "tills", [i]);
      if ((await read(factory, "ownerOf", [address])).toLowerCase() === shop.account.address.toLowerCase()) return { chain: "arc", tx, address };
    }
  });
  const T = till(tillAddress);
  await step("approve", async () => ({ chain: "arc", tx: await send(buyer, { ...token, functionName: "approve", args: [checkout.address, AMOUNT * 8n] }) }));

  const pay = (name) => step(`${name}.pay`, async () => {
    const ref = `${name.toUpperCase()}-${tag}-${(proof.earlierAttempts ?? []).length}`;
    const tx = await send(buyer, { ...checkout, functionName: "pay", args: [T.address, 1, AMOUNT, ref] });
    const [id] = await read(checkout, "ordersOfBuyer", [buyer.account.address, 0n, 1n]);
    const order = await read(checkout, "order", [id]);
    if (order.ref !== ref) throw new Error("another payment is in the way");
    return { chain: "arc", tx, id: String(id), ref, paidAt: Number(order.paidAt) };
  });
  const claim = (name, p, clause, reason, links) => step(`${name}.claim`, async () => ({
    chain: "arc", tx: await send(buyer, { ...seat, functionName: "openClaim", args: [BigInt(p.id), p.ref, clause, reason, links] }),
  }));
  const answer = async (name, p, text) => {
    // After a long break the time to answer may be over. The case then goes on without an answer.
    if (!proof.steps[`${name}.answer`] && STAGE[Number(await read(seat, "stage", [BigInt(p.id)]))] !== "Answering") return;
    await step(`${name}.answer`, async () => ({ chain: "arc", tx: await send(shop, { ...seat, functionName: "answer", args: [BigInt(p.id), text, ""] }) }));
  };
  /** Pays and claims. A payment whose claim window closed during a break between two runs is replaced by a new one. */
  const dispute = async (name, reason, links) => {
    const old = proof.steps[`${name}.pay`];
    if (old && !proof.steps[`${name}.claim`] && (await now()) >= old.paidAt + POLICY.claimWindow - 60) shelve(name, "the claim window closed between two runs");
    const p = await pay(name);
    await claim(name, p, COVERED, reason, links);
    return p;
  };
  const shelve = (name, why) => {
    const steps = Object.fromEntries(Object.entries(proof.steps).filter(([k]) => k.startsWith(`${name}.`)));
    (proof.earlierAttempts ??= []).push({ name, why, steps });
    for (const k of Object.keys(steps)) delete proof.steps[k];
    save(proof);
  };

  // The buyer saves the evidence page in the court first, so that deleting the page later changes nothing.
  const saved = await step("savePage", async () => savePage(`${EVIDENCE}/order-owed.txt`));

  const owed = await dispute("owed", "The guide I bought does not open. The status page confirms the fault.", `${EVIDENCE}/order-owed.txt#${saved.number}`);
  await answer("owed", owed, "We are sorry for the trouble. Please try the download again.");
  const unfounded = await dispute("unfounded", "The guide opened and I read it. I changed my mind about the trip, so I want my money back.", "");
  await answer("unfounded", unfounded, "The file works. Our policy does not cover a change of mind.");
  const silent = await dispute("silent", "My copy has the same fault and the shop does not reply.", `${EVIDENCE}/order-silent.txt`);
  const late = await pay("late");

  const open = { owed, unfounded, silent };
  const wanted = (s) => (["Refunded", "Kept", "Expired"].includes(s) ? s : null);
  for (let i = 0; ; i++) {
    let left = 0;
    for (const [name, p] of Object.entries(open)) {
      const s = STAGE[Number(await read(seat, "stage", [BigInt(p.id)]))];
      proof.stages = { ...proof.stages, [name]: s };
      if (!wanted(s)) left++;
    }
    if (!proof.steps["late.claim"] && (await now()) >= late.paidAt + POLICY.claimWindow) {
      await step("late.claim", async () => ({
        chain: "arc", expectedToFail: "ClaimTooLate",
        ...(await sendFailing(buyer, { ...seat, functionName: "openClaim", args: [BigInt(late.id), late.ref, COVERED, "The download does not open.", ""] }, "ClaimTooLate")),
      }));
    }
    if (!left && proof.steps["late.claim"]) break;
    if (i >= maxPasses) throw new Error("The cases did not finish in this run. Start 2 Prove again; finished steps are kept.");
    for (const a of await keeper.pass()) {
      const name = Object.keys(open).find((k) => open[k].id === String(a.id));
      if (!name) continue;
      const key = `${name}.${a.kind}${a.round ? a.round : ""}`;
      const chain = a.kind === "decide" || a.kind === "resend" ? "genlayer" : "arc";
      if (a.kind === "decide") {
        const ruling = await net.ruling(BigInt(a.id), a.round);
        if (!ruling) continue; // the court wants another look at a page
        proof.steps[key] = { at: new Date().toISOString(), chain, tx: a.tx, ruling };
      } else if (a.kind === "deliver") {
        proof.steps[`${name}.dispatch${a.round}`] = { at: new Date().toISOString(), chain: "genlayer-evm", tx: a.dispatchTx, messageId: a.messageId };
        proof.steps[key] = { at: new Date().toISOString(), chain, tx: a.tx, messageId: a.messageId };
      } else {
        proof.steps[key] = { at: new Date().toISOString(), chain, tx: a.tx };
      }
    }
    save(proof);
    await pause();
  }
  for (const [name, stage] of Object.entries(EXPECT)) {
    if (proof.stages[name] !== stage) {
      proof.failed = `${name} ended as ${proof.stages[name]}, expected ${stage}`;
      shelve(name, proof.failed); // the next run tries this scenario again, and the failed attempt stays on record
      throw new Error(proof.failed);
    }
  }

  // The shop takes out the payment it won, and then tries to refund it as well.
  await waitUntil(unfounded.paidAt + POLICY.lock);
  await step("unfounded.withdraw", async () => ({
    chain: "arc", tx: await send(shop, { ...T, functionName: "withdraw", args: [[BigInt(unfounded.id)], shop.account.address] }),
  }));
  await step("doubleRefund", async () => ({
    chain: "arc", expectedToFail: "AlreadyWithdrawn",
    ...(await sendFailing(shop, { ...T, functionName: "refund", args: [BigInt(unfounded.id)] }, "AlreadyWithdrawn")),
  }));
  await step("balances", async () => {
    const [balance, late_, books] = await Promise.all([
      read(protocol, "balances", [T.address]), read(protocol, "payments", [BigInt(late.id)]), read(seat, "accounting"),
    ]);
    if (balance !== AMOUNT || late_[5] || !books[4]) throw new Error("The balances do not match the scenarios");
    return { chain: "arc", tillBalance: String(balance), note: "exactly the one payment that nobody disputed in time" };
  });
  delete proof.failed;
  proof.finishedAt = new Date().toISOString();
  save(proof);
  return proof;
}
