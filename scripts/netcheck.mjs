// Needs no key and sends nothing. Asks the live GenVM which Arc endpoints its web module can reach, and how.
import fs from "node:fs";
import path from "node:path";
import { abi as glAbi } from "genlayer-js";
import { zeroAddress } from "viem";
import { ROOT } from "./compile.mjs";
import { GENLAYER } from "./net.mjs";

const code = fs.readFileSync(path.join(ROOT, "contracts", "tillback_court.py"), "utf8");
const head = code.slice(0, code.indexOf("class TillbackCourt"));
const urls = (process.env.URLS || [
  "https://rpc.testnet.arc.io", "https://rpc.testnet.arc.io/", "https://rpc.testnet.arc.network", "https://rpc.blockdaemon.testnet.arc.io", "https://rpc.blockdaemon.testnet.arc.network",
  "https://rpc.drpc.testnet.arc.io", "https://rpc.drpc.testnet.arc.network", "https://rpc.quicknode.testnet.arc.io", "https://rpc.quicknode.testnet.arc.network",
  "https://arc-testnet.drpc.org", "https://5042002.rpc.thirdweb.com", "https://ethereum-rpc.publicnode.com",
].join(",")).split(",");
const probe = async (label, expr) => {
  const body = `
class C(gl.contract.Contract):
    a: str

    def __init__(self):
        def look():
            try:
                return str(${expr})[:200]
            except Exception as e:
                return "ERR " + type(e).__name__ + " " + str(e)[:300]
        raise gl.vm.UserError("got=" + gl.vm.run_nondet(look, lambda res: True))
`;
  const data = glAbi.transactions.serialize([head + body, glAbi.calldata.encode(glAbi.calldata.makeCalldataObject(undefined, [], undefined)), false]);
  const res = await (await fetch(GENLAYER.node, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "gen_call", params: [{ type: "deploy", from: zeroAddress, to: zeroAddress, data, value: "0x0", transaction_hash_variant: "latest-nonfinal" }] }) })).json();
  const text = Buffer.from(res.error?.data ?? "", "hex").toString("latin1");
  console.log(label.padEnd(70), text.includes("got=") ? text.slice(text.indexOf("got=") + 4) : `?? ${String(res.error?.message ?? JSON.stringify(res)).slice(-300)}`);
};
for (const url of urls) {
  await probe(`POST ${url}`, `rpc("${url}", "eth_chainId", [])`);
  const direct = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' }).then(async (r) => `${r.status} ${(await r.text()).slice(0, 80)}`, (e) => `ERR ${e.cause?.code ?? e.message}`);
  console.log(`     from this runner: ${direct}`);
}
await probe("GET https://example.com", 'gl.nondet.web.request("https://example.com/", method="GET").status');
await probe("GET https://raw.githubusercontent.com evidence", `fetch("https://raw.githubusercontent.com/123Cryp/Tillback/main/evidence/order-owed.txt")`);
await probe("GET https://rpc.testnet.arc.io", 'gl.nondet.web.request("https://rpc.testnet.arc.io/", method="GET").status');
await probe("GET https://testnet.arcscan.app/api/v2/stats", 'gl.nondet.web.request("https://testnet.arcscan.app/api/v2/stats", method="GET").status');
await probe("POST https://testnet.arcscan.app/api/eth-rpc", 'rpc("https://testnet.arcscan.app/api/eth-rpc", "eth_blockNumber", [])');
await probe("POST https://rpc.testnet-chain.genlayer.com", 'rpc("https://rpc.testnet-chain.genlayer.com", "eth_chainId", [])');
