# How Tillback uses Arc and USDC

Tillback puts a contract in the arbiter seat of Circle's Refund Protocol on Arc Testnet (chain id 5042002). The protocol is deployed from Circle's unmodified source and holds real testnet USDC at `0x3600000000000000000000000000000000000000`.

**One coin.** Buyers pay in USDC, appeal bonds are in USDC, and gas on Arc is USDC. A buyer never needs a second token. The contracts use only the ERC-20 view with 6 decimals and refuse native value, so the 18-decimal gas view is never mixed with amounts. The page reads the decimals from the token, asks for approvals of the exact amount, and lets the user remove what is left.

**Final blocks.** A block on Arc is final once it exists. Each GenLayer validator therefore reads the case with its own `eth_call` at one block number chosen by the leader and accepts only identical bytes, together with the chain id. No relayer reports what happened on Arc.

**Blocklist.** Transfers to or from a blocked address revert. Every payout stands alone: a blocked buyer holds up only their own refund, can name another refund address in the protocol, and after 30 days the refund expires. A shop can take its money out to any address, and bonds are pulled by their owner.

**Fees and time.** Transactions start at 25 gwei or more, because Arc drops cheaper ones without a receipt. Nothing uses `PREVRANDAO`. Several blocks can share a timestamp; every deadline is a comparison with one fixed second, so that changes nothing.

**Hyperlane.** Arc Testnet has no entry in Hyperlane's public registry (checked on 27 December 2026). `1 Deploy` therefore deploys an unmodified Mailbox and a message-ID multisig ISM that trusts the announced validator of GenLayer Chain Testnet. The addresses are written to `deployments/arc-hyperlane.json` so that sister projects can check and reuse them.

**Tests.** CI repeats payment, claim, refund and withdrawal on Circle's Arc build of Anvil with Arc's own USDC contract, if that build installs. `docs/STATUS.md` says what has really run.
