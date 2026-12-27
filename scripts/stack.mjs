// Deploys the Arc side. The deploy script and the tests run the same steps.
import { zeroAddress } from "viem";
import { ARC_DOMAIN, GENLAYER_DOMAIN } from "./hyperlane.mjs";
import { create, send } from "./net.mjs";

export const HOUR = 3600;
export const RULING_WINDOW = 4 * HOUR;
export const APPEAL_WINDOW = HOUR / 2;

/** An unmodified Mailbox without a proxy, and the message-ID multisig ISM made by Hyperlane's own factory. */
export async function deployHyperlane({ pub, wallet, built, step, validators, threshold = 1, domain = ARC_DOMAIN }) {
  const mailbox = await step("mailbox", () => create(pub, wallet, built.mailbox, [domain]));
  const hook = await step("merkleHook", () => create(pub, wallet, built.merkleHook, [mailbox.address]));
  const factory = await step("ismFactory", () => create(pub, wallet, built.ismFactory));
  const f = { address: factory.address, abi: built.ismFactory.abi };
  const ism = await step("ism", async () => {
    const address = await pub.readContract({ ...f, functionName: "getAddress", args: [validators, threshold] });
    const code = await pub.getCode({ address });
    const tx = code && code !== "0x" ? null : (await send(pub, wallet, { ...f, functionName: "deploy", args: [validators, threshold] })).hash;
    return { address, tx, validators, threshold };
  });
  const box = { address: mailbox.address, abi: built.mailbox.abi };
  await step("mailboxInit", async () => {
    const owner = await pub.readContract({ ...box, functionName: "owner" });
    if (owner !== zeroAddress) return { tx: null, note: "was already initialized" };
    const { hash } = await send(pub, wallet, { ...box, functionName: "initialize", args: [wallet.account.address, ism.address, hook.address, hook.address] });
    return { tx: hash };
  });
  return { mailbox: mailbox.address, ism: ism.address, hook: hook.address };
}

/** Seat, unmodified RefundProtocol with the seat as arbiter, factory and checkout, wired once. */
export async function deployTillback({ pub, wallet, built, step, mailbox, ism, outbox, token, ruling = RULING_WINDOW, appeal = APPEAL_WINDOW }) {
  const seat = await step("seat", () => create(pub, wallet, built.seat, [mailbox, ism, GENLAYER_DOMAIN, outbox, token, BigInt(ruling), BigInt(appeal)]));
  const protocol = await step("protocol", () => create(pub, wallet, built.protocol, [seat.address, token, "Refund Protocol", "1"]));
  const factory = await step("factory", () => create(pub, wallet, built.factory, [protocol.address, seat.address]));
  const checkout = await step("checkout", () => create(pub, wallet, built.checkout, [protocol.address, factory.address]));
  await step("wire", async () => ({
    tx: (await send(pub, wallet, { address: seat.address, abi: built.seat.abi, functionName: "wire", args: [protocol.address, factory.address, checkout.address] })).hash,
  }));
  return { seat: seat.address, protocol: protocol.address, factory: factory.address, checkout: checkout.address };
}
