import fs from "node:fs";
import path from "node:path";
import { formatEther, formatUnits, parseEther, parseUnits } from "viem";
import { ROOT, compile } from "./compile.mjs";
import { Court } from "./court.mjs";
import { ARC, GENLAYER, arcClient, arcWallet, assertChains, create, glClient, glWallet, keyFor, loadDeployment, loadJson, log, same, saveDeployment, send } from "./net.mjs";
import { deployHyperlane, deployTillback } from "./stack.mjs";
import { checkVendor } from "./vendor.mjs";

const gl = glClient(), arc = arcClient();
await assertChains(gl, arc);
const { problems } = checkVendor();
if (problems.length) throw new Error(problems.join("\n"));
const key = keyFor("main"), onGl = glWallet(key), onArc = arcWallet(key);
const me = onArc.account.address;
const d = loadDeployment();
const [gen, usdc] = await Promise.all([gl.getBalance({ address: me }), arc.getBalance({ address: me })]);
log("wallet", me, formatEther(gen), "GEN", formatUnits(usdc, 18), "USDC");
if (!d.complete && gen < parseEther(process.env.MIN_GEN || "3")) throw new Error(`Get GEN for ${me} at https://testnet-faucet.genlayer.foundation`);
if (!d.complete && usdc < parseUnits(process.env.MIN_USDC || "8", 18)) throw new Error(`Get Arc Testnet USDC for ${me} at https://faucet.circle.com`);

const built = compile();
// Every finished step is saved, so running again continues where the last run stopped.
const step = async (name, run) => {
  if (d[name]) {
    log(name, "already done");
    return d[name];
  }
  d[name] = await run();
  saveDeployment(d);
  log(name, d[name].address ?? d[name].tx ?? "");
  return d[name];
};

await step("outbox", () => create(gl, onGl, built.outbox, [GENLAYER.mailbox]));

// A Hyperlane deployment for Arc Testnet from a sister project may be reused, after its code and settings are checked.
const shared = loadJson(path.join(ROOT, "hyperlane", "arc-hyperlane.json"), null);
if (shared && !d.mailbox) {
  const code = async (a) => (await arc.getCode({ address: a })) ?? "0x";
  const ism = { address: shared.ism, abi: built.ism.abi };
  const [validators, threshold] = await arc.readContract({ ...ism, functionName: "validatorsAndThreshold", args: ["0x"] });
  const domain = await arc.readContract({ address: shared.mailbox, abi: built.mailbox.abi, functionName: "localDomain" });
  const official = await arc.readContract({ address: shared.ismFactory, abi: built.ismFactory.abi, functionName: "getAddress", args: [[GENLAYER.validator], 1] });
  // Immutable values are written into the runtime code, so the length is compared here and the meaning by the calls.
  const lengths = [[shared.mailbox, "mailbox"], [shared.merkleHook, "merkleHook"], [shared.ismFactory, "ismFactory"]];
  for (const [address, name] of lengths) if ((await code(address)).length !== built[name].runtime.length) throw new Error(`arc-hyperlane.json: ${name} has other code`);
  if (domain !== 5042002 || threshold !== 1 || validators.length !== 1 || !same(validators[0], GENLAYER.validator) || !same(official, shared.ism)) throw new Error("arc-hyperlane.json does not have the expected settings");
  for (const name of ["mailbox", "merkleHook", "ismFactory", "ism"]) d[name] = { address: shared[name], reused: true };
  d.mailboxInit = { reused: true };
  saveDeployment(d);
}
await deployHyperlane({ pub: arc, wallet: onArc, built, step, validators: [GENLAYER.validator] });
await deployTillback({ pub: arc, wallet: onArc, built, step, mailbox: d.mailbox.address, ism: d.ism.address, outbox: d.outbox.address, token: ARC.usdc });

if (!d.court) {
  const court = new Court({ key, pub: gl });
  if (!d.courtTx) {
    const rpcs = [ARC.rpc, ...(process.env.ARC_RPC_SECOND ? [process.env.ARC_RPC_SECOND] : [])].join(",");
    d.courtTx = await court.deploy(fs.readFileSync(path.join(ROOT, "contracts", "tillback_court.py"), "utf8"), [d.outbox.address, d.seat.address, rpcs]);
    saveDeployment(d);
  }
  // The seat accepts a court only once, so its address is fixed only after finalization.
  try {
    d.court = { address: await court.addressFromDeploy(d.courtTx), tx: d.courtTx };
  } catch (e) {
    if (String(e.message).startsWith("Failed:")) delete d.courtTx;
    saveDeployment(d);
    throw e;
  }
  delete d.courtTx;
  saveDeployment(d);
}
log("court", d.court.address);
const config = await new Court({ address: d.court.address, pub: gl }).waitReadable();
if (!same(config.seat, d.seat.address) || !same(config.outbox, d.outbox.address)) throw new Error("The court points at another seat or outbox");
const seat = { address: d.seat.address, abi: built.seat.abi };
await step("setCourt", async () => ({ tx: (await send(arc, onArc, { ...seat, functionName: "setCourt", args: [d.court.address] })).hash }));

const read = (k, abi, functionName, args = []) => arc.readContract({ address: d[k].address, abi, functionName, args });
const ok = [
  same(await read("seat", built.seat.abi, "court"), d.court.address),
  same(await read("seat", built.seat.abi, "interchainSecurityModule"), d.ism.address),
  same(await read("protocol", built.protocol.abi, "arbiter"), d.seat.address),
  same(await read("protocol", built.protocol.abi, "fiatToken"), ARC.usdc),
  same(await read("mailbox", built.mailbox.abi, "recipientIsm", [d.seat.address]), d.ism.address),
];
if (ok.includes(false)) throw new Error(`The deployment is not wired as expected: ${ok}`);
d.complete = true;
saveDeployment(d);
fs.writeFileSync(path.join(ROOT, "deployment.json"), `${JSON.stringify({
  seat: d.seat.address, protocol: d.protocol.address, factory: d.factory.address, checkout: d.checkout.address, mailbox: d.mailbox.address,
  ism: d.ism.address, usdc: ARC.usdc, outbox: d.outbox.address, court: d.court.address, outboxBlock: d.outbox.block,
}, null, 2)}\n`);
fs.writeFileSync(path.join(ROOT, "deployments", "arc-hyperlane.json"), `${JSON.stringify({
  mailbox: d.mailbox.address, merkleHook: d.merkleHook.address, ismFactory: d.ismFactory.address, ism: d.ism.address, validators: [GENLAYER.validator], threshold: 1,
}, null, 2)}\n`);
log("done", `${ARC.explorer}/address/${d.seat.address}`);
