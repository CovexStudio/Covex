# Pending outputs and safe continuation

## What can advance

A version 0 ticket purchase on a published Lucky Kaspian or ten-ticket board may use an accepted parent while its address index catches up. The wallet verifies the relay transaction ID against the submitted snapshot. The application records which prior board outpoint was spent and the expected successor at output zero. The reconstructed board must reproduce the P2SH script and value. The next approval may also spend pending P2PK change belonging to the connected buyer.

The sequence is local preparation, explicit approval, signature verification, fresh board and funding checks, submission, node acceptance and eventual indexed observation. The board exposes `pending` and `raffle_pending`. Pending or preview board amounts do not become verified balances. A node may still refuse a child under its relay policy. No automatic child signing occurs.

## Reservations and failure handling

- [Board reconciliation](../frontend/src/lib/redeemer/pendingOutputs.js) holds up to 64 public board transitions for 90 seconds in page memory. It uses the wallet's existing [reservation journal](../frontend/src/wallet/core/pendingChain.js). A local action guard and Web Locks where available prevent concurrent board reviews for the same coin. The wallet separately reserves all inputs before submission.
- [Ticket preparation](../frontend/src/lib/rafflePageBuy.js) checks the source script, value and outpoint. It rejects conflicting records, duplicate inputs, unrelated wallet outputs and stale approvals. A published kit can already represent a later board. It must match a unique eligible coin. Indexed continuation discovery checks the spent outpoint and next board, detects loops and stops after 64 hops. Reads and user approval have separate deadlines.
- A collision removes pending outputs from the affected local chain. A reported reorganization, displacement or inconsistent indexed output invalidates the remembered transition and descendants. The comparison includes a locally spent ancestor even when the wallet has already hidden it from coin selection. A transport outage cannot prove eviction. Expired hints disappear and the user must refresh. There is no continuous mempool monitor.
- For version 0, reloads restore only short-lived spent-outpoint reservations where storage is available. The application reacquires spendable outputs and reconstructs the board from index and transaction records. An unindexed successor may remain unavailable until the node catches up. Storage cannot supply scripts, wallet approvals, secret values or authority to spend. Browser isolation, disabled storage and other devices limit coordination.
- [Recovery](../frontend/src/lib/redeemer/covenantRedeemer.js) sends the version 0 REST transaction through the shared wallet relay. The application refuses a different transaction ID, a missing response or an ambiguous result. Check the reported ID and current outpoints before deciding whether to retry. Unknown submissions reserve inputs for five minutes. Expiry alone cannot prove rejection. A direct wRPC client can explicitly select that path before submission. Connection attempts are bounded and submission is attempted at most once.
- A clear relay fee refusal can produce a revised fee quote on Recover. A new click authorizes the changed fee. Co-signed spends and contract-fixed fees remain ineligible for adjustment. Existing recovery and deposit restrictions still apply.

## Why version 1 chess waits

| Layer | Evidence and consequence |
| --- | --- |
| Node | Rusty Kaspa 2.1.0, `mining/src/mempool/populate_entries_and_try_validate.rs`, `populate_mempool_entries`, can resolve a parent from its pool. It preserves the output covenant ID and assigns `UNACCEPTED_DAA_SCORE`. This does not establish block age or guarantee relay of a child. |
| Covex replay | [Broadcast handler](../backend/src/broadcast.rs) loads node UTXOs, enriches covenant IDs, checks standardness and replays V1 before submission. The current public path cannot substitute a local mempool hint for this context. The wallet adapter rejects explicit pending, spent, displaced and unaccepted inputs. |
| Game clock | [Chess route](../backend/src/chess_moves.rs) charges the lesser of the coin age and the elapsed DAA since the last move. The [game index](../backend/src/chess_tables.rs) checks the successor against the node. A pending ID alone cannot establish the age or the indexed successor. |

The [chess board](../frontend/src/components/ChessGamePage.jsx) rereads the unspent coin and the virtual DAA before routing. It checks the input, amount, P2SH script and address, covenant binding, move clock, authorizing input and successor. A changed or missing coin after wallet review stops submission. A stale virtual score pauses the move. The fee for each worker step still requires a separate approval, including an extra worker when the script requires it.

### Recover a submitted move

1. After node acceptance, the page asks the observer to record output zero. HTTP success alone is insufficient. The observer must also return `success: true` and `recorded: true`. The initial observer attempts are bounded to 22 seconds.
2. On return, reconnect or focus the page refreshes its index view. In the same tab, **Check move** can retry an interrupted observation for ten minutes. The [receipt](../frontend/src/lib/chessContinuation.js) contains only public identifiers, an expected lock, the operation, move coordinates, clock values and expiry. It cannot provide a signing request, witness, redeem script or coin.
3. The check regenerates an unsigned plan from the indexed parent. It requires the same game, parent, covenant and lock and a fresh matching successor UTXO before calling the observer. No signing or broadcast is possible on this path. If the board already moved, refresh to use the indexed state.
4. A missing row does not establish rejection. The wallet retains its own independent reservations. An expired receipt, a closed tab, unavailable session storage or a lost submission reply can require manual index reconciliation. There is no continuous mempool or reorganization monitor. A board rewind discards superseded local hints when observed.

## Isolated verification

From `frontend`, run the focused suite below.

```sh
npx --no-install vitest run --no-cache --maxWorkers=1 chess gamePlay transactionLifecycle pendingChain phase1Signing v1PlanSigning rafflePageBuy storageMassFix pendingOutputs
```

The [three-move regression](../frontend/src/lib/redeemer/pendingOutputs.test.js) uses an isolated key, the real signing and transaction ID code, synthetic board terms and a simulated relay. It checks both the board and change outpoints while returning a deliberately stale index. Related tests cover conflicting reviews, rejection, expiry, an interrupted reply, altered data, restart and version 1 gating. No funds or remote node are used for these tests.

The [chess tests](../frontend/src/lib/chessContinuation.test.js) use synthetic rows and unsigned plans. They cover stale clocks, covenant and script mismatch, changed coin age during review, reconnect, expiry, a lost index reply, an interrupted route followed by two worker transitions and rendering the recovery action. These fixtures do not establish live relay policy, successful mainnet play or script execution.
