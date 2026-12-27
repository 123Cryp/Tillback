// Compiles the unmodified third-party contracts and Tillback's own contracts with one solc version.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const SOLC = "0.8.28";
const CACHE = path.join(ROOT, "build", "contracts.json");
const OZ5 = "vendor/refund-protocol/lib/openzeppelin-contracts";
const OZ4 = "vendor/hyperlane/dependencies";

// EVM version and optimizer runs follow the foundry.toml of each upstream repository.
export const UNITS = [
  {
    base: "vendor/refund-protocol", evm: "cancun", runs: 200, viaIR: false,
    remap: { "@openzeppelin/": `${OZ5}/` },
    entries: { protocol: ["src/RefundProtocol.sol", "RefundProtocol"] },
  },
  {
    base: "vendor/hyperlane", evm: "cancun", runs: 10000, viaIR: false,
    remap: {
      "@openzeppelin/contracts-upgradeable/": `${OZ4}/@openzeppelin-contracts-upgradeable-4.9.3/contracts/`,
      "@openzeppelin/contracts/": `${OZ4}/@openzeppelin-contracts-4.9.3/contracts/`,
    },
    entries: {
      mailbox: ["contracts/Mailbox.sol", "Mailbox"],
      merkleHook: ["contracts/hooks/MerkleTreeHook.sol", "MerkleTreeHook"],
      ismFactory: ["contracts/isms/multisig/StaticMultisigIsm.sol", "StaticMessageIdMultisigIsmFactory"],
      ism: ["contracts/isms/multisig/StaticMultisigIsm.sol", "StaticMessageIdMultisigIsm"],
    },
  },
  {
    base: "vendor/genlayer-hyperlane", evm: "cancun", runs: 200, viaIR: false, remap: {},
    entries: { outbox: ["contracts/src/GenLayerOutbox.sol", "GenLayerOutbox"] },
  },
  {
    base: "contracts", evm: "cancun", runs: 200, viaIR: true, remap: {},
    entries: {
      seat: ["TillbackSeat.sol", "TillbackSeat"],
      factory: ["TillFactory.sol", "TillFactory"],
      till: ["Till.sol", "Till"],
      checkout: ["Checkout.sol", "Checkout"],
      token: ["test/TestUSDC.sol", "TestUSDC"],
      text: ["test/TextProbe.sol", "TextProbe"],
    },
  },
];
export const OWN_UNIT = UNITS.at(-1);

function sourcesOf(unit, overrides = {}) {
  const sources = {};
  const walk = (file) => {
    if (sources[file]) return;
    const content = overrides[file] ?? fs.readFileSync(path.join(ROOT, file), "utf8");
    sources[file] = { content };
    for (const m of content.matchAll(/^\s*(?:import|\}\s*from)\s[^;"']*?["']([^"']+)["']|^import\s+["']([^"']+)["']|from\s+["']([^"']+)["']\s*;/gm)) {
      const target = m[1] ?? m[2] ?? m[3];
      const key = Object.keys(unit.remap).find((k) => target.startsWith(k));
      walk(key ? unit.remap[key] + target.slice(key.length) : path.posix.join(path.posix.dirname(file), target));
    }
  };
  Object.values(unit.entries).forEach(([f]) => walk(`${unit.base}/${f}`));
  return sources;
}

/** Every third-party file that goes into the build. */
export const vendoredSources = () =>
  UNITS.filter((u) => u.base.startsWith("vendor/")).flatMap((u) => Object.keys(sourcesOf(u))).filter((v, i, a) => a.indexOf(v) === i);

function solc(input) {
  // SOLC_DIR may point at a native compiler of the same version. It returns the same bytecode.
  if (process.env.SOLC_DIR) {
    const file = fs.readdirSync(process.env.SOLC_DIR).find((f) => f.includes(`v${SOLC}+`));
    return execFileSync(path.join(process.env.SOLC_DIR, file), ["--standard-json"], { input, maxBuffer: 1 << 28 }).toString();
  }
  return require("solc").compile(input);
}

/** `overrides` maps a file to changed source. Only the mutation test uses it. */
export function compileUnit(unit, overrides = {}) {
  const input = {
    language: "Solidity",
    sources: sourcesOf(unit, overrides),
    settings: {
      optimizer: { enabled: true, runs: unit.runs },
      viaIR: unit.viaIR,
      evmVersion: unit.evm,
      remappings: Object.entries(unit.remap).map(([k, v]) => `${k}=${v}`),
      metadata: { bytecodeHash: "none", appendCBOR: false },
      outputSelection: { "*": { "*": ["abi", "evm.bytecode.object", "evm.deployedBytecode.object", "evm.methodIdentifiers"] } },
    },
  };
  const out = JSON.parse(solc(JSON.stringify(input)));
  const errors = (out.errors ?? []).filter((e) => e.severity === "error");
  if (errors.length) throw new Error(errors.map((e) => e.formattedMessage).join("\n"));
  return Object.fromEntries(Object.entries(unit.entries).map(([name, [file, contract]]) => {
    const c = out.contracts[`${unit.base}/${file}`][contract];
    return [name, {
      abi: c.abi,
      bytecode: `0x${c.evm.bytecode.object}`,
      runtime: `0x${c.evm.deployedBytecode.object}`,
      runtimeBytes: c.evm.deployedBytecode.object.length / 2,
      selectors: c.evm.methodIdentifiers,
    }];
  }));
}

function newest(dir) {
  return Math.max(...fs.readdirSync(path.join(ROOT, dir), { recursive: true }).map((f) => fs.statSync(path.join(ROOT, dir, f)).mtimeMs));
}

export function compile() {
  const changed = Math.max(newest("contracts"), newest("vendor"), fs.statSync(fileURLToPath(import.meta.url)).mtimeMs);
  if (fs.existsSync(CACHE) && fs.statSync(CACHE).mtimeMs > changed) return JSON.parse(fs.readFileSync(CACHE, "utf8"));
  const built = Object.assign({}, ...UNITS.map((u) => compileUnit(u)));
  fs.mkdirSync(path.dirname(CACHE), { recursive: true });
  fs.writeFileSync(CACHE, JSON.stringify(built));
  return built;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const [name, a] of Object.entries(compile())) {
    console.log(name.padEnd(11), String(a.runtimeBytes).padStart(6), "bytes of runtime code");
    if (a.runtimeBytes > 24576) throw new Error(`${name} is over the 24,576 byte limit`);
  }
}
