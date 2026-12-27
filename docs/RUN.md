# Running it

| Step | Where | What |
|---|---|---|
| Key | Settings, Secrets and variables, Actions | secret `TILLBACK_PRIVATE_KEY`: a new, test-only key |
| Funds | faucet.circle.com (Arc Testnet) and testnet-faucet.genlayer.foundation | at least 20 USDC and 5 GEN for that wallet |
| Check | Actions, `Tests`, then `0 Preflight` | no key needed |
| Deploy | Actions, `1 Deploy` | start again after any failure; finished steps are kept |
| Proof | Actions, `2 Prove` | two to four hours; start again after any failure |
| Page | Settings, Pages, branch `main`, folder `/` | reads `deployment.json` and `results/proof.json` |
| Keeper | Actions, `Keeper` | by hand, or hourly with the variable `KEEPER_ENABLED` = `true` |

Optional variables: `ARC_RPC`, `ARC_RPC_SECOND` (a second Arc node that must agree with the first), `LEADER_TIME_UNITS`, `VALIDATOR_TIME_UNITS`.

`arc-hyperlane.json` of a sister project goes to `hyperlane/arc-hyperlane.json` before `1 Deploy`. The script checks its code and settings first.

Saving a page in the court is not possible from the page yet. Call `save_page` with the link from GenLayer's own tools.

The proof derives a second wallet, the buyer, from the same secret. It gets 5 USDC from the first.
