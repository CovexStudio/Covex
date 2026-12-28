# Covex transaction lifecycle

## Game preparation and consent

The active covenant game flow starts in `components/GamePlay.jsx` and `components/ChessGamePage.jsx`. The user chooses an action. Covex requests the current plan and selects wallet funding by script and outpoint. It excludes local reservations and requires indexed wallet coins for the version 1 replay path. The app builds the wallet request from the plan and adds funding, change and context for the user to review.

The runner permits one outstanding review at a time. Preparation, signature collection, replay and the ready-to-send state share a three-minute deadline. Cancellation or an account change invalidates that review. The signing transport receives an abort signal. A failed signing request can be retried by the user. A late response cannot progress an abandoned request. The runner rechecks the deadline and wallet identity before submission. Routes configured for automatic submission still require wallet approval for each signing operation. Other routes expose a separate Send action after replay.

The game builder derives the SIGHASH_ALL digest for each requested input from the original transaction and verifies its Schnorr signature against the connected public key. The script assembler fills covenant slots separately from standard P2PK inputs. A keyless contract step has no signature slot. The server checks signed covenant transactions against node data before submission.

## Amounts and relay mass

The version 1 estimator in `lib/gamePlay.js` uses exact integer sompi, rejects unsafe numeric amounts and counts committed compute budget at 100 grams per unit. The former game estimate used 1,000. The modeled byte count includes the fixed 94 bytes, payload, 54 bytes plus witness per input, 18 bytes plus script per output and 34 bytes per output covenant binding. The estimate takes the greater of twice the byte count and the byte count plus script and compute costs. The game quote uses the local relay rule of 100 sompi per gram with 15% construction margin rounded up to 100,000 sompi and the existing 2,500,000 sompi game floor. The final signed game transaction is checked again for minimum fee using actual witness sizes. Storage mass is checked separately. These values follow the checkout's Rusty Kaspa 2.1.0 mass implementation and `backend/src/broadcast.rs`. Revalidate against the connected node when policy changes.

The legacy Lucky Kaspian and ten-ticket planners use the version 0 fee estimator. They match the locked value and redeem script to the current board, deduplicate funding outpoints, exclude other wallet scripts, check input and output totals against the fee and reject excessive storage mass. Tiny change cannot be priced as a single-output transaction and then added as a second output.

## Mixed covenant and fee inputs

A creator spend may use several covenant coins and separate wallet coins to pay the fee. Each previous outpoint may appear once. Two witness slots may use the same signer, but cannot occupy the same location in one input. The wallet request checks all outpoints together, including the ones another participant or a session key controls.

While a wallet review is open, the app checks that same input list again on storage and resume events, before handoff and before returning a result. For example, if another tab reserves the covenant coin while this tab is reviewing a fee input, the review becomes stale. Changing the fee or only selecting the wallet input cannot bypass that reservation. This check can discard a reply. It cannot revoke a signature already issued by an external provider.

The transaction composer, co-sign reader and wallet all refuse a plain funding input whose signature would cover no outputs. `SINGLE` and `SINGLE|ANYONECANPAY` require an output at the same index as that input. Use `ALL` to cover the full output list. This wallet policy is separate from Kaspa consensus. Script-controlled inputs retain their own signature conditions.

## Submission, observations and recovery

A check-only response must carry an affirmative engine check and permission to submit. A transaction ID, contradictory submission flags, expiry or a new reservation prevents that check from advancing the spend. HTTP 200 alone proves neither engine acceptance nor submission.

A covenant send must report both submission and acceptance, with a returned transaction ID matching the local consensus ID. The wallet relay also checks the ID of the submitted snapshot. Node acceptance is pending until independently observed.

An explicit refusal releases the reservation. A contradictory receipt, an uncertain result or a refusal that also names a transaction ID keeps the inputs reserved after a send. A collision invalidates the remembered parent and descendants. A lost or ambiguous response stops fallback and retains the outpoint reservation. Check the reported ID against wallet history or the explorer before a new action. Reservation expiry does not establish failure.

The browser journal in `frontend/src/wallet/core/pendingChain.js` reserves inputs under a Web Lock before dispatch. It keeps at most 64 entries, with the local transaction ID, spent outpoints, creation time, an optional check-only marker and an expiry only after acceptance. Missing coordination, an unreadable journal or an unconfirmed save prevents a new browser dispatch. A check-only response suggesting a possible submission also requires quarantine. A replay check cannot resolve that uncertainty.

An unresolved v2 reservation has no clock expiry. A five-minute compatibility mirror for older tabs does not release the v2 inputs. Ambiguous legacy rows require a positive check too. Use the transaction status action for the original ID. The journal requires indexed acceptance of the same transaction spending every reserved input exactly once. A missing record, a changed ID or a conflicting observation leaves the reservation intact. An accepted or successfully reconciled reservation lasts another 90 seconds to let the index catch up.

These checks apply within the same browser profile and origin while its local data survives. An older client cannot enforce the updated policy. Clearing browser storage removes local evidence without proving that a transaction failed. Before switching browsers or devices, keep the transaction ID and independently inspect the exact inputs.

An accepted output is a short-lived, in-memory hint matched to the exact script. The direct P2SH path can spend such outputs and wallet change while the index catches up. Confirmed rows replace matching hints. A reload must obtain spendable outputs afresh. No witness, approval or signing material is restored from the reservation journal.

## Script authorization at the wallet

Wallet deployment and redemption, the hosted and extension recovery path and transaction review check the visible executable scripts against the released mainnet policy. Deployment review checks the disclosed script against the lock. An instruction byte inside a pushed data item is data. Unsupported instructions and malformed pushes outside data block the affected action. A historical record remains available for inspection. A bare script hash cannot disclose the original program. Inspect the corresponding program and the exact output before funding a lock. This policy cannot establish the capabilities of an undisclosed script.

## Treasury rehearsal and independent inspection

In the [isolated research build](../frontend/research/README.md), open `/activity?rehearsal=treasury` for the fixed local example. Two fictional reviewers have approved grant 042. The participant reviews a 250-credit reservation against 1,000 available credits and then reviews delivery to River Workshop separately. A review covers one step for two minutes. Cancelling or changing the quote invalidates the review before submission. A missing receipt holds the original intent and maximum sponsor cost through a reload. Restoring the matching simulated receipt applies the original cost once. The replacement quote funds no earlier action. Removing the latest receipt unwinds the derived balance and dependent review while preserving the cost history.

The local plan records the fictional network, grant, lane, history origin, opening balance, voters, threshold, recipient, outputs and separate fee and proof budgets. The saved history is bounded to 128 events. A write requires a Web Lock and a read-back against the exact prior history. If a second tab changes it, check the saved history before reviewing a new action. Save the kit and checker before leaving this browser. Public data stays local to the browser or exported file.

In that same offline build, open `/recover?rehearsal=treasury` to inspect the exported JSON in a clean browser without overwriting local activity. To inspect without Covex, copy only the public kit and checker to an empty folder on a machine with Python 3. Review the checker source before execution. Run `python3 -I -S treasuryExit.py treasury-042.json` in that folder. No service, wallet, key or installed package is needed. The checker recomputes the receipt order, balances and sponsor costs. Missing opening inputs or inconsistent records cause a nonzero exit with no claimed path. The checksum detects accidental damage. It cannot authenticate the file or establish a real payment.

| Last supported state | Model outcome |
| --- | --- |
| Opening balance | The treasury keeps 1,000 credits. |
| Submission without a receipt | Wait for the matching ordered record before any exit. |
| Ordered reservation | The treasury may reclaim 250, restoring 1,000 available. |
| Ordered delivery | River Workshop holds 250, the treasury holds 750 and a new claim is blocked. |

No native guest execution, proof, deposit, publication for value, settlement or withdrawal is available from this model. Real exits and proof verification remain unestablished. From the repository root, `node frontend/scripts/check-vprog-denials.mjs` checks the five denial decisions against the opening, reserved, unresolved, delivered and rolled-back histories. It also checks a provider success claim, scoped local comparison, missing inputs and an independent Python reconstruction. The report is local policy evidence only.

From `frontend`, run `npm test -- src/lib/treasurySettlement.test.js`. For the browser exercise use `COVEX_SITE_DIST=/path/to/built/site node scripts/check-treasury-rehearsal.mjs chromium firefox webkit` with installed Playwright engines. The check intercepts all requests and exercises local storage, competing tabs, receipt loss, changed costs, independent imports, keyboard activation, ten viewport sizes and enlarged text. Set `COVEX_REVIEW_DIR` to retain local screenshots.

## Public explorer links

A mainnet explorer link opens [Kaspa.stream](https://kaspa.stream) in a new tab. Following the link shares the selected public identifier with that service. Preparing the link needs no external request. The shared wallet helpers check the network and identifier locally.

| Reference | Detail path |
| --- | --- |
| Kaspa address | `/addresses/{address}` with the full `kaspa:` prefix |
| Transaction | `/transactions/{transactionId}` |
| Block | `/blocks/{blockHash}` |
| Outpoint | The transaction page. Keep the original `transactionId:index` to identify the output. |

Use the original identifier for unsupported networks or covenant IDs without a verified detail page. An explorer can lag or display an unknown status for an accepted transaction. Verify the exact outpoint and transaction state with a synced node before retrying an uncertain submission.

## Chess and deployment limits

The board queries paginated game records and requests live node data for the target game. Chess.js supports local legal target hints, promotion, castling, en passant, checkmate and stalemate. Local position analysis does not settle a match. The contract, engine and network determine valid transitions. The old chess hall's deposit guard remains in place.

A routing move and the piece check cost separate transactions. After the worker output appears the player selects **Finish the move** and reviews the second fee. The application cannot safely use an unindexed game output in place of trusted node data. Version 1 replay requires previous output metadata, covenant bindings and, for timed actions, an authoritative DAA score. The current backend RPC path does not provide equivalent trusted metadata for an unconfirmed game parent. A lost parent, node outage or delayed index can therefore delay play. No claim is made of fully unconfirmed chess, automatic reorg recovery, or global cross-device exclusion.

## Regression checks

From `frontend`, run `npx --no-install vitest run mixedSpendRecovery feeOutputCoverage gamePlay chess phase1Signing storageMass luckyKaspian gb3v5 ticket10 raffle pendingChain broadcast submitCovenantSpend transactionLifecycle`. The mobile bridge test signs two sequential P2SH transitions with an isolated key and a simulated relay. Other fixtures cover refusal, expiry, cancellation, duplicate prevention, conflicting transaction IDs, stale input filtering, chess hints and cursor pagination. These tests send no funds and make no claim of live transaction acceptance.

To exercise the two-tab review with browser storage and lifecycle events, use the [app lifecycle check](wallet-resume.md#reproduce-the-checks). The second tab simulates a lost reply. The test verifies that the first tab stops waiting and a changed-fee retry cannot open another prompt for the reserved input.
