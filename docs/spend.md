# Spend an existing Kaspa output

[Open Spend](https://covex.studio/build?mode=spend)&emsp;[Import format](external-projects.md)&emsp;[Co-sign](cosign.md)&emsp;[Offline recovery](partial-recovery.md)&emsp;[Opcode evidence](kaspa-capability-matrix.md)

## Find the coin

Choose **Spend** in Build. Use a wallet project, an indexed covenant identifier, a transaction ID followed by a colon and the zero-based output index, a mainnet script address, redeem hex or **Import file**. An external output needs no event. A successful lookup grants no publication or spending authority.

The index may know only a deployment transaction. If a covenant ID does not resolve, use the actual unspent outpoint with its redeem script. An outpoint without a script can require a public transaction lookup. A script address can cover several coins. Select the intended one. The node query checks the script, value, outpoint and any binding. Only public references are sent during lookup. **Save public record** keeps reconstruction data separate from unlocking arguments. Review any imported metadata independently. Source, ABI, constructor arguments and state are declarations unless independently reproduced.

### External files

**Import file** accepts public Spend records, supported recovery records, ordered plans, Co-sign documents, Build source projects and individual source files. Assembly (`.asm`), hexadecimal text (`.hex`) and raw redeem bytes (`.bin`) are inspected locally. Use the original binary when exact push encodings matter. SilverScript (`.sil`) and Argent (`.arg`, `.argent`) open for inspection before any compiler request. Enter the public constructor array and, for Argent, the intended actor. **Compile public source** sends this material to the compiler only after your selection. Compare the resulting script with the deployed output. Compiler version, actor, constructor values and evolving state can change the bytes.

### Inspect a PSKT or PSKB

Use **Import file** in Spend. A `.pskt` can contain an inner JSON transaction, a JSON role record or the [native PSKT prefix followed by hex-encoded UTF-8 JSON](https://github.com/kaspanet/rusty-kaspa/blob/v2.3.0/wallet/pskt/src/pskt.rs#L176-L186). A `.pskb` contains [PSKB followed by a hex-encoded JSON array](https://github.com/kaspanet/rusty-kaspa/blob/v2.3.0/wallet/pskt/src/bundle.rs). The file limit is 512 KiB. Keep confidential witnesses offline.

Each transaction is reported separately in file order. Compare previous outpoints, versioned locks, amounts in sompi, sequences, minimum times, fallback lock time, signature types, compute budgets and covenant bindings. Output authorizers refer to zero-based input positions. The report shows a difference between the supplied totals only when every amount and distinct outpoint is present and the arithmetic is consistent. It does not establish a network fee. An input's recorded DAA score and coinbase flag are claims from the file.

The file digest covers the exact original bytes. Payloads, redeem scripts and final scripts appear as lengths and SHA-256 digests of the decoded bytes. When a redeem script and a version-zero P2SH lock are both present, `redeemMatchesLock` compares the supplied script with the lock in the file. No previous output or signature is authenticated by this inspection. **Save original file** retains all original fields, including witnesses. **Return to Spend** restores your previous work.

**Change file wrapper** offers inner JSON, PSKT hex or PSKB where the destination format and size permit. A single unwrapped PSKT v2 record with transaction version 1 must carry explicit amounts, locks, outpoints, sequences, budgets and previous-output DAA scores and coinbase flags. Inputs and outputs need a `bip32Derivations` map and a `redeemScript` field. Inputs also need `partialSigs` and `finalScriptSig`. An unused map can be empty. An unused script can be `null`. Omitting the field is different from providing that value.

Role wrappers and multiple records remain inspection-only. Quoted transaction integers, repeated inputs, incomplete output bindings, conflicting redeem scripts and malformed partial signature entries disable wrapper changes. The inspector checks signature encoding only. Two encodings of the same public key in a signature or derivation map can collapse into a single entry in a receiving SDK, so those maps also disable wrapper changes. Malformed files and ambiguous field spellings can be rejected outright.

The inspector checks extended public key checksums, compressed points and duplicate identities across prefixes. Only signature hash bytes 1, 2, 4, 129, 130 and 132 are eligible for wrapper changes. No signing permission follows from a supported byte. The original remains available after successful inspection.

A nonzero fallback lock time with no input minimum times needs special care. The [Kaspa 2.3.0 PSKT implementation](https://github.com/kaspanet/rusty-kaspa/tree/v2.3.0/wallet/pskt) can construct a transaction with lock time zero in this case. Verify the actual final transaction, including time, input budgets, extensions and covenant bindings, with the receiving tool before any authorization.

These are structural checks. They do not authenticate extended public keys or guarantee that another tool will accept the file. Unknown extensions and large integer literals travel unchanged in the inner JSON. A receiving SDK may discard them. See the [inspection tests](../frontend/src/lib/platform/__tests__/inspectPskt.test.js).

Standard PSKT files and signing requests cannot substitute for a full Co-sign file. The pinned SDK transaction adapter drops compute budgets and covenant bindings. The importer refuses these conversions before signing. Keep the original file and ask the sender for a lossless ordered plan or full Co-sign export. See [file compatibility](cosign.md#pskt-and-file-compatibility).

## Prepare and review

Use the single-output editor for a straightforward spend. It recognizes the exact x-only public key and CHECKSIG form. Fill the public arguments in stack order. Integer means minimal signed-magnitude script number. Boolean uses empty bytes or 01. Use bytes for exact encodings, selectors and already public statements. Signature inserts a slot for a 32-byte public signer. Never paste seed words, private keys or confidential witness material. Covex appends the redeem script. Any unallocated input value becomes a fee. The editor displays this amount and refuses excessive unassigned value.

Choose **Edit as plan** for multiple inputs, multiple outputs, continuation or explicit change. **Ordered plan** accepts the same JSON and full Co-sign files. The browser builds the proposed transaction locally. Compare every outpoint, signature slot, amount, budget, fee, mass estimate, binding and ordered output before continuing. Include change explicitly. No change or fee coin is inserted by this workspace.

**Save original JSON** retains the original ordered document for independent inspection, including quoted timing fields outside the wallet's exact range. Saving is local and does not establish spendability. **Save Co-sign file** preserves the reviewed transaction and any existing verified signatures for a separate session. A complete keyless witness can instead be saved using **Save check-only body**. A check-only flag cannot restrict someone who receives the embedded transaction. Only share with intended reviewers.

**Continue to Co-sign** checks the inputs again. Review the spend and request only the required wallet approvals. Keep the downloaded signing file private. The in-memory transfer expires in 30 seconds or on use. A reload needs the original file. Each new transaction requires its own review.

If all witness items are supplied without signing slots, **Check with engine** sends the witness and transaction to Covex for a check without submission. Only use information safe to disclose. **Review submission** opens a separate explicit decision before sending. A successful VM check cannot guarantee acceptance, inclusion or finality.

If submission is uncertain, retain the transaction ID. Reconcile with the node and check the original outpoints and successors before doing anything else. Never submit twice based on an empty page or a delayed response.

## Ordered plan v1

The default input order is all contract inputs followed by all explicit fee inputs. To interleave, use `input_order` with every zero-based index of that combined list exactly once. With contract inputs A and B and fee coin F, `[0,2,1]` means A, F, B. The second contract is now input 2. A continuing output authorized by B must name `"authorizing_input": 2`. Signature slots and threshold rules follow their respective inputs. SINGLE coverage uses the final positions. The engine executes the supplied output order unchanged.

The [working simnet factory](../frontend/scripts/simnet-plan.mjs) builds a funding transaction, timed split and mixed successor. The [automated exchange cases](../frontend/src/lib/platform/__tests__/cosignMixed.test.js) include a complete signed example with independent fee payers. These isolated examples use disposable test identities. Never use them for real funds.

| Field | Encoding |
|---|---|
| network, tx_version | mainnet and numeric 1 in the browser. Native subnetwork and zero gas |
| inputs | Ordered P2SH inputs. Supply previous_outpoint with transaction_id and numeric index, value_sompi as decimal text, redeem_hex, compute_budget, sequence, observed daa_score and covenant_id when bound. Optionally supply script_public_key_hex for an extra lock check |
| unlocking_args | Array of hex strings and signer objects in stack order. A signer object has signer, optional param, scheme, sighash and optional flag. Set min_signatures only for a compatible threshold script |
| signature_script_hex and sig_slots | Alternative to unlocking_args. Supply the entire push-only witness including final redeem. Each slot names a signer and witness_offset at the first signature byte after its 65-byte push prefix. Use zeroed placeholders for outstanding signatures |
| fee_inputs | Optional ordinary coins with explicit previous_outpoint, signer, value_sompi, sequence, daa_score and compute_budget. Use the actual owner's x-only key |
| input_order | Optional full permutation of the concatenated inputs and fee_inputs. Requires explicit fee inputs. Omitting it preserves the original layout |
| outputs | Ordered value_sompi and versionless script_public_key_hex. For a continuation add covenant with authorizing_input and covenant_id. The binding must correspond to the referenced input or a valid genesis group |
| lock_time, payload_hex | Exact decimal timing and even hex. Empty payload is allowed |

The accepted formats are constrained by [the plan reader](../frontend/src/lib/platform/advancedSpend.js), [transaction builder](../frontend/src/lib/platform/txSign.js) and [review checks](../frontend/src/lib/platform/cosignReview.js). The [public record schema](spend.schema.json) describes a coin, separate from a transaction or an approval. Review source independently before using any external file.

## Verification

Run the [node harness](../scripts/check-spend-simnet.sh) from the repository root with Node 22, installed frontend dependencies, Linux user and network namespaces, iproute2, Python with grpcio-tools, and matching Kaspa 2.1.0 source and executable. Set KASPAD to the verified binary and KASPA_SOURCE to its source checkout. The harness requires only loopback, starts a new simnet database for each mode and never connects to a public node. No consensus parameter overrides are used.

Four separate databases cover confirmed and pending parents, interleaved fee inputs and a public hashlock with a relative delay. Set both `SILVERC_PATH` and `ARGENTC_PATH` to the trusted compiler executables to include the fifth simnet run. Without them the harness reports the omission. The compiled run funds seven independent P2SH outputs and verifies all seven spends, including the amounts and locks of every resulting coin. These deterministic test keys and the open Argent hold branch are unsafe for real funds.

| Isolated case | Node result |
|---|---|
| Interleaved state inputs | Accepted a fee coin between two bound inputs with the payload `0001aaff`. The two successor authorizations use positions 0 and 2. The harness compares the transaction ID, output amounts, locks and bindings against the node. |
| Relative delay and public hashlock | Accepted an ordinary payer first and a contract second with sequence 3 and the expected public bytes. Rejected sequence 2 with fresh signatures, a different witness and a duplicate outpoint. |
| SilverScript single signature and joint branch | Accepted the signed releases. Rejected a witness with an extra stack item. |
| SilverScript committee | Accepted all three signatures. The counted branch using an empty middle signature failed. The pinned compiler checks the length of every typed signature. |
| Native Schnorr quorum | Accepted keys one and three on a two-of-three `OpCheckMultiSig` lock. |
| SilverScript escrow | Accepted joint completion and a separate timeout recovery with both required payouts. |
| Argent Counter | Accepted the lowered hold entry with zero initial count and no continuing output. This does not exercise a multi-actor transition. |

```sh
bash scripts/check-spend-simnet.sh
cd frontend
npx --no-install vitest run src/lib/spendLookup.test.js src/lib/spendPackage.test.js src/lib/platform/__tests__/cosignMixed.test.js
node scripts/check-wallet-account.mjs --spend
```

The browser check needs a built dist with route shells and installed Playwright engines. The mixed VM cases need the native toccata-replay2 executable. Simulation and node checks have distinct scopes.

| Capability | Evidence and limits |
|---|---|
| SUPPORTED AND VERIFIED END TO END in isolation | Kaspad 2.1.0 simnet accepted a version-one genesis, a two-output split and a subsequent transaction with both covenant inputs, one ordinary fee payer and three separate approvals. The node rejected lock 99, accepted 100 and verified the resulting amounts, locks and IDs. A second run admitted the signed child while its parent was still pending. The node harness uses the production construction library and isolated signer, independently of the browser |
| SUPPORTED WITH DOCUMENTED CONDITIONS | SilverScript, experimental Argent, assembly, hex and binary import, exact P2SH review, explicitly named signers, external claim and current Studio bindings. [Editor](source-projects.md), [funding](covenant-support.md), [signing](cosign.md) and [project](studio-projects.md) each require their own checks. Recovery needs the correct original files and authorization |
| COMPILER ONLY | An unfamiliar ABI may compile without a generated call form. Supply the exact witness and ordered transaction independently or stop |
| SIMULATION ONLY | Hypothetical DAA, participants and branch inputs in the lab. Browser tests mock network and wallet responses |
| SUPPORTED BY KASPA BUT NOT YET BY COVEX | The Spend UI admits a bounded native v1 subset. The adapter supports interleaved P2SH and ordinary Schnorr fee inputs, recognized output locks, zero gas, version-zero script keys and exactly representable timing. Alternative locks, the full uint64 timing range and arbitrary v0 construction need new lossless review and relay adapters. These are product limits |
| UNAVAILABLE ON THE ACTIVE NETWORK / UNSUPPORTED BY CONSENSUS | Check [per-byte activation and execution](opcode-capabilities.json). A missing UI, wallet feature or UTXO is not evidence that an operation is disabled |
| NOT VERIFIED | Arbitrary combinations, external private conditions, unrestricted proof context, real-money acceptance, the full range of relay policies and independent recovery for unknown programs |

The generic builder limits P2SH inputs to 48, fee inputs to 12 and planned outputs to 48. Review applies mass, storage, fee and payload checks. Funding has a 0.2 KAS product floor. Large or unusual transactions need separate validation against the actual node. The browser's node-visible input check can delay rapid spends even where a simnet child succeeds. A pending ID or DAA cannot safely replace a missing node observation. General pending-coin support requires a verified parent admission and eviction feed with reservations across signers.

Native PSKT conversion remains unavailable for bound v1 plans. The pinned SDK round-trip loses bindings and compute budgets. A compatible representation must preserve these fields and pass an independent finalization check. The supported exchange preserves ordered inputs and explicit approval. The offline tool has narrower limits. See the [compatibility matrix](cosign.md). Publication of an imported covenant separately requires creator proof. No source interpreter can infer an arbitrary oracle, authorize a payment or reconstruct a missing private witness.
