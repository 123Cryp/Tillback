import fs from "node:fs";
import path from "node:path";
import { createPublicClient, createWalletClient, defineChain, http, keccak256, parseGwei } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { ROOT } from "./compile.mjs";

export const GENLAYER = {
  rpc: process.env.CHAIN_RPC || "https://rpc.testnet-chain.genlayer.com",
  node: process.env.GENLAYER_NODE || "https://rpc.bradbury.genlayer.com",
  explorer: "https://scan.testnet-chain.genlayer.com",
  mailbox: "0x6Ee210B4c78D03cE422da56ccfA7f89e7bCfDc38",
  merkleHook: "0x667DE0814C8f9B8e25a10182933dD573A6C21bbE",
  announce: "0xD9f49f81e03521cF3B258BeED26aDaDAbDA370D4",
  validator: "0xDdbA11D7654D35750294515f6a708cF2E1A115EF",
};
export const ARC = {
  rpc: process.env.ARC_RPC || "https://rpc.testnet.arc.io",
  explorer: "https://testnet.arcscan.app",
  usdc: "0x3600000000000000000000000000000000000000",
};
// Both GenLayer testnets answer with chain id 4221, and so did retired ones. Block zero tells them apart.
const GENESIS = "0x17d89764d4f4f963158fc4c5e8f2cb670c2837740b35f37081c12860c3df97e4";

export const glChain = defineChain({
  id: 4221, name: "GenLayer Chain Testnet", nativeCurrency: { name: "GEN", symbol: "GEN", decimals: 18 },
  rpcUrls: { default: { http: [GENLAYER.rpc] } },
});
export const arcChain = defineChain({
  id: 5042002, name: "Arc Testnet", nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
  rpcUrls: { default: { http: [ARC.rpc] } }, blockExplorers: { default: { name: "ArcScan", url: ARC.explorer } },
});

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
export const json = (v) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x), 2);
export const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

const clientOf = (chain, rpc) => createPublicClient({ chain, transport: http(rpc, { retryCount: 5, timeout: 60_000 }) });
export const glClient = () => clientOf(glChain, GENLAYER.rpc);
export const arcClient = () => clientOf(arcChain, ARC.rpc);

export async function assertChains(gl, arc) {
  const [a, b, zero] = await Promise.all([gl.getChainId(), arc.getChainId(), gl.getBlock({ blockNumber: 0n })]);
  if (a !== 4221 || zero.hash !== GENESIS) throw new Error(`Wrong GenLayer chain: id ${a}, block zero ${zero.hash}`);
  if (b !== 5042002) throw new Error(`Wrong Arc chain: id ${b}`);
}

export function mainKey() {
  const raw = (process.env.TILLBACK_PRIVATE_KEY || "").trim();
  const key = raw.startsWith("0x") ? raw : `0x${raw}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error("Set the repository secret TILLBACK_PRIVATE_KEY to the key of a new, test-only wallet");
  return key;
}

/** Test wallets derived from the one secret, so the proof has a real buyer who is not the shop. */
export const keyFor = (role) => (role === "main" ? mainKey() : keccak256(new TextEncoder().encode(`${mainKey()}:${role}`)));

function walletOf(key, chain, rpc) {
  return createWalletClient({ account: privateKeyToAccount(key), chain, transport: http(rpc, { retryCount: 0, timeout: 60_000 }) });
}
export const glWallet = (key) => walletOf(key, glChain, GENLAYER.rpc);
export const arcWallet = (key) => walletOf(key, arcChain, ARC.rpc);

export const loadJson = (file, fallback) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : fallback);
export function saveJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${json(value)}\n`);
}
export const DEPLOYMENT_FILE = path.join(ROOT, "deployments", "testnet.json");
export const PROOF_FILE = path.join(ROOT, "results", "proof.json");
export const loadDeployment = () => loadJson(DEPLOYMENT_FILE, {});
export const saveDeployment = (d) => saveJson(DEPLOYMENT_FILE, d);

/** Arc drops a transaction with less than 20 gwei without any receipt, so the fee always starts above that. */
async function feesOn(pub, chainId) {
  if (chainId !== 5042002) return {};
  const price = await pub.getGasPrice();
  const floor = parseGwei("25");
  const max = price * 2n > floor ? price * 2n : floor;
  return { maxFeePerGas: max, maxPriorityFeePerGas: parseGwei("1") };
}

export async function send(pub, wallet, request) {
  const { request: ready } = await pub.simulateContract({ ...request, account: wallet.account });
  const hash = await wallet.writeContract({ ...ready, ...(await feesOn(pub, wallet.chain.id)) });
  const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
  if (receipt.status !== "success") throw new Error(`${request.functionName} reverted: ${hash}`);
  return { hash, receipt };
}

export async function create(pub, wallet, artifact, args = []) {
  const hash = await wallet.deployContract({ abi: artifact.abi, bytecode: artifact.bytecode, args, ...(await feesOn(pub, wallet.chain.id)) });
  const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
  if (receipt.status !== "success" || !receipt.contractAddress) throw new Error(`Deployment reverted: ${hash}`);
  return { address: receipt.contractAddress, tx: hash, block: receipt.blockNumber.toString() };
}
