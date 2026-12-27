# Withdraw Studio projects together

Use **Fund or spend this project → Combine project outputs** to prepare an unsigned Co-sign file. Start with a typed Studio project containing the original public keys and connect the matching Covex account. This planner uses the current mainnet Co-sign file format. It is unavailable during an agreement or active transaction review.

## Choose a payout

| Layout | Project inputs | Recipient payments | Fee and change |
| --- | --- | --- | --- |
| One recipient, wallet fee | 2–4 | One address receives the full principal | One ordinary wallet coin covers the fee. Its change goes back to the same account. |
| Split, wallet fee | 1–4 | Allocate the full principal across 2–4 distinct public-key addresses | One ordinary wallet coin covers the fee. Its change goes back to the same account. |
| Deduct from projects | 2–4 | One payment equal to the combined value less the modeled fee | No wallet coin or change. The connected participant must sign at least one selected input. |

**For a split**, remove input 2 to divide a single project output. Enter an exact KAS amount for each address or use the remainder button after entering the others. Each payment needs at least 0.05 KAS. Approvals commit to the selected payments and order using Schnorr signatures with SIGHASH_ALL. These scripts do not prescribe how to divide the funds. Changing the split requires a new file and fresh approvals.

**For a restricted payment**, choose Deduct from projects. The Studio participant, exact amount, minimum and maximum rules each require exactly one transaction output. The planner displays a fixed recipient from the compiled locks when present. Every input must permit the same final output and amount after fees. These requirements apply to the combined payment, not a separate payment per input. No value is discarded to bring a payment under a maximum. An exact amount one sompi off will fail.

## Review and hand off

1. Keep the current project for different coins or load another public Studio project for a later input. A checksum protects file integrity. Independently compare the original address, public keys and conditions. A valid checksum does not authenticate the author.
2. Select a path for every input and the exact number of participants in each threshold group. The compiler determines signature order even if you tick the boxes in reverse order.
3. Choose **Find confirmed coins**. The configured UTXO service receives the project addresses and, for a wallet fee, the connected account address. Select each outpoint explicitly. Fill in the permitted payments.
4. Review the destinations, payments, fee, change, paths, signer keys, scripts, time and input sequence values. Only after confirmation does **Save unsigned Co-sign file** repeat the lookups and compare the rebuilt spend ID. A changed coin requires another review. The file reserves no coins and gives no approval.
5. In **Co-sign → Open a file**, verify the same spend ID and all transaction details. Each participant explicitly reviews and approves their inputs. Pass the updated file privately. It reveals the relationship between the accounts, their amounts, scripts and signer keys. A fully signed file may authorize spending.
6. Use **Check without sending** after all required signatures verify. The node must check actual availability, timing and policy. A separate explicit submission is required. A check cannot guarantee future acceptance or confirmation.

For independent offline review, open the existing standalone partial recovery tool. Supply the original file and a separately verified coin record with `network`, `spendId` and `coins`. Each coin needs `txid`, `index`, `amountSompi` as a decimal string, `version` 0, `scriptHex` without the version prefix, `isCoinbase` false and `covenantId` null. Merge the reviewed signed copy under the same spend ID. Local comparisons cannot establish current network state.

## Boundaries

Only unspent, unbound, non-coinbase version 0 rows with positive DAA scores and matching original locks qualify. Pending or invalidated outputs are excluded. The planner never infers a signing policy for raw scripts or reconstructed analysis copies. Existing funding requirements stay in force.

Every selected path needs signatures or threshold signatures. Absolute DAA locks and relative delays are supported. Only Deduct from projects accepts recipient or amount restrictions. The Studio fee cap requires exactly one input and output. It cannot authorize a batch. Secrets, renewals and successor commitments need a separate spend flow.

Distinct participant keys are required within a project. No signer can fill two slots of one input. One person may sign multiple inputs. The compiler provides the witness stack order, a quorum supplies exactly its chosen signatures in key order, and the portable format pushes true as `01 01` and false as `00`. The original redeem bytes stay intact.

The lock time is the maximum of the selected absolute DAA requirements. Relative sequence is preserved per input. A script pass alone cannot establish that the current network has reached maturity.

The fee calculation uses the exact input and output shapes, fixed-size witness slots and compute budgets. The relay estimate includes a margin of one tenth rounded up to 1,000 sompi with a 0.001 KAS floor. Co-sign checks relay and storage mass separately. The fee cannot exceed 0.05 KAS or one tenth of the payment total. A fee coin must also cover the fee ten times and return at least 0.05 KAS change.

## Isolated regression

From `frontend` with the locked dependencies installed, run `node_modules/.bin/vitest run --maxWorkers=1 src/lib/projectBatch.test.js`. Set `COVEX_TOCCATA_REPLAY2` to the trusted local replay binary to include native script checks. If neither it nor the local debug binary exists, the native tests are skipped.

Examples use synthetic keys and coins only.

A family vault and savings withdrawal combines 1.01 and 1.02 KAS. Splitting into 1.11 and 0.92 KAS costs 930,000 sompi from a separate 1 KAS coin, returning 0.9907 KAS. The one-recipient version costs 885,000 sompi, returning 0.99115 KAS.

A pre-existing pair of constrained locks with 0.9873 and 1.02 KAS permits an exact 2 KAS payout after a 730,000 sompi fee. Fresh fixture signatures on incorrect payments, changed addresses, an extra output or an early input demonstrate script failures independently of stale signatures. This fixture exercises withdrawal only.

Another test rehearses all paths on two individually fundable projects, executes the synthetic funding transactions and spends the actual resulting outpoints together. It checks matching participant, minimum and maximum conditions and a relative delay.

These are isolated transaction and script checks. No live account, node, wallet secret or real transfer is needed.
