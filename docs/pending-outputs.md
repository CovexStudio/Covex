# Pending outputs and safe continuation

## What can advance

A version 0 ticket purchase on a published Lucky Kaspian or ten-ticket board may use an accepted parent while its address index catches up. The wallet verifies the relay transaction ID against the submitted snapshot. The application records which prior board outpoint was spent and the expected successor at output zero. The reconstructed board must reproduce the P2SH script and value. The next approval may also spend pending P2PK change belonging to the connected buyer.

The sequence is local preparation, explicit approval, signature verification, fresh board and funding checks, submission, node acceptance and eventual indexed observation. The board exposes `pending` and `raffle_pending`. Pending or preview board amounts do not become verified balances. A node may still refuse a child under its relay policy. No automatic child signing occurs.

## Reservations and failure handling

- [Board reconciliation](../frontend/src/lib/redeemer/pendingOutputs.js) holds up to 64 public board transitions for 90 seconds in page memory. It uses the wallet's existing [reservation journal](../frontend/src/wallet/core/pendingChain.js). A local action guard and Web Locks where available prevent concurrent board reviews for the same coin. The wallet separately reserves all inputs before submission.
- [Ticket preparation](../frontend/src/lib/rafflePageBuy.js) checks the source script, value and outpoint. It rejects conflicting records, duplicate inputs, unrelated wallet outputs and stale approvals. A published kit can already represent a later board. It must match a unique eligible coin. Indexed continuation discovery checks the spent outpoint and next board, detects loops and stops after 64 hops. Reads and user approval have separate deadlines.
- A collision removes pending outputs from the affected local chain. A reported reorganization or inconsistent indexed output invalidates the remembered transition. A transport outage cannot prove eviction. Expired hints disappear and the user must refresh. There is no continuous mempool monitor.
- Reloads restore only short-lived spent-outpoint reservations where storage is available. The application reacquires spendable outputs and reconstructs the board from index and transaction records. An unindexed successor may remain unavailable until the node catches up. Storage cannot supply scripts, wallet approvals, secret values or authority to spend. Browser isolation, disabled storage and other devices limit coordination.
- [Recovery](../frontend/src/lib/redeemer/covenantRedeemer.js) sends the version 0 REST transaction through the shared wallet relay. The application refuses a different transaction ID, a missing response or an ambiguous result. Check the reported ID and current outpoints before deciding whether to retry. Unknown submissions reserve inputs for five minutes. Expiry alone cannot prove rejection. A direct wRPC client can explicitly select that path before submission. Connection attempts are bounded and submission is attempted at most once.
- A clear relay fee refusal can produce a revised fee quote on Recover. A new click authorizes the changed fee. Co-signed spends and contract-fixed fees remain ineligible for adjustment. Existing recovery and deposit restrictions still apply.

## Version 1 limits

A local pending hint cannot establish an indexed covenant binding, aged coin, DAA clock or accepted state transition. The signing adapter rejects explicitly pending, reorged or spent inputs and the unaccepted DAA sentinel. Live coin reads require matching transaction and UTXO data. The backend replay gate remains authoritative. Version 1 games including chess still wait for the required node context between dependent moves. A lost parent can require an index refresh. No real-time reorganization guarantee is implied.

## Isolated verification

From `frontend`, run the focused suite below.

```sh
npx --no-install vitest run src/lib/redeemer readLiveCoin rafflePageBuy kaspaPublicApi Recover phase1Signing gamePlay CovenantInteractive pendingChain broadcast --maxWorkers=4
```

The [three-move regression](../frontend/src/lib/redeemer/pendingOutputs.test.js) uses an isolated key, the real signing and transaction ID code, synthetic board terms and a simulated relay. It checks both the board and change outpoints while returning a deliberately stale index. Related tests cover conflicting reviews, rejection, expiry, an interrupted reply, altered data, restart and version 1 gating. No funds or remote node are used for these tests.
