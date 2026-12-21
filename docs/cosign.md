# Review a Co-sign spend

Use **Co-sign** to exchange a transaction when different participants control different inputs or when a contract requires several signatures. Keep an independent copy of the agreement and a trusted record of the locks. A complete signed file may be submitted by anyone who receives it.

## Before signing

1. Open the intended file or shared copy. Compare the purpose with the actual outputs. The author supplies the purpose text.
2. Expand **Inputs, locks and mass**. Check each outpoint, lock, amount, budget, covenant ID and any branch arguments against the original agreement. An unrecognized branch needs independent inspection. Matching an ABI or the hash of a redeem script cannot establish that the transaction will execute.
3. Compare the network fee, the amounts leaving and returning to your wallet and the recipient locks. A script address may lock funds under new conditions. Check the [signature coverage](wallet-signing.md) for each input before continuing.
4. Continue to the wallet. Covex reads the original coins from its mainnet node before requesting signatures. A missing coin, changed amount, lock, recorded nonzero DAA score or binding stops the request. Wait for indexing or obtain a corrected copy. Do not retry an uncertain payment until you have checked its transaction ID.
5. Sign only in the wallet after checking its independent review. Save the verified copy or share it with the intended participants. A partially signed file can contain sensitive public authorization data. Keep it out of tickets and public chat.
6. Once the signature requirements are met, choose **Check without sending** to request a server replay. This action shares the full signed transaction with the server. **Send to Kaspa** requires a separate review. Acceptance and confirmation are different states.

## Exchange a participant’s signatures

Open the full Co-sign file on **Co-sign**. Under **Exchange signing files**, select a participant and compare the complete public address with the intended signer. For ECDSA compare the compressed public key too. File input numbers start at zero. The page labels the first input as 1.

1. Choose **Save signing request**. Covex checks all referenced coins online before saving. The request contains the spend `id`, the full `txJsonString` and `options.signInputs` for that participant’s remaining inputs. It does not carry a private key. Keep the original Co-sign file.
2. Share only with the intended participant. They can open the same full file, check the transaction, sign explicitly in Covex Wallet and choose **Save signature reply**. A compatible independent signer can instead use the request after comparing it with the original file, the independently verified coins and the intended participant. Require explicit review and permission before signing.
3. On the original spend, select that participant and choose **Import signature reply**. A reply is a JSON object with `id` and `signatures` as in the [offline exchange](partial-recovery.md#check-and-exchange-files). Import verifies the complete selection locally. A mismatch rejects the entire reply. Import never uploads it, calls a wallet or submits a transaction.
4. Save the updated Co-sign copy with **Download file**. An imported reply stays on this device even if the original came from a shared link. Check the assembled transaction and review submission separately.

To resume, open the last saved full copy. If a participant already signed one of several inputs, the new request covers only the remaining inputs. The online importer accepts a reply covering those inputs alone or including identical earlier signatures for the same participant. A replacement signature, repeated index, missing requested input or changed spend ID rejects the whole reply. A reply with no new work cannot be imported again. If a different participant already satisfied a threshold, recheck which inputs still need approval.

Separate files require one public-key slot per selected participant per input with `SIGHASH_ALL`. An account can cover multiple inputs in one review, including a Schnorr contract, an ECDSA contract and a Schnorr wallet coin. The online reader accepts compact 64-byte signatures in lowercase hex without a hash-type suffix. Name the exact `pubkeyHex`, `index`, `signatureHex`, `scheme` and numeric `sighashType`. Schnorr uses an x-only key. ECDSA uses a 33-byte compressed key and a low-S signature. The independent offline reader supports its narrower Schnorr subset. Keep using full Co-sign copies for delegated sessions, overlapping slots, partial selections or other signature hash types.

A spend ID identifies the unsigned document. A transaction signature authenticates its Kaspa digest. Compare the ID separately and verify any descriptions with the participants. **A Covex signing request uses the Covex Wallet `signPskt` interface.** A standard PSKT cannot be converted into a Co-sign authorization. The pinned `@onekeyfe/kaspa-wasm` 1.0.2 transaction round trip omits v1 compute budgets and covenant bindings. Reconstructing those fields from guesses would change the spend.

### PSKT and file compatibility

| Format | Read or prepare | Exchange and completion |
|---|---|---|
| Co-sign v1 JSON | Open in Spend or Co-sign. The unsigned document contains ordered inputs, previous outputs, signer slots, outputs and timing. | Save the full copy between sessions. Combine copies for the same spend. Completion requires each mandatory signature and each input's quorum. |
| Covex Wallet signing request | Save `{id, txJsonString, options}` for the selected participant after checking the original coins. | An independent compatible signer must review the original transaction and requested indexes. This request alone cannot restore the signer slots. |
| Detached compact reply | Import `{id, signatures}` against the full file and selected account. | Checks every requested signature. Earlier identical approvals can accompany the remaining signatures. |
| Wallet transaction reply | Import `{id, signedJson}`, where `signedJson` is the wallet's original transaction JSON string with per-input `partialSigs` maps. | Only the outstanding selected inputs may add signatures. All other fields must match, including input order, previous outputs, budgets, witnesses, bindings, payload and timing. Changes reject the file. |
| [Offline reader](partial-recovery.md) | Open the full file with independently checked coin records. | Supports Schnorr ALL, original public-key slots, small selectors and eligible continuation bindings within its limits. It can assemble a check-only body. It has no wallet or network access. |
| [Standard PSKT and PSKB](spend.md#inspect-a-pskt-or-pskb) | Spend inspects PSKT JSON, PSKT hex and PSKB bundles locally. | An eligible single record can change wrappers. No standard signature aggregation, conversion to Co-sign or signing from the inspection view. |
| Binary transactions and arbitrary provider responses | Unsupported by this v1 interchange. | The [SDK round-trip test](../frontend/src/lib/platform/__tests__/cosignMixed.test.js) covers the loss of compute budgets, prior covenant IDs and output bindings in the pinned transaction adapter. |

The online reader limits a detached reply to 64 KiB of UTF-8. It checks both the envelope and the transaction inside `signedJson`. Supply one reply form, one value per JSON field and exact integer numbers without fractions or exponents. Preserve quoted amount and timing strings. Whitespace and object property order may vary. Input and output array order must match the request. A claimed spend ID alone cannot establish signature coverage.

If you receive a standard PSKT or a PSKB bundle, keep the original and request a full Co-sign file or [ordered plan](spend.md#ordered-plan-v1). Spend lists the entire bundle without selecting any transaction for signing. The pinned [native converter](https://github.com/kaspanet/rusty-kaspa/blob/cfafeb4c093fa37a303f1b9f19c58f986b870ce3/wallet/pskt/src/convert.rs) and [PSKT builder](https://github.com/kaspanet/rusty-kaspa/blob/cfafeb4c093fa37a303f1b9f19c58f986b870ce3/wallet/pskt/src/pskt.rs) use a signature operation count on these input paths. That field cannot replace a v1 compute budget.

The [isolated execution tests](../frontend/src/lib/platform/__tests__/cosignMixed.test.js) illustrate two compatibility limits. A Schnorr contract, ECDSA contract and ordinary fee input can share one online wallet review for the same participant. The offline reader rejects the ECDSA slot. A custom script that checks a public byte string and a Schnorr signature executes with either four or five argument bytes in the tested VM. The offline reader limits each additional argument to four bytes. A larger argument requires a compatible tool and independent verification of the original script. Never shorten an argument to fit a reader.

### Ordered transactions and state

The [Spend adapter](../frontend/src/lib/platform/advancedSpend.js) defaults to P2SH inputs followed by the supplied `fee_inputs`. An explicit [input order](spend.md#ordered-plan-v1) can place fee coins before or between contracts. The unsigned document records interleaved contract positions in `contract_inputs`. Signature requests, thresholds, bindings and fee ownership use the final positions. The 20261220 offline reader checks this layout. R2 readers reject interleaved copies. Include every output, including any change, when preparing an external plan. Each explicit fee input carries its own public Schnorr owner. An explicit list takes precedence over automatic fee selection. The transaction review shows the difference between all inputs and outputs as the fee. Check it before approving. Use numeric sequence and lock values from zero through 9,007,199,254,740,991. Larger values cannot pass through this submission adapter exactly.

Each continuing output names its authorizing input and existing covenant ID. Check the successor script and value separately. For a second transaction, obtain the parent's actual transaction ID, output index, lock, amount and binding. A locally computed transaction ID cannot establish that the node accepted or indexed it. A missing or changed coin stops the online workflow. Signing a child requires its own review.

A plan with only complete P2SH witnesses and no signing slots uses the keyless review path. The adapter returns a check-only transaction. This shape cannot become a Co-sign file. The node still needs to check the coins and execute the transaction. Submission requires an independent decision. A supplied witness may itself authorize spending. Treat exported files as sensitive and restrict sharing.

## Custom P2SH inputs from an event

The [site SDK](../frontend/public/site-sdk/v1.js) passes a plan to `Covex.tx.partial(plan, note)`. For each custom input, supply the original `redeem_hex`, outpoint, value, compute budget, timing and applicable covenant ID. Use one of these two witness forms on that input.

Provide the complete `signature_script_hex` and its `sig_slots` with byte offsets as before.

Provide `unlocking_args` in push order. A hex string pushes public bytes. An empty string pushes an empty value. An object names a signature slot with an explicit public `signer` and optional `param`, `scheme`, `sighash` and `optional` fields. The [assembler](../frontend/src/lib/platform/cosignWitness.js) calculates each offset and appends the redeem script once. Supplying both forms fails before wallet approval.

For example, the [isolated two-branch test](../frontend/src/lib/platform/__tests__/cosignMixed.test.js) uses a redeem script that swaps the two arguments, consumes the flag and checks a different public key on each branch. The following constructs just the arguments for that script. Other scripts may require a different order or encoding.

```js
function branchArguments(release, sellerPublicKey, refundPublicKey) {
  return [
    release ? '01' : '',
    { signer: release ? sellerPublicKey : refundPublicKey, param: 'approval' },
  ]
}
```

The argument form accepts up to 1,000 entries per input and 65,535 bytes per data push. File, transaction, VM and relay limits still apply. The arguments become visible in the shared file and eventually on-chain if spent. Never include a private key, wallet secret or confidential data. Covex cannot infer the selected branch's meaning from an arbitrary redeem script. Verify it independently before signing. Keep the full Co-sign file and the original agreement. The offline tool accepts a narrower set of witnesses and cannot recover every custom branch.

Participants can work from copies of the same initial spend. Use **Join another copy** or `Covex.tx.status(partial, other)` to combine signed copies. Save the resulting `partial` after each merge. Use `Covex.tx.complete(partial, true)` to assemble a check-only body after coin verification. Assembly alone does not run the script or establish node acceptance.

## How inputs are checked

The [Co-sign bridge](../frontend/src/lib/platform/cosign.js) accepts the existing version 1 partial format. The [online checks](../frontend/src/lib/platform/cosignReview.js) run separately from the [offline reader](partial-recovery.md). Opening a local file does not query the node for its inputs. Signing, completing a creator request, checking and sending require a fresh read of the referenced coins.

Each contract witness must push its arguments and finish with the redeem script matching the previous P2SH lock. Signature slots must be distinct complete 65-byte pushes. A key-controlled fee input must have a matching standard Schnorr lock and cover at least one output.

Required signers within a threshold count toward that threshold. An optional participant whose input already has quorum receives no request for that input. Each approval can cover multiple requested inputs. Each input must use one scheme and hash type per signing account.

The verifier checks the original input digest, public key, scheme and hash type. It refuses unexpected signatures or a changed transaction. A key cannot serve as both a wallet and a delegated signer on the same input. A change to the reviewed copy during approval requires reopening it. The app preserves the original unsigned content and rechecks every signature during final assembly.

Successors use the referenced authorizing input. New covenant IDs are recomputed from its outpoint and the indexed outputs in the group. The node must still enforce the covenant rules.

If contract inputs fall short of the outputs **plus fees**, the planner considers wallet coins even when the contract covers the outputs alone. Amounts use integer sompi. The mass calculation includes the full witness sizes, payload, compute budgets and bound outputs. The app checks storage mass separately and repeats the checks with the final witnesses.

The online review allows up to 48 contract inputs, 12 fee inputs and 49 outputs including change, subject to the partial file and mass limits. Wallet-funded spends refuse unallocated value of 0.05 KAS or more above the fee estimate. A fixed contract-only fee can exceed that margin up to 0.1 KAS under the current review policy. These are local protections. Relay policy can still refuse a transaction.

Node reads share one request per distinct locking address and use an 18-second overall deadline. An unindexed parent cannot pass this path. Inputs are checked against local reservations again after each response. A transaction can still lose a race after review.

## Reproduce the checks

From `frontend/` with the locked dependencies and three Playwright browsers installed, run the following. Set `COVEX_TOCCATA_REPLAY2` to the trusted local replay executable if it is outside the default debug build directory. Check for skipped VM tests.

```sh
npm test -- --maxWorkers=2 cosignExchange cosignReview cosignMixed cosignHandlers pendingSlot partialSpend partialRecovery spendStory sessionOnlyPlan mixedSpendRecovery projectBatch
node scripts/check-spend-recovery.mjs chromium firefox webkit
```

The [mixed fixture](../frontend/src/lib/platform/__tests__/cosignMixed.test.js) combines two compiled contract branches, Schnorr and ECDSA participants, two fee coins and two recipients. The local VM executes all four inputs and rejects a one-sompi change. The [browser fixture](../frontend/scripts/check-spend-recovery.mjs) covers a missing fee coin, changed route, cancellation, retry, rejection and a single simulated submission. The fixtures use isolated identities and mock the network.

The same local replay checks two independently approved branches with two fee inputs. Changing either selector fails. The offline reader combines the two returned copies and produces the same check-only transaction as the event. A separate spend combines different two-of-three quorums across two treasury coins and one fee payer. Both readers also agree on that transaction. Removing one required approval from the second treasury fails its replay while the first still passes.

The [exchange test](../frontend/src/lib/platform/__tests__/cosignExchange.test.js) recreates the established offline request and combines independent replies. The [four-input example](../frontend/src/lib/platform/__tests__/cosignMixed.test.js) also shows how to verify distinct contract signatures and separate fee payers against the same transaction. The browser test downloads a request and reply, reloads under a different simulated account, rejects a mismatched ID and imports the verified reply locally.

## Conformance evidence

The following checks use isolated identities, synthetic previous outputs and the local replay executable. Replay covers script execution in the supplied context. It cannot establish network activation, UTXO availability, relay policy, acceptance or confirmation.

| Case | What succeeded | What failed as expected |
|---|---|---|
| [Time and two constrained successors](../frontend/src/lib/platform/__tests__/cosignMixed.test.js) | A bound witness-only input with sequence 17 spends at lock 100 into two specified scripts carrying 48,000,000 and 49,000,000 sompi. | Lock 99, reducing either amount by one sompi, reversing the outputs or removing a binding fails local replay. |
| [Sequential transaction](../frontend/src/lib/platform/__tests__/cosignMixed.test.js) | Both outputs of that synthetic parent are referenced by the computed parent ID. Two contract owners and two independent fee payers sign separate copies. All four inputs execute at lock 110. | A one-sompi mutation breaks all four approvals. A changed parent outpoint fails the mocked coin read. |
| [Custom arguments and recovery](../frontend/src/lib/platform/__tests__/cosignMixed.test.js) | Two script branches and two fee inputs produce an identical online and offline check-only body. A separate pair of treasury inputs uses different two-of-three quorums. | Swapping either branch flag fails. Removing an approval on the second treasury breaks that input while the first still executes. |
| [Interleaved inputs](../frontend/src/lib/platform/__tests__/cosignMixed.test.js) | Three different permutations of two contracts and two fee coins retain exact sequences, budget, payload, signer positions and authorization. The 20261220 reader and online assembly agree byte-for-byte on the check-only transaction. | Duplicated positions, missing fee slots, conflicting public payload evidence and SINGLE without a corresponding fee output are refused. |
| [Session recovery and mixed replies](../frontend/src/lib/platform/__tests__/cosignExchange.test.js) | A saved partial resumes with only outstanding signatures or identical previous signatures plus all outstanding ones. A wallet transaction reply supports Schnorr and ECDSA on separate inputs. | An altered earlier signature, wrong key, missing approval, wrong scheme or repeated index fails import. |
| [Review integrity](../frontend/src/lib/platform/__tests__/cosignReview.test.js) | Verified inputs, fee, mass and participant coverage remain tied to the reviewed transaction. | Stale records, invalid fees, mismatched locks, edited destinations, wallet rejection and concurrent changes stop their respective checks. |
