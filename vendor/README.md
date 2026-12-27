# Third-party code

Every file here is byte for byte the file of the original repository at the commit in `MANIFEST.json`. `npm run vendor` compares the git object ids with the original repositories; CI does this on every run. Only the files that the build needs are included.

| Folder | Origin | Licence |
|---|---|---|
| `refund-protocol/` | circlefin/refund-protocol | Apache 2.0, see `refund-protocol/LICENSE` |
| `refund-protocol/lib/openzeppelin-contracts/` | OpenZeppelin/openzeppelin-contracts, the commit pinned by Circle | MIT, see `LICENSE` there |
| `hyperlane/` | hyperlane-xyz/hyperlane-monorepo, the commit of CLI 46.0.0 | MIT or Apache 2.0 as marked in each file, see `hyperlane/LICENSE.md` |
| `hyperlane/dependencies/` | OpenZeppelin 4.9.3 and its upgradeable version | MIT, see `LICENSE` there |
| `genlayer-hyperlane/` | genlayer-foundation/genlayer-hyperlane | MIT, see `genlayer-hyperlane/LICENSE` |

`index.html` contains a few functions of viem 2 and the noble libraries under it (MIT).
