# Tillback

**Refunds for USDC payments, decided by the shop's own policy and not by a middleman.**

Page: https://123cryp.github.io/Tillback/ · Status of every claim: [docs/STATUS.md](docs/STATUS.md)

**The real protocol and the seat.** Circle's [Refund Protocol](https://github.com/circlefin/refund-protocol) locks USDC payments for a while and gives one **arbiter** the power to refund them. Circle leaves open who that is, and its README warns that an arbiter could take other users' payments through the early withdrawal function. Tillback is a contract for that seat. `RefundProtocol.sol` is deployed **unmodified**, and the seat contract has no function that calls the early withdrawal. It can refund a payment only after its case was decided.

**Why this needs GenLayer.** "Refunded within 14 days if the download does not open" is not something a normal contract can apply. Code decides window, amount, order, and whether money already moved. The rest is one question for GenLayer validators: under this exact policy and these public pages, is the refund owed? They must agree on OWED, NOT_OWED or UNCLEAR, and on a policy sentence and an evidence sentence that stand there word for word.

**Why this needs Arc.** The payments, the bonds and the gas are all USDC, so a buyer needs one coin. A block on Arc is final once it exists, so every validator can read the case at one fixed block and must get exactly the same bytes. See [docs/ARC.md](docs/ARC.md).

**Live proof.** `2 Prove` runs these cases on the live networks and writes every transaction to [results/proof.json](results): an owed refund is paid, an unfounded claim is refused, a silent shop, a late claim refused in code, and a refund after a withdrawal refused. If that file is missing, the proof has not run yet.

**Trust limits, plainly.**
- The Hyperlane route from GenLayer Chain Testnet rests on **one** validator key. Whoever holds it could forge a ruling. A forged ruling can refund a payment that its own buyer has already disputed, up to 200 USDC each, to the address that buyer controls. It can do nothing else.
- Hyperlane has no official deployment on Arc Testnet, so this Mailbox and its security module are our own deployment of Hyperlane's unmodified code.
- Validators read Arc through a public RPC. If only one is set and it lies to all of them, they are misled together. The court can be deployed with up to three that must agree.
- A page on a host the shop controls says what the shop wants. Buyers see the allowed hosts before they pay.
- Testnet only. No independent audit.

## How it works

```
Arc Testnet: Till, Checkout, TillbackSeat (arbiter), Circle's RefundProtocol, USDC
      ^  Hyperlane message, checked by the seat's own multisig ISM     |  validators read the case by JSON-RPC
GenLayer Chain Testnet: GenLayerOutbox  <-  final message  <-  court (Intelligent Contract)
```

1. **A shop opens a Till** with its refund policy as text on chain, a lock, a claim window, a time to answer, allowed evidence hosts, and what happens if a ruling is unclear. The lock is set in the same transaction. A change is a new version; each payment stays bound to the version that was live when it was made.
2. **A buyer pays** through `Checkout`, which records the order reference and the policy version. The money goes to the Till inside Circle's protocol.
3. **The buyer claims once**, with a reason, the policy sentence it rests on and up to three public links. Only that payment is paused. The shop has its published time to answer.
4. **The court rules.** A side's own words are never evidence for that side; a public page, the facts counted by code, or the other side's words are.
5. **The losing side may appeal once** with a bond of 10 percent (0.10 to 20 USDC). The other side can reply. The bond comes back if the result changes, if the second ruling is unclear, or if none arrives. A forfeited bond stays locked for good, so nobody gains from causing it.
6. **The money follows.** Anyone can trigger the refund. If no ruling arrives in time, the published default applies. A refund that cannot be paid for 30 days, for example to a blocked address, expires.

Only **full** refunds exist, because the protocol has no partial ones.

### Every deadline is one switch

| Step | Ends | Then |
|---|---|---|
| Claim | payment + claim window, at least 10 minutes before the release | no claim is possible |
| Answer | claim + the shop's answer time (15 minutes to 7 days) | the court may rule without it |
| First ruling | answer time + 4 hours | the published default applies |
| Appeal | ruling on Arc + 30 minutes | the ruling stands |
| Reply | appeal + the same answer time | the court may rule without it |
| Second ruling | reply time + 4 hours | the first ruling stands, the bond comes back |

A ruling that arrives late is stored and shown, and moves no money.

### Evidence that disappears

A link is read when the court rules. If a page does not answer, the court looks three times, at least ten minutes apart. After that the page counts for nobody, and the ruling names it. A buyer who fears that the shop will take a page down calls `save_page(url)` on the court first and cites `https://host/page#12`, where 12 is the number of the saved copy. A page over 20,000 characters is never cut: it is not used, and the ruling says so.

## What the Till fixes

Tested against Circle's unmodified source in [tests/evm/protocol.test.mjs](tests/evm/protocol.test.mjs):

- `refundByRecipient` does not look at `withdrawnAmount`. A recipient can withdraw a payment and then refund it again out of the balance behind other locked payments; the protocol can then no longer refund those buyers. **Others reported this before us:** [circlefin/refund-protocol#18](https://github.com/circlefin/refund-protocol/pull/18) and [circlefin/arc-escrow#40](https://github.com/circlefin/arc-escrow/issues/40). A Till refuses to refund a payment that was ever withdrawn.
- `refundByArbiter` checks neither the release time nor `withdrawnAmount` and falls back on the arbiter's balance. The seat checks both and holds no balance there.
- Without a lock setting a payment is free at once, and an existing lock cannot be extended. The factory sets it first, and the Till keeps a disputed payment in place.
- The results of transfers are ignored, and Arc reverts for blocked addresses. `Checkout` and the seat compare balances; every payout is separate.

## How it differs

- **[Finne](https://github.com/Finne-Payments/arc-hackathon)** is a dispute desk on Arc for which a human arbiter reads the case and signs. Here no person decides, the protocol is not forked, and the arbiter's other powers do not exist in the contract.
- **RefundPact**, another GenLayer project, is a bond in GEN behind a promise. Tillback holds no promise and no bond for the refund: the payment itself is still there.
- **GenLayer refund courts for x402 agent payments** decide whether an API answer was worth its price inside their own escrow. Tillback is the arbiter of Circle's own protocol and applies the shop's written policy.

## Parts

| Path | What |
|---|---|
| `contracts/TillbackSeat.sol` | the arbiter: cases, deadlines, rulings, bonds |
| `contracts/Till.sol`, `TillFactory.sol`, `Checkout.sol`, `Text.sol` | receiver, policies, payment records, text rules |
| `contracts/tillback_court.py` | the GenLayer court |
| `keeper/`, `scripts/` | keeper, relay, deployment, proof, checks |
| `vendor/` | third-party code, pinned by commit, compared with upstream in CI ([vendor/README.md](vendor/README.md)) |
| `index.html`, `web/` | the page |
| `docs/` | [status](docs/STATUS.md), [attack review](docs/REVIEW.md), [Arc](docs/ARC.md), [running it](docs/RUN.md) |

Run the tests with Node 22, Python 3.12 and Foundry: `npm install`, then `npm run test:court`, `npm run test:evm`, `npm run test:page`, `npm run test:mutation`.

MIT for Tillback's own code. The Refund Protocol is Circle's work under Apache 2.0. Tillback is not affiliated with Circle, Hyperlane or GenLayer.
