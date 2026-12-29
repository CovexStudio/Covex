# Recover a Co-sign spend offline

[Public Spend records](external-projects.md) can describe an output and its redeem script. The offline Co-sign tool still requires the complete Co-sign document. A public record alone contains no signatures and cannot substitute for the original signed file.

Use this utility when you have a Covex **Co-sign v1 JSON file**, independently confirmed previous outputs and access to the original participants. It can check and combine their signatures across several contracts and a separate fee payer. The original coin locks and signature requirements still apply.

The tool cannot restore a lost key, discover UTXOs, execute arbitrary contracts, contact a wallet or broadcast. It accepts public data and signatures only. Do not select files containing private keys, recovery phrases, session secrets or private contract arguments. A finished signed transaction can move funds in someone else's hands. Protect each file, including partial copies.

Save [covex-recovery-20261227-r2.zip](https://github.com/CovexStudio/covex-recovery/blob/c07c8905e038e575dabe00680ca666242cb6e269/releases/20261227-r2/covex-recovery-20261227-r2.zip?raw=true) from the same revision as the [verification guide](https://github.com/CovexStudio/covex-recovery/blob/c07c8905e038e575dabe00680ca666242cb6e269/docs/offline-kit.md). Check the ZIP and the extracted files against an independently trusted copy of [SHA256SUMS](https://github.com/CovexStudio/covex-recovery/blob/c07c8905e038e575dabe00680ca666242cb6e269/releases/20261227-r2/SHA256SUMS). If any file differs or you cannot verify the reference, leave the readers closed.

Open `partial-recovery.html` for a Co-sign request. A public Logic Studio project uses `project-recovery.html`.

### Compatibility with older copies

Use **20261227-r2** for either reader. Both require a fresh `covex.unspent.v1` observation. Include every input, including fee coins. Use a single synchronized mainnet tip and record the time in UTC milliseconds. A check expires after 15 minutes. A clock that moves backwards during review also blocks export. Keep the original file and approvals. After expiry, collect fresh evidence and review the transaction again.

The original Co-sign v1 request still works with new independent evidence. The Co-sign reader has required current observations since 20261226. The earlier readers accept records without an observation time or unspent status. Before 20261227 the Logic project reader relies on your own check of the previous output. The original 20261227 Logic reader blocks stale exports but can leave expired controls visible. Revision 2 clears them immediately.

For either reader, confirm that every input remains unspent with a trusted node before signing or submitting. If an input has been spent, stop. Verify any successor independently and prepare a new request for the current output.

The **20261220** and **20261221** archives share the earlier Co-sign reader. It accepts earlier Co-sign v1 documents as well as interleaved fee inputs. When fee coins appear between contract coins, the unsigned document includes a sorted `contract_inputs` array of zero-based contract positions. The reader checks the actual previous locks and signature positions before showing which inputs are fee coins. Older R2 readers reject this layout and public payloads. Keep historical copies unchanged and verify the dated reader before switching.

If the reviewed transaction has a public payload, add a top-level `payloadHex` field to the independent records alongside `spendId`. For example, four public bytes can be recorded as `"payloadHex": "0001aaff"`. Obtain the agreed bytes independently. Missing or different evidence stops review. The maximum is 8,192 bytes. Omit the field for an empty payload.

## Build and verify

Start in `frontend/` with a trusted source revision, Node 22 and the dependencies installed from the matching lockfile. The independent build requires no running application or node. It writes one file in a directory you choose and refuses to replace an existing file.

```sh
umask 077
output=$(mktemp -d)
node tools/partial-recovery/build.mjs "$output"
sha256sum "$output/partial-recovery.html"
```

Compare the printed SHA-256 with a build from a separately verified copy of the same revision and dependencies. Verify the transferred file again on your offline device. A hash from the same untrusted download cannot establish provenance. Keep the HTML and your digest together on protected storage. These commands produce a separate local tool. They leave the published cold kit, project tool and historical checksums unchanged.

Open the HTML directly in a disconnected browser. Embedded or hosted copies keep file selection disabled. The page has a hash-based content policy and keeps the working set in memory. **Clear all** resets the page, including any unfinished file read. Save the updated Co-sign copy before closing. Clearing the page does not erase browser download history, saved files or operating-system copies.

## Obtain independent records

1. Confirm the full spend ID with the participants using a separate trusted channel. The ID commits to the unsigned Co-sign document. It differs from the eventual transaction ID.
2. Consult your own synchronized node or independently verified records. Check every outpoint, asset amount, lock and covenant binding. Include the fee coins. Verify that the coins are still unspent and eligible under the rules and timelocks. Do not copy the sender's assertions into a second file as evidence.
3. Obtain all input records at the same tip of the synchronized mainnet node. Record its tip hash, decimal DAA score, and the UTC time of observation in Unix milliseconds. For each requested outpoint, obtain the creating block's DAA score and an explicit unspent status. If the node reports a spent or missing output, stop. Check the actual consumer. A possible successor requires its own independent evidence and a new reviewed spend. Do not copy previous signatures to it.
4. Save a JSON document with one entry per input, replacing all placeholders. Use lowercase hex. Amounts are positive decimal **strings in sompi**. Both DAA scores are positive decimal strings. The script omits the two-byte version. For a bound input replace `null` with its 64-character covenant ID. Use `synced` and `unspent` only for confirmed observations. The zero timestamp below is deliberately invalid.

```json
{
  "network": "mainnet",
  "spendId": "<64 hex characters>",
  "observation": {
    "schema": "covex.unspent.v1",
    "synced": true,
    "tipHash": "<64 hex characters>",
    "tipDaaScore": "<decimal digits>",
    "observedAtMs": 0
  },
  "coins": [
    {
      "txid": "<64 hex characters>",
      "index": 0,
      "amountSompi": "<decimal digits>",
      "unspent": true,
      "blockDaaScore": "<decimal digits>",
      "scriptHex": "<raw locking script>",
      "version": 0,
      "isCoinbase": false,
      "covenantId": null
    }
  ]
}
```

The offline review expires **15 minutes after the recorded observation**. This is a local review limit. A chain can change sooner. The tool has no network access and cannot authenticate the recorded time, node identity or unspent claim. Verify those independently. For a plan whose previous score is recorded as zero, the tool requires a positive independently observed score. It checks every known plan score against the record and refuses scores beyond the reported tip.

A future, expired or missing observation prevents review. Expiry or a clock reversal during review stops signature requests, merges and final assembly. Save the original Co-sign copy, obtain fresh independent records and reopen both files. Correct your device clock when necessary. Never edit a time or spent flag to pass review. The signature set remains sensitive after the observation expires.

## Check and exchange files

1. Load both files. Choose **Review spend**. Compare every recipient, amount, fee, outpoint, lock, input sequence, budget, covenant, public key and signature requirement against the original agreement. Input and output numbers start at zero. Open **Lock and unsigned witness** to inspect the redeem script. Confirm only after independent review.
2. For each missing participant, **Save signing request** creates a JSON envelope with `id`, `txJsonString` and `options.signInputs`. The transaction contains all inputs and outputs. The requested indices cover only that participant's outstanding slots. Use a compatible independent signer that reviews the whole transaction, validates the requested inputs, and requires explicit approval. The envelope is a Covex signing request, not a standardized PSKT file.
3. Either exchange compatible Co-sign v1 copies or return an external reply in the following format. An explicit signer key is required. Each raw Schnorr signature is 64 bytes **without** the hash type suffix. A nonmatching ID, unknown signer, invalid signature, duplicate response or conflicting copy leaves the current spend unchanged.

```json
{
  "id": "<same spend ID>",
  "signatures": [
    {
      "index": 0,
      "pubkeyHex": "<64 hex characters>",
      "signatureHex": "<128 hex characters>",
      "scheme": "schnorr",
      "sighashType": 1
    }
  ]
}
```

4. Choose **Check and merge**. Recheck the updated signature counts and confirm again before saving. **Save Co-sign file** preserves the original unsigned content and verified signatures in the same format as the application. Reopen that copy with the independent records to resume.
5. When every requirement is met, **Save for node check** creates a signed request with `check_only: true` in the application's covenant check format. Check this flag and the exact transaction independently before using any external software. A flag cannot constrain a recipient that takes the embedded transaction. A trusted local node must still check live coins, signatures, contract execution, timing, mass and relay policy. Decide separately whether to submit.

## What this path checks

The v1 canonical unsigned content, spend ID, threshold counts, empty signature pushes, key identities and each supplied Schnorr SIGHASH_ALL signature. The reader validates the previous P2SH lock against the pushed redeem script and checks that every named signing key appears as a constant. These structural checks cannot prove a rule or establish the actual threshold enforced by the script.

Native mainnet v1, empty or independently matched public payload, version 0 standard addresses, unbound P2PK fee coins, and continuing covenant bindings. Exact integer input and output sums. The tool rejects estimates over 100,000 compute or transient mass or 500,000 storage mass. It applies the application's buffered call fee floor and rejects fees above 5 million sompi or 10% of input value. These conservative limits can exclude valid spends.

Up to 48 P2SH contract inputs, 60 inputs total, 49 outputs and 200 slots. Witnesses up to 1,650 bytes may contain signature slots and small public selectors up to four bytes before the redeem script. Every contract input must have a signer. The limit per file is 512 KiB, including a maximum of 192 KiB for the unsigned content.

Session signing, new covenant IDs, ECDSA, other hash types, preimage workflows, arbitrary witness arguments, unsigned project archives and entire application backups require different procedures. Never edit a file to force acceptance. Obtain the correct original export or use the appropriate versioned recovery tool.

## Offline regression tests

From `frontend/`, with local browsers and the Toccata binaries installed, run the following. Set `COVEX_TOCCATA_EXEC` and `COVEX_TOCCATA_REPLAY2` to the trusted local executables if they are outside the default debug build directory. Check for skipped native tests.

```sh
npm test -- --maxWorkers=2 partialRecovery src/lib/platform/__tests__/partialSpend.test.js src/lib/logicProject.test.js src/lib/logicSpend.test.js
ENGINES="chromium firefox webkit" node scripts/check-partial-recovery.mjs
```

The local VM test executes both compiled Treasury 2-of-3 witnesses and a separate fee input against synthetic previous outputs. It checks all three again after a one-sompi mutation and expects rejection. The browser test exercises missing, stale and spent evidence, independent coin mismatch, expiry after signature collection, external requests and replies, a second partial file, interrupted reads, recovery from a saved copy, check-only export and eight viewport sizes. These checks cover isolated fixtures and browser engines, without a relay submission or physical device test.

See [the offline adapter](../frontend/src/lib/partialRecovery.js), [Co-sign serialization](../frontend/src/lib/platform/partialSpend.js), [the local build](../frontend/tools/partial-recovery/build.mjs) and [the browser check](../frontend/scripts/check-partial-recovery.mjs).
