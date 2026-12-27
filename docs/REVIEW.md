# Attack review

Written by the builder as a hostile reader, before any live run. It is not an independent audit. A finding counts only with a failing test or a line in the real protocol's source. Tests named here are in `tests/`.

## Findings, all fixed

| # | Finding | Effect | Fix and test |
|---|---|---|---|
| 1 | The court fenced off runs of `<` and `>` in the prompt but looked for quotes in the unfenced text | A shop could write `refunded >> within >> 14 days`. No quote would ever match, every ruling would be UNCLEAR, and the shop's own default would win | One cleaned text for prompt and quotes, `fenced` in the court; `test_brackets_in_a_text_do_not_make_it_unquotable` |
| 2 | The search for the cited policy sentence compared byte by byte | With a policy of endless repeats a claim ran out of gas (more than 50 million) | Comparison by hash, `Text.contains`; about 1.9 million gas in the worst case; `the longest texts still fit into a block` |
| 3 | The buyer writes the order reference, and it stood among the facts that may be quoted as evidence | An order called "The download does not open" would have been evidence | Excluded from sources; `test_the_order_reference_is_not_evidence` |
| 4 | The filter for text that addresses the judge matched "You must return the item" | Ordinary policies could not be quoted | Narrower filter; `test_a_policy_may_say_you_must_return_the_item` |
| 5 | The keeper's limit per shop also counted cases that already had a ruling | Three stuck messages of one shop blocked its next cases | Counted only when a ruling is asked for; `strangers cannot drain the keeper` |
| 6 | The page kept its transaction lock while it reloaded data | A second action right after the first did nothing and said nothing | Lock released on success, and a busy page says so; `tests/browser.mjs` |
| 7 | Two rules had no test that needed them: a repeated ruling must not be stored as late, and the bond must come back without a second ruling where the first ruling equals the default | None yet, but a later change could have broken them unseen | Found by the deliberate breaks; both have a test now |

## In Circle's protocol, confirmed in Solidity

All four points of `tests/evm/protocol.test.mjs`. The first, a refund after a withdrawal, was public before this project: circlefin/refund-protocol#18 and circlefin/arc-escrow#40. Tillback claims no discovery.

## Ideas that did not work

- **A shop shortens its lock after a sale.** A payment keeps the release time it was made with.
- **A shop withdraws before a claim.** The claim window ends at least ten minutes before the release.
- **A buyer moves `refundTo` during a claim.** The refund goes there. Only the holder of the refund address can change it.
- **Someone pays the seat inside the protocol, so that its balance covers refunds and creates debts.** The seat refunds only if the Till's own balance covers the amount and nothing was withdrawn. That money is then lost to the sender.
- **A useless page as a way to a better default.** A side cites a page of 100,000 characters to avoid a clear ruling. The ruling is replaced by UNCLEAR only if the default gives the same result for the money.
- **A stranger uses up the three looks at a page that is down.** They are ten minutes apart. The side that relies on a page can save it first, and can appeal.
- **A shop appeals to gain time and refunds just before it loses.** The bond is forfeited, whenever it is settled.
- **Many messages through the open outbox.** Only messages of the pinned court are carried, and only for an open round.
- **Taking over the Mailbox between its creation and its set-up.** Its owner cannot change the seat's own ISM.

## Open, by design or for now

- One Hyperlane validator key can forge rulings within the limits in the README.
- A shop can show validators another page than the public. Saved copies and appeals help, but do not cure it.
- Validators trust the Arc node they are given. Up to three nodes can be required to agree.
- Two pages on one host whose addresses differ only in capital letters or a final slash count as one; the first one cited is read.
- A shop can pay itself and claim against itself. Its numbers then look busy. The page shows how many different buyers claimed.
- The court's reading of real policies by real models has been tested with stand-ins only until `2 Prove` has run.
- Policies must be plain ASCII. That removes a class of tricks and also most languages.

## The 35 earlier bugs, one by one

| # | State | Where |
|---|---|---|
| 1 | fixed | `Text._checkHost`, court `page_url`: lowercase ASCII only; U+017F and U+212A tested in both |
| 2 | fixed | same functions: last label starts with a letter; no user info, port or raw IP |
| 3 | does not apply | no rule counts independent sources; hosts must match the policy exactly |
| 4 | fixed | `Text._checkLink` refuses `//`, `/.`, `?`, `%`; court `page_key` reads one page once |
| 5 | fixed | court `citable`: words of the link become a break, never a join |
| 6 | fixed | court `fenced`: one step for every run of angle brackets |
| 7 | fixed | all chain text is printable ASCII (`Text.check`); `plain` puts every text on one line |
| 8 | fixed | court `fact_lines`: amount, dates, spans, who answered, counted by code |
| 9 | fixed | `openClaim`, `Checkout.pay`, `_outcome`: money, time and order never reach the model |
| 10 | fixed | court `well_formed` and `stands`: exact shape, every quote checked by every validator |
| 11 | fixed | `examine` compares verdict, page codes and the retry flag exactly; no thresholds exist |
| 12 | fixed | `load_pages`, `settle_reason`: a long page is not used and is named; nothing is cut |
| 13 | fixed | `MAX_LOOKS`, `LOOK_GAP`: three looks, ten minutes apart |
| 14 | fixed | `save_page` stores the text in the court; without a saved copy the side that cited the page carries the risk |
| 15 | fixed | `decode_brief`: strict decoding, bad text counts as empty; token names are not read |
| 16 | fixed | bounds in `TillFactory`, `Checkout`, `TillbackSeat` constructor and `Text` |
| 17 | fixed | page `load` and keeper `allIds`: open cases are never cut, and a cut list says so |
| 18 | fixed | one claim and one appeal per payment, one answer, one reply; no side can use the other's |
| 19 | fixed | keeper budgets per run and per shop, bigger payments first |
| 20 | fixed | `digest` binds chain, seat, payment, round, order, policy and texts; compared on arrival; payment read again in `execute` |
| 21 | fixed | the answer and reply windows start with the step before them; an answer in the last second can be met in the appeal |
| 22 | fixed | `_outcome` and `stage`: state is computed from fixed times, one stage at any second |
| 23 | fixed | messages leave GenLayer only after finalization; only their arrival starts the appeal window |
| 24 | fixed | a late ruling is stored as `lateVerdict` and moves nothing |
| 25 | fixed | claims, appeals and owed refunds expire; approvals are exact and can be removed |
| 26 | fixed | `MIN_AMOUNT` 0.10 USDC |
| 27 | fixed | one payment per shop, buyer and order; one case per payment |
| 28 | fixed | forfeited bonds stay locked for good |
| 29 | fixed | refunds, withdrawals and bonds are separate pulls |
| 30 | fixed | the seat refuses value; the outbox keeps a message it cannot send, tested with a Mailbox that refuses it |
| 31 | fixed | `accounting()` and all protocol balances checked after each of 750 random steps |
| 32 | fixed | addresses come only from `deployment.json`; no link and no setting changes them |
| 33 | fixed | page reads `decimals()` |
| 34 | fixed | exact approvals, shown before signing, removable in the wallet menu |
| 35 | fixed | `tests/page.test.mjs` compares encoder and ABIs with genlayer-js 2.2.0 and the compiled contracts |
