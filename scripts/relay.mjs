// Carries signed messages from GenLayer Chain to Arc. First choice is the Hyperlane CLI. If the CLI cannot finish, the
// same signed checkpoint is submitted directly to the Mailbox. Neither way can change a message: the seat's ISM checks
// the validator's signature either way, and anyone else can do the same.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { decodeEventLog, parseAbi } from "viem";
import { ROOT } from "./compile.mjs";
import { ARC_DOMAIN, DISPATCH_ABI, GENLAYER_DOMAIN, checkpointUrl, decodeMessage, decodeRuling, readCheckpoint } from "./hyperlane.mjs";
import { ARC, GENLAYER, log, same, send } from "./net.mjs";

export const CLI = "@hyperlane-xyz/cli@46.0.0";
const LOG_SPAN = 9_000n;

/** Every message our outbox sent to the seat, with the ruling inside. Read from the chain, not from our own notes. */
export async function outgoing({ gl, outbox, seat, court, fromBlock, mailbox = GENLAYER.mailbox, toBlock }) {
  const latest = toBlock ?? (await gl.getBlockNumber());
  const out = [];
  for (let from = BigInt(fromBlock); from <= latest; from += LOG_SPAN + 1n) {
    const to = from + LOG_SPAN < latest ? from + LOG_SPAN : latest;
    const logs = await gl.getLogs({ address: mailbox, event: DISPATCH_ABI[0], args: { sender: outbox, destination: ARC_DOMAIN }, fromBlock: from, toBlock: to });
    for (const l of logs) {
      const m = decodeMessage(l.args.message);
      if (!same(m.recipient, seat) || !same(m.sender, outbox)) continue;
      try {
        const ruling = decodeRuling(m.body);
        // The outbox is open to everybody. Only messages of the pinned court are worth any gas.
        if (same(ruling.source, court)) out.push({ ...m, message: l.args.message, tx: l.transactionHash, block: l.blockNumber, ruling });
      } catch { /* not a ruling */ }
    }
  }
  return out;
}

/** The registry folder the CLI reads: Arc Testnet as deployed here, and GenLayer Chain Testnet as published by its foundation. */
export function writeRegistry({ mailbox, hook, ismFactory }) {
  const dir = path.join(ROOT, "build", "registry", "chains", "arctillback");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "metadata.yaml"), [
    "chainId: 5042002", "domainId: 5042002", "name: arctillback", "displayName: Arc Testnet", "protocol: ethereum", "isTestnet: true",
    "nativeToken:", "  name: USDC", "  symbol: USDC", "  decimals: 18", "rpcUrls:", `  - http: ${ARC.rpc}`,
    "blocks:", "  confirmations: 1", "  estimateBlockTime: 1", "  reorgPeriod: 0", "",
  ].join("\n"));
  fs.writeFileSync(path.join(dir, "addresses.yaml"), [
    `mailbox: "${mailbox}"`, `merkleTreeHook: "${hook}"`, `staticMessageIdMultisigIsmFactory: "${ismFactory}"`, "",
  ].join("\n"));
  const gl = path.join(ROOT, "build", "registry", "chains", "genlayertestnet");
  fs.mkdirSync(gl, { recursive: true });
  for (const f of ["metadata.yaml", "addresses.yaml"]) fs.copyFileSync(path.join(ROOT, "hyperlane", "genlayertestnet", f), path.join(gl, f));
  return path.join(ROOT, "build", "registry");
}

export function relayWithCli({ tx, id, key, registry }) {
  execFileSync("npx", ["-y", CLI, "status", "--registry", registry, "--origin", "genlayertestnet", "--dispatchTx", tx, "--id", id, "--relay", "--yes"], {
    stdio: ["ignore", "inherit", "inherit"], timeout: 600_000, env: { ...process.env, HYP_KEY: key },
  });
}

const ANNOUNCE = parseAbi(["function getAnnouncedStorageLocations(address[]) view returns (string[][])"]);

async function fetchCheckpoint({ gl, m }) {
  const receipt = await gl.getTransactionReceipt({ hash: m.tx });
  let index;
  for (const l of receipt.logs.filter((x) => same(x.address, GENLAYER.merkleHook))) {
    try {
      const e = decodeEventLog({ abi: DISPATCH_ABI, data: l.data, topics: l.topics });
      if (e.eventName === "InsertedIntoTree" && e.args.messageId === m.id) index = e.args.index;
    } catch { /* another event */ }
  }
  if (index === undefined) throw new Error(`No merkle tree index for ${m.id}`);
  const [locations] = await gl.readContract({ address: GENLAYER.announce, abi: ANNOUNCE, functionName: "getAnnouncedStorageLocations", args: [[GENLAYER.validator]] });
  const url = checkpointUrl(locations.at(-1), index);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`The validator has not published ${url} yet (${res.status})`);
  return res.json();
}

export async function relayDirect({ gl, arc, wallet, mailbox, m, checkpoint = fetchCheckpoint, tree = GENLAYER.merkleHook, validator = GENLAYER.validator }) {
  const json = await checkpoint({ gl, m });
  const meta = await readCheckpoint(json, { origin: GENLAYER_DOMAIN, tree, messageId: m.id, validator });
  return (await send(arc, wallet, { ...mailbox, functionName: "process", args: [meta, m.message] })).hash;
}

export const isDelivered = (arc, mailbox, id) => arc.readContract({ ...mailbox, functionName: "delivered", args: [id] });

/** Returns the Arc transaction that delivered the message, or null if it was already there. */
export async function relay({ gl, arc, wallet, mailbox, m, key, registry, cli = relayWithCli, ...direct }) {
  if (await isDelivered(arc, mailbox, m.id)) return null;
  if (registry) {
    try {
      cli({ tx: m.tx, id: m.id, key, registry });
    } catch (e) {
      log("the Hyperlane CLI did not finish:", String(e.message).slice(0, 200));
    }
    if (await isDelivered(arc, mailbox, m.id)) return deliveryTx(arc, mailbox, m.id);
  }
  return relayDirect({ gl, arc, wallet, mailbox, m, ...direct });
}

export async function deliveryTx(arc, mailbox, id) {
  const block = await arc.readContract({ ...mailbox, functionName: "processedAt", args: [id] });
  const logs = await arc.getLogs({ address: mailbox.address, event: mailbox.abi.find((x) => x.type === "event" && x.name === "ProcessId"), args: { messageId: id }, fromBlock: BigInt(block), toBlock: BigInt(block) });
  return logs[0]?.transactionHash ?? null;
}
