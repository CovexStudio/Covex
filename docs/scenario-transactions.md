# Transaction replay in Studio

Open **Test** in a project. Use **Compare cases** to exercise one path at a time with the original fixed scenario. Use **Transaction** to test a complete synthetic spend. All amounts in the editor are integer sompi. Only use fresh sample data. Scripts and sample witness bytes travel to the configured replay service. This tool never connects a wallet, spends a live UTXO or submits a transaction.

## Try a vault with a second coin

1. Open the sample vault. Select its two-signer path and keep the sample signers selected. Use **Same project lock** for output 1.
2. Select **Add input** to include the temporary P2SH signer. Select **Split output** and **Adjust last output to leave 0.01 KAS fee**. The fee here is an illustrative difference between the sums. It is not a recommendation.
3. **Run transaction**. Compare each input verdict with the overall result. Deselect a required signer and run again. The first input can fail even when the second accepts. Editing any field clears the last verdict.
4. Restore the signers and rerun. After acceptance, choose **Spend output 1 in a follow-up**. The service replays every parent input and checks the selected amount and script against the derived parent output. Change the child path, witnesses, lock time or outputs. Use **Return to parent** to revise the first transaction.

Generated paths use disposable browser identities only. For a raw project or the second coin's **Other P2SH script** option, supply a redeem script, witness items in push order and declared signature operations. A dash denotes an empty item in the UI. A literal `00` denotes one zero byte. Review the explicit raw data consent before sending. Proof programs, real signer identities, live event resolution and version-one binding contexts are outside this runner.

## Reproduce with the HTTP handler

Send JSON to `POST /script/scenario` on an isolated backend (the browser uses `/api/script/scenario`). This example requires two inputs and two outputs at input 0, and active input index 1 at input 1. Both output locks are trivial true scripts for this test only. They are unsafe for funds and nonstandard for relay.

```json
{
  "context": "p2sh-v0-transaction",
  "transaction": {
    "lock": "0",
    "inputs": [
      {"amount":"110000000","redeem":"b3529db4529c","sequence":"0","daa":"5","items":[],"sigops":1},
      {"amount":"70000000","redeem":"b9519c","sequence":"1","daa":"6","items":[],"sigops":1}
    ],
    "outputs": [
      {"value":"100000000","output":"51"},
      {"value":"79000000","output":"51"}
    ]
  }
}
```

Expected fee is 1,000,000 sompi. Remove the second output to fail only input 0. Restore it and change the second redeem to `b9009c` to fail only input 1. Amounts, lock times, DAA scores and sequences are unsigned decimal strings without leading zeros. Each `output` is hex script bytes at script version zero. For a follow-up, add `parent` at the top level containing its `transaction` and zero-based output `index`. The child has exactly one input. Its P2SH lock and amount must match that output. Only one parent is supported.

- Limits per transaction are 1–8 inputs and 1–8 outputs, each positive and no more than 1,000 KAS total inputs. Each redeem is 1–10,000 bytes. Each output script is 1–1,000 bytes. Each input permits 0–64 declared signature operations and at most 64 items of 2,048 bytes each, with at most 12,000 bytes of encoded witness before the final redeem push. The HTTP request limit and engine budget apply separately.
- Initial outpoints use the all-zero ID with the input index. The child uses the computed parent ID. The native engine replays a populated version-zero transaction at each active input index. A missing or timed-out engine gives no script verdict. Invalid parameters are refused. An execution rejection reports an input verdict and makes the aggregate fail. All primary engine calls share an eight-second execution bound per request.
- `reference_id` identifies a synthetic transaction. `trace` is SHA-256 over `replay_blob` at index zero including all inputs, outputs and witnesses. The browser independently reconstructs these bytes. A match associates a response with its request. It cannot authenticate the service or prove consensus acceptance.
- `fee_sompi` equals total inputs minus total outputs. Compute, storage, normalized transient mass, estimated bytes and the fee floor use the backend model with the supplied signature-operation declarations and assembled witnesses. The floor uses the larger of compute and normalized transient mass. A script pass says nothing about network maturity, actual UTXOs, relay, policy, sufficient fees, binding validation, mempool state or confirmation. A successful current spend can still create an unspendable output. Test the successor separately.

## Compare branches with raw witnesses

Use the assembly below in a **sample copy** and open **Test**. Neither test view funds scripts. These examples intentionally permit trivial spends and must never protect funds.

```text
OpIf
  OpTrue
OpElse
  OpFalse
OpEndIf
```

1. Under **Compare cases**, enable **Override witness for this case**. Enter `01` and set **Expected result** to **Accept**.
2. Select **Duplicate** and enter `00` on the second case. Choose **Reject**. Enable **Record execution steps** for that case. Confirm all data is synthetic, then run both cases. The second branch ends with `EvalFalse`. Use the step controls or the keyboard on the slider to inspect recorded visits.
3. Choose **Copy to transaction**. This creates a fresh local draft using the selected spending path, witness choices, exact timing, amount and destination. Changed destinations become explicit output selections. Omitted raw items stay absent. Temporary signatures are calculated on the final transaction during a new run. Copying neither sends data nor carries over consent. Review and confirm custom bytes again. Returning to **Compare cases** discards the edited transaction.
4. To contrast equal bytes and equal truth values, use redeem hex `010087` in a new sample. Compare the following inputs.

| Redeem hex | Witness text | Encoded witness before redeem push | Native result |
| --- | --- | --- | --- |
| `010087` | `00` | `0100` | Accepted, both items are a single zero byte |
| `010087` | `-` | `00` | Rejected, the empty item differs from a zero byte |
| `0087` | `-` | `00` | Accepted, both items are empty |
| `0087` | `00` | `0100` | Rejected, items differ |
| `0087` | blank | no bytes | Rejected, one operand missing |
| `00` | blank | no bytes | Rejected, the redeem program itself pushes false |

A case override accepts 0–32 hex items in push order separated by spaces. The transaction view accepts up to 64 per input. The first pushed item is deepest on the stack. A dash means a zero-length item. The hex byte `00` means a one-byte item. Neither is equivalent to omitting the item. Case overrides remain in Test memory and are excluded from project saves. Never enter private keys, live signatures or actual secrets. Use only synthetic witnesses and public scripts.

## Reading the evidence

Set the optional top-level `inspect` to a zero-based input index on a v0 request. Use `0` for the one-input cases. Only one input per request is recorded, and **Run cases** requests steps for the selected case only. The regular reference executable first returns each verdict. A known script error appears in `vm_error` as an enum name with parameters stripped. A process failure, unrecognized error or expired primary replay yields no verdict. Both v0 request shapes now return `trace` for input zero.

An available `inspection` with `state` equal to `recorded` contains the VM version, selected index, SHA-256 `digest` of that indexed populated replay, instruction count, script unit usage and budget, charged signature operations and `rows`. Each row is an array of the redeem byte offset, opcode byte, data-stack depth, alternate-stack depth and branch-active flag before that visit. Pushed bytes stay within a single instruction. No stack values, source text or opaque VM error payloads are returned by the recorder.

- **Active** means a visit on an enabled branch. **Skipped** means a visit on a disabled branch. **Control** identifies IF, NOTIF, ELSE and ENDIF. The helper derives branch status from actual IF operands in the pinned VM hook, including negative zero and nested inactive paths. The hook runs before execution and some resource checks. A visit does not prove that an instruction completed. A disabled opcode can fail before its visit, and final stack checks occur after the last visit.
- The recorder shows redeem visits only. The charged units and signature count cover the complete input, including the witness and lock. The charged total excludes a refused charge. The browser checks the v0 allowance of 9,999 free script units plus 100,000 per declared signature operation and bounds both stacks to 244 combined.
- Raw editor lines and columns require the complete source and each token to reproduce the exact bytes. Generated rule labels require exact script reconstruction. Other programs retain byte offsets. These locations do not map compiled bytes to SilverScript source.
- If the helper is disabled, exceeds bounds, times out, is unavailable or disagrees with replay, no execution steps are shown. A clearly labeled static listing can still show up to 256 instructions. The ordinary verdict remains authoritative for this synthetic transaction. The digest checks association and provides no service authentication.

## Optional recorder installation

The reference VM and optional recorder use the [separate pinned workspace](../backend/toccata-engine/Cargo.toml) with Rusty Kaspa **v2.0.1** at `cfafeb4c093fa37a303f1b9f19c58f986b870ce3` and post-Toccata flags. The operational node baseline is **2.1.0**. This replay runs offline and does not attest to the node's behavior. See the [VM execution hook](https://github.com/kaspanet/rusty-kaspa/blob/cfafeb4c093fa37a303f1b9f19c58f986b870ce3/crypto/txscript/src/lib.rs), [conditional operations](https://github.com/kaspanet/rusty-kaspa/blob/cfafeb4c093fa37a303f1b9f19c58f986b870ce3/crypto/txscript/src/opcodes/mod.rs) and [input budget](https://github.com/kaspanet/rusty-kaspa/blob/cfafeb4c093fa37a303f1b9f19c58f986b870ce3/consensus/core/src/mass/units.rs).

The [recorder](../backend/toccata-engine/examples/toccata-inspect.rs) is a separately built Cargo example. Ordinary binary builds and `COVEX_TOCCATA_EXEC` keep their existing roles. To enable it in an isolated Linux test environment with `/usr/bin/prlimit`, run from the repository root with the usual Cargo target layout.

```bash
(cd backend/toccata-engine && cargo build --locked --example toccata-inspect)
(cd backend/toccata-engine && cargo test --locked --example toccata-inspect)
export COVEX_TOCCATA_INSPECT="$PWD/backend/toccata-engine/target/debug/examples/toccata-inspect"
```

Run the regression commands below with both executables configured. Repeat without `COVEX_TOCCATA_INSPECT` for the disabled path. For a release, build with `--release --locked --example toccata-inspect` and stage the file under `target/release/examples` as a separate read-only executable. Record its checksum and rerun parity checks against the existing release replay executable before setting the optional absolute path in backend service configuration. Leave the regular replay setting unchanged. Activate the compatible backend before the UI. To roll back the recorder, unset the optional setting and restart only the affected backend using the existing release procedure. No database or node change is needed.

The backend retains its existing shared simulation permit through an optional 750 ms child deadline after primary replay. The child receives only bounded replay bytes over stdin, no inherited environment and no request arguments. Process limits include 256 MiB address space, one second CPU, 32 open descriptors, no file growth and no core dumps. Both wire and response are limited to 16 KiB. Each input's encoded signature script including redeem push is limited to 2,048 bytes for recording. Only the selected redeem program is traced, with at most 256 instructions, 32 KiB per formatted hook line and 1 MiB cumulative hook data. The helper discards incomplete, oversized or unrecognized recordings. Its output never participates in funding, signing, settlement or broadcasting.

## Replay the public arithmetic example

The [public source document](../frontend/public/examples/arithmetic.source.json) contains `OP_2 OP_3 OP_ADD OP_5 OP_EQUAL`. Its redeem bytes are `5253935587`. With no witness items, the reference VM accepts it. Changing only `OP_5` to `OP_4` yields `5253935487` and `EvalFalse`. Both visits show main-stack depths of 0, 1, 2, 1 and 2 before the five instructions. The example's network label does not initiate a connection. These are isolated interpreter checks using a synthetic outpoint.

After building the recorder and setting both paths as described above, run this single parity test from the repository root.

```bash
test -x "$COVEX_TOCCATA_EXEC" && test -x "$COVEX_TOCCATA_INSPECT" && test -x /usr/bin/prlimit &&
  (cd frontend && npm test -- --maxWorkers=1 src/lib/nativeInspection.test.js -t 'public arithmetic example')
```

## Regression commands

Set `COVEX_TOCCATA_EXEC` to the absolute path of the pinned local `toccata-exec` before running. Tests requiring the native executable must run with it configured. Use the repository root and Node 22.

```bash
(cd backend && cargo test --locked --bin covex-backend scenario:: -- --test-threads=1)
(cd frontend && npm test -- --no-cache src/lib/nativeInspection.test.js src/lib/transactionScenario.test.js src/lib/logicChecks.test.js src/lib/scenarioLab.test.js src/lib/scenarioBench.test.js src/lib/logicProject.test.js --maxWorkers=2)
```

See [request handling](../backend/src/scenario/multi.rs), [native fixtures](../backend/src/scenario/multi/tests.rs), [browser construction and replay checks](../frontend/src/lib/transactionScenario.js) and [fixture tests](../frontend/src/lib/transactionScenario.test.js).
