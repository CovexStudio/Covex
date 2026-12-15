# covenant/ - on-chain covenant testing, in one place

Everything an operator touches to prove Covex covenants against a **real node with real
funds** lives in this folder.

**Two standing policies, both deliberate:**
1. **MAINNET ONLY, always.** Nothing in this codebase talks to a testnet node. A test spends
   real KAS against the live mainnet node or it does not run.
2. **MANUAL ONLY.** There is no timer, no cron, no loop. A test spends real KAS exactly when
   a human runs it - normally from the TUI.

| File | What it is |
|---|---|
| `tui.sh` | **The way you run things.** Menu of covenant tests, wallet switch (dev-1/dev-2), live node verdict, run / dry-run, latest receipt viewer. |
| `run-mainnet-test.sh` | The runner the TUI drives (also usable directly). Loads env automatically, preflights node sync, resolves the selected wallet, runs the chosen cargo test with live txid output. |
| `onchain_mainnet.rs` | The hashlock covenant proof (Rust), hooked into the bin via `#[path]` at the bottom of `backend/src/covenant_builder.rs` - the two must be committed together. `#[ignore]`d so plain `cargo test` never runs it. |
| `onchain_suite.rs` | The rest of the suite, one decisive proof per covenant kind: **singlesig** (wrong-key reject), **timelock/CLTV** (too-early reject, ~1 min), **relative timelock/CSV** (fresh-UTXO reject, ~1 min), **2-of-2 multisig** (single-sig reject; both wallets co-sign), **HTLC** (forged-preimage reject), **deadman** (heir-too-early reject), **the BINARY SELECT** (the external oracle service's commit-reveal scheme; the losing wallet cannot claim with the PUBLIC secret), and **the table-model settlement** (both wallets stake pools into one market covenant; the oracle resolves; ONE atomic tx sweeps both pools to the winner with the 2% protocol fee output carved out). Every reject-proof must be script-caused; fee complaints are retried away and never count. |
| `onchain_family_a.rs` | Family A of the covenant expansion roster: **timedecay ladder** (3-of-3 now / 2-of-3 at H1 / 1-of-3 at H2; pre-H1 decay reject), **inheritance ladder** (owner / heirs 2-of-3 at T1 / executor at T2; heirs-early reject) [2W], **cosigner escape** (2-of-2 or user alone after CSV aging; fresh-solo reject) [2W], **vesting tranches** (two tranches: early-claim reject, clawback spend, post-unlock claim), **cancelable payment** (early-receiver reject, sender revoke), plus the two REFUND DEBTS: the HTLC CLTV refund and the binary select CSV refund, each spent on mainnet for the first time. Every kind's deepest branch is a standard-opcode escape hatch. |
| `onchain_family_b.rs` | Family B, the hash-based commit-reveal kinds: **oracle selector k=3** (revealed-secret-wrong-key reject, winner claim), **equivocation slash** (single-preimage reject, both-preimages slash; the slash branch is keyless and mempool-snipeable BY DESIGN - the caveat prints in the banner and lands in the receipt), **routed HTLC** (OpSHA256 hop with CSV refund), **puzzle bounty** (keyless claim; same snipe caveat), **oracle consensus 2-of-3** (bool sum via OpAdd; 1-of-3 reject, 2-of-3 claim). No maturity waits anywhere; every kind's CSV tail is its engine-proven escape hatch. |
| `node-health.sh` | Canonical box health check. Loud failures, nonzero exit - a blank line is a bug. |
| `receipts/` | One JSON receipt per run: every txid + explorer URL. Gitignored. |
| `.env` (optional) | Working-dir env override, gitignored. The canonical env lives in `/etc/covex/onchain-test.env`. |

## What a run proves

The hashlock test (`covenant_onchain_mainnet`) is a three-act consensus proof: **DEPLOY**
0.05 KAS into `OpBlake2b <h32> OpEqualVerify <xonly> OpCheckSig`; submit a forged-preimage
spend the node **must REJECT** (rejected txs never exist on-chain - cost 0); **CLAIM** with
the real preimage + signature, which the node **must ACCEPT**, returning the stake to the
signing wallet. Net cost: the node's required fees for the two accepted txs - the test parses
the node's own "required amount of N" fee policy and pays exactly N (observed ~0.004 KAS/run
at this node's relay policy). A fee-caused rejection of the forged spend is treated as
INCONCLUSIVE, never as the proof - the reject verdict must come from the covenant script.
Recovery data (preimage + redeem hex) prints
before any KAS moves, so a mid-run crash can never strand the stake. Every accepted txid
prints immediately with its `https://explorer.kaspa.org/txs/<txid>` link, and the deploy also
lands in Covex's own index once the crawler sees it.

## One-time setup (already scaffolded on the box)

`/etc/covex/onchain-test.env` (root:root 0600) holds the standing authorization: both dev
wallet keys - each either inline (`COVEX_DEV_WALLET_N_KEY=<hex>`) or as a path to a
root-readable file holding the hex (`COVEX_DEV_WALLET_N_KEY_FILE=/path`) - plus the two ack
strings. Paste the keys once; never anywhere else, never committed. The runner and TUI load
it automatically (shell exports still win; `covenant/.env` beats it for local experiments).

## Running

The box copy lives in the ISOLATED testing environment `/opt/covenant-testing` - deliberately
separate from the website/autodeploy tree (which force-checkouts and git-cleans itself, and
must never carry hand-written changes):

```
cd /opt/covenant-testing && sudo covenant/tui.sh
```

Pick the test, pick the wallet, `[d]` dry-run to check wiring (0 KAS), `[enter]` to run for
real, `[v]` to review the receipt, then verify each txid on the explorer. Direct invocation
works too: `covenant/run-mainnet-test.sh [--dry-run] [--wallet 1|2] [TEST_FILTER]`.

The runner refuses to start unless the backend's `/status` says the mainnet node is
connected, unstalled, and 0 DAA behind (the 2026-08-08 `node_tip_frozen` incident shape is
exactly what this catches - verified red against a fixture on the box, 2026-08-14).

## Adding the next covenant test

1. Write `covenant/onchain_<kind>.rs` (mirror the hashlock test's shape: triple env gate,
   preflight asserts, RECOVERY lines first, txids + explorer links, receipt JSON).
2. Hook it with a `#[cfg(test)] #[path = "../../covenant/onchain_<kind>.rs"]` module at the
   bottom of `backend/src/covenant_builder.rs`.
3. Add one line to `NAMES` and `FILTERS` in `tui.sh`.
4. Run `bash scripts/check-covenant-tui-filters.sh`. It fails if a menu filter names no test,
   because `cargo test <filter>` exits 0 having run nothing when the filter matches nothing -
   which would make the TUI report a successful mainnet run that never happened. It grades the
   `[s]` recovery filter too, not just the `FILTERS` array, and it fails a `NAMES`/`FILTERS`
   length skew (selection is by index, so a skew runs the wrong test under a right-looking
   label). The full local gate additionally cross-checks every filter against the release
   build's registered ignored tests, which is what catches an `onchain_<kind>.rs` committed
   without its `#[path]` hook.
5. Regenerate the expansion inventory: `node scripts/generate-covenant-expansion-matrix.mjs`
   (docs/covenant-expansion/roster-matrix.md is generated, never hand-edited).

Next candidates: the KIP-10 output-bound covenants (Crescendo-live on mainnet; a mainnet
lock -> redirect-reject -> valid-spend e2e is exactly what `COVEX_KIP10_BOUND_ENABLED`'s
gate demands - and it is what would make the table model fee route covenant-ENFORCED rather
than demonstrated), plus the remaining kinds: channel, time-decay multisig, and the three
oracle-escrow variants.

**Live external oracle integration for the select:** the select test self-commits in the same exact
scheme by default. To pin a REAL external commitment: `GET /api/hashlocks` on the oracle service
box for the two outcome hashlocks, resolve via `POST /api/resolve`, then export
`COVEX_EXT_ORACLE_H_A`, `COVEX_EXT_ORACLE_H_B`, `COVEX_EXT_ORACLE_SECRET`, `COVEX_EXT_ORACLE_OUTCOME=a|b` before running -
the test then proves the covenant against the published commitment.

## Env reference

| Var | Meaning |
|---|---|
| `COVEX_DEV_WALLET_1_KEY` / `_2_KEY` | Dev wallet secret keys, 64 hex chars (or use the `_KEY_FILE` variants pointing at root-readable files). The Rust test reads wallet 1's var; the runner maps the selected wallet into it. Deliberately NOT routed through `dev_wallets::dev_private_key()` - its mainnet refusal is a production gate that stays intact. |
| `COVEX_ONCHAIN_TEST_ACK` | Must be `yes-run-onchain-tests`. |
| `COVEX_ONCHAIN_TEST_MAINNET_ACK` | Must be `i-understand-this-spends-real-kas`. |
| `KASPA_WRPC_URL_MAINNET` | Node wRPC (borsh) URL. Unset = the runner mirrors the covex-backend systemd env. **There is NO code default**: `wrpc::url_for_network()` reads `KASPA_WRPC_URL_MAINNET`, then falls back to plain `KASPA_WRPC_URL`, and if neither is set it ERRORS rather than guessing a node ("no default; refusing to guess a node for mainnet"). Plain `KASPA_WRPC_URL` is therefore a working fallback on mainnet, not ignored. 16111 is the P2P port - never point RPC at it. |
| `COVEX_ONCHAIN_RECEIPT_DIR` | Where receipts go; defaults to `covenant/receipts/`. |

## Gotchas that already bit once

- The old box health script's sync step failed silently (blank line, exit 0). Everything here
  fails loudly; a blank is a bug.
- **The key is now checked against the committed dev identities before anything signs.** Until
  2026-08-16 the preflight only PRINTED the address derived from `COVEX_DEV_WALLET_1_KEY`, so a
  mistyped or swapped key would have spent from whatever wallet it controlled without refusing -
  while the operating notes claimed a refusal already existed. `refuse_unknown_dev_wallet()` now
  panics unless the derived address is `DEV_WALLET_1_ADDRESS_MAINNET` or
  `DEV_WALLET_2_ADDRESS_MAINNET`, for the counterparty key as well as the primary. Either dev
  wallet is accepted because `--wallet 2` legitimately maps wallet 2 into the primary variable.
  There is no env escape hatch: adding a dev identity is a gated one-line edit to
  `dev_wallets.rs`. Covered by `dev_wallet_identity_tests` in `onchain_mainnet.rs`, which run in
  the ordinary `cargo test --release` (they are not `#[ignore]`d and move no KAS).
- `http://localhost:16111` answers a TCP probe (P2P handshake) but will never speak RPC.
- Deploys are refused while the node is stalled - the same rule that protects auto-deploy.
