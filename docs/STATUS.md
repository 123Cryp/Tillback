# Status

Written on 27 December 2026, before the first push. Update the second and third list from the Actions tab and `results/`.

## Ran here, on the builder's machine

There was no Anvil on that machine. The EVM tests ran on a small JSON-RPC server around ethereumjs with solc 0.8.28.

- 47 court tests on the offline SDK stand-in.
- 49 EVM tests: Circle's protocol alone, all contracts, and the whole path with the real court file, the real outbox, two Mailboxes, signed checkpoints and the real ISM. The steps of the live proof ran there too, stopped and restarted after every single step.
- Three random sequences of 250 steps with every balance checked after every step.
- 6 page tests, and the page in Chromium at 320, 480, 720, 1024 and 1440 px, light and dark, with a buyer and a shop clicking through payment, claim, answer and a new Till.
- 93 deliberate breaks of the contracts and the court, one at a time. Every one failed a test. Two breaks that first survived led to new tests, and one was replaced because it changed nothing: an order reference is unique per shop and buyer, so the payment id adds no safety of its own to the digest.
- All 56 third-party files compared with their git object ids.

## Ran in CI

- Nothing yet.

## Never ran

- Anything on a live network: preflight, deployment, court, relay, keeper, proof.
- The court inside GenVM. In particular `gl.nondet.web.request` by POST to an Arc node, and real models.
- The Hyperlane CLI with our Arc Testnet deployment. The direct relay that stands behind it ran only with checkpoints signed by a test key.
- What GenLayer does if the fee for the external message is too small. The keeper sends such a ruling again, at most twice.
- Anything on Arc's own node software or with Arc's own USDC. The CI job `arc` does this if Arc Foundry installs.
- An independent audit.
