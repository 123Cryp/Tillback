# Status

Written on 27 December 2026. Update the second and third list from the Actions tab and `results/`.

## Ran here, on the builder's machine

There was no Anvil on that machine. The EVM tests ran on a small JSON-RPC server around ethereumjs with solc 0.8.28.

- 47 court tests on the offline SDK stand-in.
- 50 EVM tests: Circle's protocol alone, all contracts, and the whole path with the real court file, the real outbox, two Mailboxes, signed checkpoints and the real ISM. The steps of the live proof ran there too, stopped and restarted after every single step.
- Three random sequences of 250 steps with every balance checked after every step.
- 6 page tests, and the page in Chromium at 320, 480, 720, 1024 and 1440 px, light and dark, with a buyer and a shop clicking through payment, claim, answer and a new Till.
- 93 deliberate breaks of the contracts and the court, one at a time. Every one failed a test. Two breaks that first survived led to new tests, and one was replaced because it changed nothing: an order reference is unique per shop and buyer, so the payment id adds no safety of its own to the digest.
- All 56 third-party files compared with their git object ids.

## Ran in CI

- All of the above on Foundry's Anvil 1.11.0 and with npm's packages: court, contracts, whole path, random sequences, page, browser, and all 93 breaks. [Run 52141974107](https://github.com/123Cryp/Tillback/actions/runs/52141974107), commit `9ba5fa1`.
- Payment, claim, default refund and withdrawal on Circle's Arc build of Anvil (Arc Foundry v0.8.0-4) with Arc's own USDC contract, in the same run.
- Third-party files compared with the original repositories.
- `0 Preflight` against the live networks, read only: both chains, creation of every contract in simulated calls, a Hyperlane quote for domain 5042002 (0 GEN), the validator's public signatures, the court loads in the live GenVM, and the message to the outbox is encoded as the outbox expects. [Run 52141973220](https://github.com/123Cryp/Tillback/actions/runs/52141973220).

## Never ran

- Any transaction on a live network: deployment, court, relay, keeper, proof.
- A ruling inside GenVM. In particular reading an Arc node by POST, and real models. The public node that simulates calls reaches no website at all, not even example.com, so this cannot be checked before the first live ruling.
- The Hyperlane CLI with our Arc Testnet deployment. The direct relay that stands behind it ran only with checkpoints signed by a test key.
- What GenLayer does if the fee for the external message is too small. The keeper sends such a ruling again, at most twice.
- An independent audit.
