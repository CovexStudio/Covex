# contracts-next (grokbot2, 2026-11-23)

Adapted chess family (CH6) and the "KAS price on Jan 1, 2027" two-side event (KX1, KX3, KX4 contract side).
Nothing here is deployed, published or funded. Owner decisions: t21u (two reusable chess tables), t30u (two sides at $0.05), t32u/t36u (takeover).

## Verified
- Every source compiles on the pinned `/usr/local/bin/silverc` (sha256 1548bbdd...). `silverc-check/check.sh` compiles every case with real constructor JSON and compares the bytecode byte for byte with the test harness (silverscript master 443d519e): 17/17 OK on the server (including `price_event_3c_fee200` at 5710 bytes, `guess_cent` at 5940 bytes, `guess_receipt` at 595 bytes, and `tic_match` at 4943 bytes).
- Tests (`tests/*.rs`, run inside kaspanet/silverscript `silverscript-lang/tests/` with `common.rs`; Toccata script engine, covenants enabled):
  - `covex_chess_tests.rs`: 10 tests pass (open/join/cancel for both tables, table ids, two full games with king capture and payout, clock rules, router and worker timeouts at maturity and 1 DAA early, resign, draw offer/accept/claim, every worker apply, sizes, silverc export).
  - `covex_kas_event_tests.rs`: 9 tests pass (deposits, close/finalize/refund timing, live Koracle test vector, proposals and challenges, exact Mode A payouts, receipt attacks, 10,000 deposits at ~1e7 KAS, sizes, silverc export).
- Mutation checks: `mutate.log` (chess, 23/25 killed, 2 survivors are redundant guards) and `mutate_kas.log` (event; every survivor is a rule enforced twice, by the state coin and by the receipt, or by the loop bound).

## Table ids (ChessOpen template hash)
- Chess 10 min (6000 DAA), after the O-03 fee fields: c7db6f4985490adbf6beb9040d2f4f715feac835f290a471c3a9f4d35a829a76
- Chess 30 min (18000 DAA), after the O-03 fee fields: 6437a292b3e2f2e91246732cbef3545fbf153125278dafa5fb743fbf74add1e2
- Shared ChessMux template hash: 468972aac53b61e821c0fef21ddc269a2f190260aa7eaa3da789f113a3ea30af
  (mux and workers are shared by both tables; ChessOpen carries the clock as a code constant. fee_bps and owner_pk are per-game state, so one table can list 0% through 50%. The previous table ids 52e35798... and 59dedbe7... belong to the pre-fee sources and stay in the operator registry until a later coordinated swap.)

## Sizes (bytes)
pawn 2282, knight 1917, vert 2449, horiz 2448, diag 2415, king 1944, castle 1981, castle_challenge 2072, mux 3199, open 1002 (10 min and 30 min); price_event 5704, price_event_3c_fee200 5710, price_receipt 633.

## KAS Jan 1 2027 event (kas-jan-2027/)
- `price_event.sil` state coin: deposit, close (tx.daa >= C, anyone), propose (Koracle round signed over blake2b256 of `koracle-price:v2:KAS-USD:{price}:{conf}:{ts}:{round}`, each field canonical decimal digits only, resolve_ts <= ts <= resolve_ts + 600; side 0 if price_e8 >= threshold; also allowed while still open so anyone can stop late deposits; a later call only replaces with a strictly earlier round), finalize (tx.daa >= F), to_refund (no proposal, tx.daa >= R), pay (one receipt per tx, exact owed; last receipt ends the coin and takes the rounding remainder and unused keeper reserve).
- `price_receipt.sil`: owner, side, amount (0.01 KAS units); spendable only together with the event state coin (input 0, same covenant id, template checked) after final or refund; never creates covenant outputs.
- Payout (Mode A, units of 0.01 KAS): refund or empty right side -> deposit back; right side a + floor(a*P/T_w) with P = T_o - floor(T_o*keep_bps/10000); other side floor(a*keep_bps/10000). Keeper steps may drop at most 0.01 KAS each from the reserve and never below the deposits.
- Constants (constructor, code constants): koracle_pk 579fc9cd...f2ac, threshold_e8 3000000 ($0.03 line, updated from the earlier 5000000 pin in `price_event_3c_fee200`), close_daa C, resolve_ts 1798761600, window 600, finalize_daa F, refund_daa R, keep_bps 2500 (25% safety net), fee_bps 200 default (creator-configurable 0 through 5000, up to 50%), FEE_CAP 5000000 sompi, owner_claim leaves at least `(value_in + 99) / 100` (1%) in the coin. C, F, R must be recomputed from the live DAA score at deploy time.

## Notes and deviations from the drafts (for review)
1. Chess mux timeout is permissionless (CH6 row said signed by the waiting side) so a watcher can claim it; the payout still goes only to the two player keys.
2. Castle: the prep hop to the castle worker restarts coin age, so a staller on the castle-challenge path can use up to about 2-3x their remaining time before a timeout matures. The under-report clock gap from CHESS_DESIGN remains (protocol limit).
3. Chess payout and every keeper step need a fee: payout uses a sender fee input (CH1 multi-input); event keeper steps use the reserve (cap 0.05 KAS/step, reserve 1 KAS in tests; a keeper step costs about 0.011 KAS at the 2.0.1 minimum relay fee; challenges are bounded by Koracle rounds in the 600 s window, beyond that a keeper adds a wallet fee input). A cancel of an unjoined chess opening may spend up to 0.02 KAS.
4. Event genesis: the receipt template hash is part of the genesis state (it cannot be a code constant: the receipt embeds the event template hash). The site must check the genesis state before listing an event: phase 0, totals and counts 0, prop_side -1, receipt_template == hash of the audited PriceReceipt compiled with this event's template hash, value == reserve. A state coin with fake totals cannot take deposits.
5. Deposits are possible until someone closes or proposes (Kaspa scripts only bound time from below); the keeper must close at C.
6. The script size of price_event (5704 bytes at fee 0, 5710 bytes at threshold_e8 3000000 and fee_bps 200) is within the 10,000 byte script limit; compute budget per entry still has to be measured on the live engine (CH5). guess_cent.sil compiled to 5940 bytes at fee 200, and guess_receipt.sil compiled to 595 bytes. Those pins are not a deploy. tic_match.sil compiled to 4943 bytes at fee 200. That pin is not a deploy.

## Chess listed fee (O-03, 2026-11-25)
Owner decision t9u: chess takes a 2% fee that stays in the covenant, and the creator can withdraw it as profit at any time, always leaving at least 1% in the coin. Creators may set 0% through 50%. The FEE_CAP stays 5000000 sompi.

ChessOpen carries per-game `fee_bps` (0 through 5000) and `owner_pk`. Join copies both into the mux state. Every worker shares that layout. ChessMux `payout` on a win with fee_bps above 0 keeps `game_value * fee_bps / 10000` in the router (status 4 white, status 5 black) and pays the rest to the winning key, with FEE_CAP slack. A draw, or a win with fee_bps 0, still pays only the two player keys and does not take a listed fee. `owner_claim` is signed by `owner_pk`, may be called any time while status is 4 or 5, must leave `(value_in + 99) / 100` in the coin, and allows at most FEE_CAP sompi of network fee on the taken output.

These sources are not a deploy and nothing is funded.
