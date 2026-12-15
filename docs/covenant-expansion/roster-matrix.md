# Covenant roster expansion - inventory matrix

GENERATED FILE - do not edit. Regenerate with:

    node scripts/generate-covenant-expansion-matrix.mjs

Generated 2026-09-08T18:18:25.534Z at commit c6923c9.

Every cell is derived by scanning the tree: builder functions from
backend/src/covenant_builder.rs, engine test functions from its `mod tests` and
covenant/*.rs, TUI slots from covenant/tui.sh FILTERS, wallet exposure from
MAINNET_CAPABLE_KINDS (site) and NONCUSTODIAL_WALLET_KINDS (spend path).

RECEIPT COLUMN: UNSCANNED-HERE. Receipts are gitignored and live on the box under
covenant/receipts/; run this generator with --receipts <dir> against a copy of that
folder to grade the column. An unscanned column is never reported as "none".

A kind is DONE only when every column is filled AND the receipt is explorer-verified;
an engine green is evidence, a mainnet receipt is proof.

| id | kind | builder fn | engine tests | TUI slot | mainnet receipt | wallet exposure | note |
|---|---|---|---|---|---|---|---|
| A1 | decaying-multisig | redeem_timedecay_multisig | 3 fn(s): timedecay_multisig_now_and_after_timeout, timedecay_ladder_three_rungs, mainnet_covenant_timedecay_ladder_reject_then_claim | mainnet_covenant_timedecay | UNSCANNED-HERE | site:no spend:no | builder pre-exists; start from prove, not build |
| A2 | inheritance-ladder | redeem_inheritance_ladder | 2 fn(s): inheritance_ladder_owner_heirs_executor, mainnet_covenant_inheritance_ladder_reject_then_claim | mainnet_covenant_inheritance | UNSCANNED-HERE | site:no spend:no |  |
| A3 | cosigner-escape-hatch | redeem_cosigner_escape | 2 fn(s): cosigner_escape_cooperative_and_solo, mainnet_covenant_cosigner_escape_reject_then_claim | mainnet_covenant_cosigner_escape | UNSCANNED-HERE | site:no spend:no |  |
| A4 | vesting-tranches | redeem_vesting_tranche | 2 fn(s): vesting_tranche_clawback_and_unlock, mainnet_covenant_vesting_tranches_reject_claw_claim | mainnet_covenant_vesting | UNSCANNED-HERE | site:no spend:no |  |
| A5 | cancelable-payment | redeem_cancelable_payment | 2 fn(s): cancelable_payment_revoke_and_claim, mainnet_covenant_cancelable_payment_reject_then_revoke | mainnet_covenant_cancelable | UNSCANNED-HERE | site:no spend:no |  |
| A-debt-1 | htlc CLTV refund branch spent on mainnet | redeem_htlc | 4 fn(s): htlc_claim_and_refund_branches, routed_htlc_sha256_claim_and_csv_refund, noncustodial_htlc_claim_and_refund, ... | mainnet_covenant_htlc, mainnet_covenant_refund_debt_htlc, mainnet_covenant_routed_htlc | UNSCANNED-HERE | site:no spend:yes | builder and TUI slot exist; the DEBT is a mainnet receipt for the refund branch |
| A-debt-2 | binary select CSV refund branch spent on mainnet | redeem_binary_oracle_select | 2 fn(s): binary_oracle_select_routes_by_revealed_secret, mainnet_covenant_refund_debt_select_csv | mainnet_covenant_binary_select, mainnet_covenant_refund_debt_select, mainnet_covenant_oracle_selector | UNSCANNED-HERE | site:no spend:yes | builder and TUI slot exist; the DEBT is a mainnet receipt for the refund branch |
| B1 | nary-oracle-selector | redeem_nary_oracle_selector | 2 fn(s): oracle_selector_routes_k_branches, mainnet_covenant_oracle_selector_wrongkey_reject_then_claim | mainnet_covenant_oracle_selector | UNSCANNED-HERE | site:no spend:no |  |
| B2 | equivocation-slashing-bond | redeem_equivocation_slash | 2 fn(s): equivocation_slash_both_preimages_and_reclaim, mainnet_covenant_equivocation_slash_reject_then_slash | mainnet_covenant_equivocation | UNSCANNED-HERE | site:no spend:no |  |
| B3 | routed-htlc | redeem_routed_htlc | 2 fn(s): routed_htlc_sha256_claim_and_csv_refund, mainnet_covenant_routed_htlc_forged_reject_then_claim | mainnet_covenant_routed_htlc | UNSCANNED-HERE | site:no spend:no |  |
| B4 | open-puzzle-bounty (mempool-snipeable BY DESIGN; caveat ships with it) | redeem_open_puzzle_bounty | 2 fn(s): open_puzzle_bounty_claim_and_reclaim, mainnet_covenant_puzzle_bounty_wrong_preimage_reject_then_claim | mainnet_covenant_puzzle_bounty | UNSCANNED-HERE | site:no spend:no |  |
| B5 | two-of-three-oracle-consensus | redeem_oracle_consensus_2of3 | 2 fn(s): oracle_consensus_2of3_sum_gate, mainnet_covenant_oracle_consensus_1of3_reject_then_2of3_claim | mainnet_covenant_oracle_consensus | UNSCANNED-HERE | site:no spend:no |  |
| pre-1 | oracle-escrow (built, unproven) | redeem_oracle_escrow | 2 fn(s): noncustodial_oracle_escrow_cosign, noncustodial_oracle_escrow_refundable_claim_and_csv_refund | none | UNSCANNED-HERE | site:no spend:no |  |
| pre-2 | oracle-escrow-refundable (built, unproven) | redeem_oracle_escrow_refundable | 1 fn(s): noncustodial_oracle_escrow_refundable_claim_and_csv_refund | none | UNSCANNED-HERE | site:no spend:no |  |
| pre-3 | cooperative channel (built, unproven) | redeem_channel | 2 fn(s): channel_cooperative_close_and_timeout_refund, noncustodial_channel_close_and_refund | none | UNSCANNED-HERE | site:no spend:yes |  |
| C1 | vault-two-step | none | none | none | UNSCANNED-HERE | site:no spend:no |  |
| C2 | fee-routed-settlement (fee output covenant-enforced) | none | none | none | UNSCANNED-HERE | site:no spend:no | builds on the existing bound-output emitters (winner/escrow bound) |
| C3 | royalty-split | none | none | none | UNSCANNED-HERE | site:no spend:no |  |
| C4 | template-payment-tree | none | none | none | UNSCANNED-HERE | site:no spend:no |  |
| C5 | assurance-contract | none | none | none | UNSCANNED-HERE | site:no spend:no |  |
| C6 | arbiter-escrow | none | none | none | UNSCANNED-HERE | site:no spend:no |  |
| C7 | janitor-consolidation | none | none | none | UNSCANNED-HERE | site:no spend:no |  |
| C8 | penalty-channel (upgrades the cooperative channel) | none | none | none | UNSCANNED-HERE | site:no spend:no |  |
| D1 | self-replicating | none | none | none | UNSCANNED-HERE | site:no spend:no |  |
| D2 | rate-limited-drip | none | none | none | UNSCANNED-HERE | site:no spend:no |  |
| D3 | refreshable-deadman | none | none | none | UNSCANNED-HERE | site:no spend:no |  |
| D4 | subscription-pull | none | none | none | UNSCANNED-HERE | site:no spend:no |  |

## The TUI roster as it renders today

- [1] hashlock   - forged-preimage REJECT, real-preimage CLAIM  ->  covenant_onchain_mainnet
- [2] singlesig  - wrong-key REJECT, right-key CLAIM  ->  mainnet_covenant_singlesig
- [3] timelock   - CLTV: too-early REJECT, post-maturity CLAIM (~1 min)  ->  mainnet_covenant_timelock
- [4] rel-time   - CSV: fresh-UTXO REJECT, aged CLAIM (~1 min)  ->  mainnet_covenant_relative_timelock
- [5] multisig   - 2-of-2: single-sig REJECT, both-wallets CLAIM [2W]  ->  mainnet_covenant_multisig
- [6] htlc       - forged-preimage REJECT, receiver CLAIM  ->  mainnet_covenant_htlc
- [7] deadman    - heir-too-early REJECT, owner CLAIM  ->  mainnet_covenant_deadman
- [8] BINARY SELECT - external oracle: loser-with-public-secret REJECT, winner CLAIM [2W]  ->  mainnet_covenant_binary_select
- [9] TABLE SETTLEMENT  - table model: both pools staked, oracle resolves, one settlement tx + 2% fee [2W]  ->  mainnet_covenant_table_settlement
- [0] KIP-10     - output binding: redirect REJECT, skim REJECT, bound CLAIM (gate evidence) [2W]  ->  mainnet_covenant_kip10
- [A] DEPLOY-ONLY hashlock - lock a stake + save its recovery kit; YOU claim it on /recover  ->  mainnet_covenant_hashlock_deploy_only
- [B] TIMEDECAY LADDER - 3-of-3 now, 2-of-3 at H1, 1-of-3 at H2: pre-H1 REJECT, post-H1 CLAIM  ->  mainnet_covenant_timedecay
- [C] INHERITANCE - owner now, heirs 2-of-3 at T1, executor at T2: heirs-early REJECT, post-T1 CLAIM [2W]  ->  mainnet_covenant_inheritance
- [D] COSIGNER ESCAPE - 2-of-2 now or user alone after CSV: fresh-solo REJECT, coop CLAIM [2W]  ->  mainnet_covenant_cosigner_escape
- [E] VESTING - 2 tranches: early-claim REJECT, clawback CLAIM, post-unlock CLAIM  ->  mainnet_covenant_vesting
- [F] CANCELABLE - sender revoke vs receiver-after-T: early-receiver REJECT, revoke CLAIM  ->  mainnet_covenant_cancelable
- [G] HTLC REFUND DEBT - premature-refund REJECT, post-CLTV sender REFUND  ->  mainnet_covenant_refund_debt_htlc
- [H] SELECT REFUND DEBT - fresh-refund REJECT, aged CSV REFUND  ->  mainnet_covenant_refund_debt_select
- [I] ORACLE SELECTOR k=3 - revealed-secret-wrong-key REJECT, winner CLAIM  ->  mainnet_covenant_oracle_selector
- [J] EQUIVOCATION SLASH - single-preimage REJECT, both-preimages SLASH (keyless, snipeable by design)  ->  mainnet_covenant_equivocation
- [K] ROUTED HTLC - SHA256 hop: forged-preimage REJECT, receiver CLAIM  ->  mainnet_covenant_routed_htlc
- [L] PUZZLE BOUNTY - wrong-preimage REJECT, preimage CLAIM (keyless, snipeable by design)  ->  mainnet_covenant_puzzle_bounty
- [M] ORACLE CONSENSUS 2of3 - 1-of-3 REJECT, 2-of-3 winner CLAIM  ->  mainnet_covenant_oracle_consensus
