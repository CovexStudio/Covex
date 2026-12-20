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

Separate files require one public-key slot per selected participant per input with `SIGHASH_ALL`. An account can cover multiple inputs in one review, including a Schnorr contract, an ECDSA contract and a Schnorr wallet coin. The online reader accepts compact 64-byte signatures in lowercase hex without a hash-type suffix. Name the exact `pubkeyHex`, `index`, `signatureHex`, `scheme` and numeric `sighashType`. Schnorr uses an x-only key. ECDSA uses a 33-byte compressed key and a low-S signature. The independent offline reader supports its narrower Schnorr subset. Keep using full Co-sign copies for delegated sessions, overlapping slots, partial selections or other signature hash types.

A spend ID identifies the unsigned document. A transaction signature authenticates its Kaspa digest. Compare the ID separately and verify any descriptions with the participants. **A Covex signing request uses the Covex Wallet `signPskt` interface.** Standard PSKT file conversion is unavailable. The pinned `@onekeyfe/kaspa-wasm` 1.0.2 transaction round trip omits v1 compute budgets and covenant bindings. Reconstructing those fields from guesses would change the spend.

## How inputs are checked

The [Co-sign bridge](../frontend/src/lib/platform/cosign.js) accepts the existing version 1 partial format. The [online checks](../frontend/src/lib/platform/cosignReview.js) run separately from the [offline reader](partial-recovery.md). Opening a local file does not query the node for its inputs. Signing, completing a creator request, checking and sending require a fresh read of the referenced coins.

- Each contract witness must push its arguments and finish with the redeem script matching the previous P2SH lock. Signature slots must be distinct complete 65-byte pushes. A key-controlled fee input must have a matching standard Schnorr lock and cover at least one output.
- Required signers within a threshold count toward that threshold. An optional participant whose input already has quorum receives no request for that input. Each approval can cover multiple requested inputs. Each input must use one scheme and hash type per signing account.
- The verifier checks the original input digest, public key, scheme and hash type. It refuses unexpected signatures or a changed transaction. The app preserves the original unsigned content and rechecks every signature during final assembly.
- Successors use the referenced authorizing input. New covenant IDs are recomputed from its outpoint and the indexed outputs in the group. The node must still enforce the covenant rules.
- If contract inputs fall short of the outputs **plus fees**, the planner considers wallet coins even when the contract covers the outputs alone. Amounts use integer sompi. The mass calculation includes the full witness sizes, payload, compute budgets and bound outputs. The app checks storage mass separately and repeats the checks with the final witnesses.
- The online review allows up to 48 contract inputs, 12 fee inputs and 49 outputs including change, subject to the partial file and mass limits. Wallet-funded spends refuse unallocated value of 0.05 KAS or more above the fee estimate. A fixed contract-only fee can exceed that margin up to 0.1 KAS under the current review policy. These are local protections. Relay policy can still refuse a transaction.
- Node reads share one request per distinct locking address and use an 18-second overall deadline. An unindexed parent cannot pass this path. Inputs are checked against local reservations again after each response. A transaction can still lose a race after review.

## Reproduce the checks

From `frontend/` with the locked dependencies and three Playwright browsers installed, run the following. Set `COVEX_TOCCATA_REPLAY2` to the trusted local replay executable if it is outside the default debug build directory. Check for skipped VM tests.

```sh
npm test -- --maxWorkers=2 cosignExchange cosignReview cosignMixed cosignHandlers pendingSlot partialSpend spendStory
node scripts/check-spend-recovery.mjs chromium firefox webkit
```

The [mixed fixture](../frontend/src/lib/platform/__tests__/cosignMixed.test.js) combines two compiled contract branches, Schnorr and ECDSA participants, two fee coins and two recipients. The local VM executes all four inputs and rejects a one-sompi change. The [browser fixture](../frontend/scripts/check-spend-recovery.mjs) covers a missing fee coin, changed route, cancellation, retry, rejection and a single simulated submission. The fixtures use isolated identities and mock the network.

The [exchange test](../frontend/src/lib/platform/__tests__/cosignExchange.test.js) recreates the established offline request and combines independent replies. The [four-input example](../frontend/src/lib/platform/__tests__/cosignMixed.test.js) also shows how to verify distinct contract signatures and separate fee payers against the same transaction. The browser test downloads a request and reply, reloads under a different simulated account, rejects a mismatched ID and imports the verified reply locally.
