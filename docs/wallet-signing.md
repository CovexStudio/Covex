# Covex wallet signing and recovery

[Build → Spend](spend.md) sends one exact transaction at a time for review. Several owned inputs may share the same review. A connection cannot authorize future state transitions. [Co-sign](cosign.md) documents independent approvals and signed transaction replies.

## Authorization

Studio Manage and the co-sign page show a local review sheet for Kaspa mainnet. The review identifies the signing account when available, each output lock and amount, the fee, and the net wallet change. Expand each output to inspect its address or script. A script address alone cannot establish what a contract will do.

Continuing sends the request to the connected provider for independent user approval. The page has no signing key. An available mobile Covex provider with account, network and PSKT support is preferred for a new connection without a saved preference. Hosted and extension transports retain their separate permission prompts. Closing a local review cancels it. Closing an external prompt is provider-dependent.

`WalletContext` uses one active approval per mounted wallet context. Disconnects, account changes, network changes and cancellation invalidate pending work. A late reply cannot complete a cancelled operation. Each new attempt requires a user action.

## Selecting signatures

The short input form `[0, 1]` means Schnorr with `SIGHASH_ALL` on both inputs. Use an explicit entry for a different commitment, such as `{ index: 0, scheme: 'ecdsa', sighashType: 132, p2sh: true }`. This example means SINGLE with ANYONECANPAY on a script-hash input. It applies only if the covenant expects that signature and a corresponding output exists.

`walletSignEntries` preserves the chosen scheme and sighash on both covenant and fee inputs. This matters even for refusals. A plain key input requesting NONE is refused. SINGLE on a plain key input requires the corresponding output. Both checks also apply with ANYONECANPAY. The app snapshots the input choices and review text before network lookup. Returned signatures must cover exactly the selected inputs and any supplied type metadata must agree with the request.

Standard ECDSA locks use a 33-byte compressed public key followed by `OpCheckSigECDSA` (`0xab`). The wallet derives the recipient from that script and rejects a 33-byte key followed by the Schnorr opcode. The [capability matrix](kaspa-capability-matrix.md) links to the reference implementation.

The [interrupted review guide](wallet-resume.md) describes reload, provider changes and late replies. If an interruption occurs after a wallet payment request has been handed off, check your wallet history before attempting it again.

## Spend lifecycle

| Step | Exit condition and recovery |
| --- | --- |
| Prepare | Studio reads spendable coins and builds the exact plan. Ordinary setup reads have a 20 second deadline. Correct invalid amounts, addresses or unallocated value before continuing. |
| Review | The dialog expires after 120 seconds. Escape and Cancel leave the form intact. Retry Sign opens a new review. Reset clears feedback. Reconnect Wallet opens wallet selection. |
| Approve | The network check has 12 seconds and the PSKT request has 155 seconds. The wallet context enforces a 180 second overall bound. Deadlines are checked on focus, visibility changes, page restoration and reply, including after suspension. |
| Verify | Recompute digests from the original request and check every requested input against the connected public key. Refuse missing, duplicated, incorrect or unrequested signatures and changes to the original transaction. |
| Check | A check-only request asks the engine to validate the signed spend. It cannot authorize a later submission. Studio requires a fresh review and approval to send. |
| Share | Co-signing creates a verified partial copy. Shared slots may receive the new signatures as stated in the review. If sharing fails, save the verified local copy before leaving. |
| Submit | Studio sends only after approval for submission. A complete co-signed spend has its own Send to Kaspa confirmation. The relay call has a 20 second default timeout. Cancellation stops being available once posting starts. |
| Reconcile | The relay must acknowledge submission and acceptance for the locally computed transaction ID. A lost or ambiguous response leaves the ID visible and disables resubmission. Check confirmation reads that exact ID from the public index with a 12 second deadline. A missing index result can mean indexing delay. Check wallet history before taking another action. |

Acceptance by the relay and acceptance on chain have separate indicators. An index result does not establish settlement finality. There is no automatic resubmission or signature retry.

## Wire compatibility and limits

- Plan inputs carry the previous output, amount, lock, input index, compute budget, sequence and applicable covenant ID. Wallet-controlled fee inputs and P2SH signature slots keep their separate sighash and scheme metadata. The wallet checks the script-hash lock for inputs marked P2SH.
- The verifier uses the wallet's PSKT digest implementation and verifies returned Schnorr or low-S ECDSA signatures with the connected account's public key. The server must still validate authoritative UTXOs, witnesses, execution and relay eligibility. A valid signature alone cannot establish covenant correctness.
- Creator plans represent amounts in decimal sompi. Use strings for amounts larger than the exact JavaScript number range. The existing submission adapters use JSON numbers for lock time and sequence, so these two values must be nonnegative integers at most 9007199254740991. Larger values fail before signing. Values above 32 bits retain their upper bits within this range.
- Co-signing never rewrites the current URL with a new signature. Imported fragment links and explicitly shared copies can contain authorization material. Anyone holding a complete signed transaction can submit it. Share only with intended participants. A local copy can be lost on refresh unless saved.
- The review and cancellation states belong to the current page. Provider recovery on a killed browser process, native handoff, installed PWAs and hardware devices require separate validation. The page cannot revoke signatures already issued by an external wallet.

## Reproduce isolated checks

From `frontend`, with dependencies and Playwright engines installed, run

```sh
npm test -- src/lib/walletApprovalLifecycle.test.js src/lib/verifyPlanSignatures.test.js src/lib/phase1Signing.test.js src/lib/platform/__tests__/
node scripts/check-spend-recovery.mjs chromium firefox webkit
```

The browser harness runs the Studio spend form at widths 320 and 1440 and the co-sign page at 390. It uses generated test keys, a local PSKT signer, synthetic coins and mocked relay and index replies. It rejects unexpected network requests. Set `COVEX_REVIEW_DIR` to capture Chromium review, refusal and submission screenshots. These checks cover cancellation, late replies, rejection, retry, excessive fees, check-only execution, ambiguous submission, confirmation lookup and duplicate action suppression. They do not exercise a live wallet, node or funded transaction.
