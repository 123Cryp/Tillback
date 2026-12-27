// Runs only on a local Arc node (arc-anvil --network arc), with Arc's own USDC contract instead of the test token.
// Start it with ARC_ANVIL=arc-anvil. Without that variable it is skipped and says so.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compile } from "../../scripts/compile.mjs";
import { send } from "../../scripts/net.mjs";
import { deployHyperlane, deployTillback, HOUR } from "../../scripts/stack.mjs";
import { CLAUSE, STAGE, account, chain, policy } from "./world.mjs";

const bin = process.env.ARC_ANVIL;
test("payment, claim, default refund and withdrawal with Arc's own USDC", { skip: bin ? false : "no Arc node here" }, async () => {
  const { node, pub, test: clock, wallet } = await chain(8581, 5042002, { bin, args: ["--network", "arc"] });
  try {
    const usdc = "0x3600000000000000000000000000000000000000", built = compile(), step = (_, run) => run();
    const id = await pub.getChainId();
    const [deployer, shop, buyer] = [0, 1, 2].map((i) => { const w = wallet(i); w.chain = { ...w.chain, id }; return w; });
    const token = { address: usdc, abi: built.token.abi };
    const read = (c, functionName, args = []) => pub.readContract({ ...c, functionName, args });
    const run = (who, c, functionName, args) => send(pub, who, { ...c, functionName, args });
    const hyp = await deployHyperlane({ pub, wallet: deployer, built, step, validators: [account(8).address] });
    const at = await deployTillback({ pub, wallet: deployer, built, step, mailbox: hyp.mailbox, ism: hyp.ism, outbox: account(7).address, token: usdc });
    const c = Object.fromEntries(["seat", "protocol", "factory", "checkout"].map((k) => [k, { address: at[k], abi: built[k].abi }]));
    assert.equal(await read(token, "decimals"), 6);
    assert.ok((await read(token, "balanceOf", [buyer.account.address])) > 10_000_000n, "gas coin and token are one balance");
    await run(shop, c.factory, "openTill", ["Arc shop", policy({ lock: HOUR, claimWindow: HOUR / 2, answerWindow: 900, refundByDefault: true, hosts: "" })]);
    const till = { address: await read(c.factory, "tills", [0n]), abi: built.till.abi };
    await run(buyer, token, "approve", [c.checkout.address, 3_000_000n]);
    for (const ref of ["A", "B"]) await run(buyer, c.checkout, "pay", [till.address, 1, 1_500_000n, ref]);
    assert.equal(await read(token, "balanceOf", [c.protocol.address]), 3_000_000n);
    await run(buyer, c.seat, "openClaim", [0n, "A", CLAUSE, "It does not open.", ""]);
    await clock.increaseTime({ seconds: 6 * HOUR });
    await clock.mine({ blocks: 1 });
    assert.equal(STAGE[Number(await read(c.seat, "stage", [0n]))], "RefundDue");
    await run(deployer, c.seat, "execute", [0n]);
    await run(shop, till, "withdraw", [[1n], account(9).address]);
    assert.equal(await read(token, "balanceOf", [c.protocol.address]), 0n);
    assert.equal(await read(token, "balanceOf", [till.address]), 0n);
  } finally {
    node.kill();
  }
});
