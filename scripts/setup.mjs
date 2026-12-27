import path from "node:path";
import { Keeper } from "../keeper/index.mjs";
import { ROOT, compile } from "./compile.mjs";
import { Court } from "./court.mjs";
import { decodeMessage, decodeRuling } from "./hyperlane.mjs";
import { ARC, arcClient, arcWallet, assertChains, glClient, keyFor, loadDeployment, log, send } from "./net.mjs";
import { isDelivered, outgoing, relay, writeRegistry } from "./relay.mjs";

export const STATE_FILE = path.join(ROOT, "build", "keeper.json");

export async function connect({ readOnly = false } = {}) {
  const arc = arcClient(), gl = glClient();
  await assertChains(gl, arc);
  const d = loadDeployment();
  if (!d.complete) throw new Error("Run 1 Deploy first; deployments/testnet.json is not complete");
  const built = compile();
  const at = (name) => ({ address: d[name].address, abi: built[name].abi });
  const key = readOnly ? null : keyFor("main");
  const court = new Court({ key, address: d.court.address, pub: gl });
  return {
    arc, gl, d, built, court,
    seat: at("seat"), protocol: at("protocol"), factory: at("factory"), checkout: at("checkout"), mailbox: at("mailbox"),
    token: { address: ARC.usdc, abi: built.token.abi },
    shop: readOnly ? null : arcWallet(key), buyer: readOnly ? null : arcWallet(keyFor("buyer")),
    // Blocks that were read once are not read again. A small overlap covers a node that lags behind.
    messages: async (state = {}) => {
      const latest = await gl.getBlockNumber();
      const start = state.scannedTo ? BigInt(state.scannedTo) - 50n : BigInt(d.outbox.block);
      const found = await outgoing({ gl, outbox: d.outbox.address, seat: d.seat.address, court: d.court.address, fromBlock: start > 0n ? start : 0n, toBlock: latest });
      state.messages = { ...state.messages, ...Object.fromEntries(found.map((m) => [m.id, { message: m.message, tx: m.tx }])) };
      state.scannedTo = String(latest);
      return Object.values(state.messages).map(({ message, tx }) => { const m = decodeMessage(message); return { ...m, message, tx, ruling: decodeRuling(m.body) }; });
    },
  };
}

export function keeperOf(net, state = {}, options = {}) {
  const { arc, gl, d, seat, checkout, protocol, mailbox, court, shop } = net;
  const registry = writeRegistry({ mailbox: d.mailbox.address, hook: d.merkleHook.address, ismFactory: d.ismFactory.address });
  return new Keeper({
    arc, seat, checkout, protocol, state, log,
    court: {
      ruling: (id, round) => court.ruling(id, round),
      looks: (id, round) => court.looks(id, round),
      decide: (id) => court.write("decide", [id], d.outbox.address),
      resend: (id, round) => court.write("resend", [id, round], d.outbox.address),
    },
    outgoing: () => net.messages(state),
    delivered: (id) => isDelivered(arc, mailbox, id),
    relay: (m) => relay({ gl, arc, wallet: shop, mailbox, m, key: keyFor("main"), registry }),
    send: async (request) => (await send(arc, shop, request)).hash,
    ...options,
  });
}
