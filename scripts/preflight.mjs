// Needs no key and spends nothing. Checks every network assumption that can be checked before a deployment.
import fs from "node:fs";
import path from "node:path";
import { abi as glAbi } from "genlayer-js";
import { encodeDeployData, encodeFunctionData, formatEther, formatGwei, parseAbi, zeroAddress } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { ROOT, compile } from "./compile.mjs";
import { Court } from "./court.mjs";
import { checkpointUrl, encodeEnvelope, encodeRuling } from "./hyperlane.mjs";
import { ARC, GENLAYER, arcClient, assertChains, glClient, json, same } from "./net.mjs";
import { checkVendor } from "./vendor.mjs";

const gl = glClient(), arc = arcClient();
const key = generatePrivateKey(), account = privateKeyToAccount(key).address;
const lines = [];
let failed = 0;
const say = (t) => { console.log(t); lines.push(t); };
// Python errors say what went wrong in their last lines.
const tail = (t) => (t.length > 700 ? `${t.slice(0, 80)} ... ${t.slice(-600)}` : t);
const check = async (name, run, hint = false) => {
  try { say(`PASS ${name}: ${(await run()) ?? "ok"}`); } catch (e) {
    if (!hint) failed++;
    say(`${hint ? "NOTE" : "FAIL"} ${name}: ${tail(String(e.shortMessage ?? e.message))}`);
  }
};
const node = async (method, params) => (await fetch(GENLAYER.node, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json();

await check("both chain ids and GenLayer's block zero", () => assertChains(gl, arc));
await check("gas prices", async () => `GenLayer Chain ${formatGwei(await gl.getGasPrice())} gwei, Arc ${formatGwei(await arc.getGasPrice())} gwei (USDC)`);
await check("USDC on Arc has 6 decimals and one balance with the gas coin", async () => {
  const t = { address: ARC.usdc, abi: parseAbi(["function decimals() view returns (uint8)", "function symbol() view returns (string)"]) };
  const [n, s] = await Promise.all([arc.readContract({ ...t, functionName: "decimals" }), arc.readContract({ ...t, functionName: "symbol" })]);
  if (n !== 6) throw new Error(`${n} decimals`);
  return s;
});
await check("Arc serves state at older blocks, as validators need", async () => {
  const latest = await arc.getBlockNumber();
  for (const back of [2n, 1000n, 12000n]) await arc.readContract({ address: ARC.usdc, abi: parseAbi(["function totalSupply() view returns (uint256)"]), functionName: "totalSupply", blockNumber: latest - back });
  return `block ${latest}`;
});
await check("third-party sources are unmodified", () => {
  const { count, problems } = checkVendor();
  if (problems.length) throw new Error(problems.join("; "));
  return `${count} files`;
});
let built;
await check("contracts compile and fit", () => {
  built = compile();
  for (const [n, a] of Object.entries(built)) if (a.runtimeBytes > 24576) throw new Error(`${n} is too big`);
  return Object.entries(built).map(([n, a]) => `${n} ${a.runtimeBytes}`).join(", ");
});
if (!built) process.exit(1);

// Each of these runs the real creation code on the chain in a simulated call. Nothing is sent.
const runs = (name, pub, args) => check(`${name} can be created`, async () => {
  const a = built[name], data = encodeDeployData({ abi: a.abi, bytecode: a.bytecode, args });
  const out = await pub.call({ account, data });
  const size = ((out.data?.length ?? 2) - 2) / 2;
  if (size !== a.runtimeBytes) throw new Error(`${size} bytes instead of ${a.runtimeBytes}`);
  return `${size} bytes`;
});
await runs("outbox", gl, [GENLAYER.mailbox]);
await runs("mailbox", arc, [5042002]);
await runs("ismFactory", arc, []);
await runs("protocol", arc, [account, ARC.usdc, "Refund Protocol", "1"]);
// Any addresses with code stand in for the Mailbox and the ISM, which do not exist yet.
await runs("seat", arc, [ARC.usdc, ARC.usdc, 4221, account, ARC.usdc, 14400n, 1800n]);

await check("the GenLayer Mailbox takes messages for Arc Testnet", async () => {
  const body = encodeEnvelope({ source: account, payload: encodeRuling(1, 1, 1, 1) });
  const fee = await gl.readContract({ address: GENLAYER.mailbox, abi: parseAbi(["function quoteDispatch(uint32,bytes32,bytes) view returns (uint256)"]), functionName: "quoteDispatch", args: [5042002, `0x${"00".repeat(12)}${account.slice(2)}`, body] });
  return `fee ${formatEther(fee)} GEN${fee ? ". The court forwards the value sent with decide; raise it in scripts/court.mjs" : ""}`;
});
await check("the validator's signatures are public", async () => {
  const [locations] = await gl.readContract({ address: GENLAYER.announce, abi: parseAbi(["function getAnnouncedStorageLocations(address[]) view returns (string[][])"]), functionName: "getAnnouncedStorageLocations", args: [[GENLAYER.validator]] });
  if (!locations.length) throw new Error("nothing announced");
  const url = checkpointUrl(locations.at(-1), 0);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} answers ${res.status}`);
  return locations.at(-1);
});

const court = new Court({ key, pub: gl });
await check("fee estimate for the court deployment", async () => `${formatEther((await court.fees()).feeValue)} GEN`);
await check("fee estimate for a ruling with its message", async () => `${formatEther((await court.fees("0x000000000000000000000000000000000000dEaD")).feeValue)} GEN`);
const code = fs.readFileSync(path.join(ROOT, "contracts", "tillback_court.py"), "utf8");
await check("the court loads in the live GenVM", async () => {
  const { result, error } = await node("gen_getContractSchema", [{ code: Buffer.from(code).toString("base64") }]);
  if (!result) throw new Error(error?.message);
  return Object.keys(result.methods).join(", ");
});
// Simulated deployments run the court's own code in the live GenVM. Nothing is sent.
const simulate = (body) => {
  const source = `${code.slice(0, code.indexOf("class TillbackCourt"))}${body}`;
  const data = glAbi.transactions.serialize([source, glAbi.calldata.encode(glAbi.calldata.makeCalldataObject(undefined, [], undefined)), false]);
  return node("gen_call", [{ type: "deploy", from: account, to: zeroAddress, data, value: "0x0", transaction_hash_variant: "latest-nonfinal" }]);
};
await check("the message to the outbox is encoded as the outbox expects", async () => {
  const { result, error } = await simulate(`
class C(gl.contract.Contract):
    a: str

    def __init__(self):
        Outbox(Address("${GENLAYER.mailbox}")).emit().publish(ARC_CHAIN, Address("${ARC.usdc}"), bytes.fromhex("0102"), Address("${account}"))
`);
  if (!result) throw new Error(error?.message);
  const expected = encodeFunctionData({ abi: built.outbox.abi, functionName: "publish", args: [5042002, ARC.usdc, "0x0102", account] });
  if (!same(result.messages?.[0]?.data, expected)) throw new Error(json(result.messages ?? result));
});
// The public node that simulates calls may have no way out to the web. A well-known page tells the two cases apart.
await check("GenVM can read Arc by POST", async () => {
  const ask = async (expr) => {
    const { error } = await simulate(`
class C(gl.contract.Contract):
    a: str

    def __init__(self):
        out = gl.vm.run_nondet(lambda: str(${expr}), lambda res: True)
        raise gl.vm.UserError("got=" + out)
`);
    return Buffer.from(error?.data ?? "", "hex").toString("latin1");
  };
  if ((await ask(`rpc("${ARC.rpc}", "eth_chainId", [])`)).includes("got=0x4cef52")) return "chain id 5042002";
  if ((await ask('gl.nondet.web.request("https://example.com/", method="GET").status')).includes("got=200")) throw new Error("the node reaches example.com but not Arc. Do not deploy before this is solved");
  throw new Error("this simulating node reaches no website at all, not even example.com, so it says nothing about Arc. The first ruling of 2 Prove is the real test");
}, true);
say(failed ? `${failed} checks failed` : "all checks passed");
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\`\`\`\n${lines.join("\n")}\n\`\`\`\n`);
process.exit(failed ? 1 : 0);
