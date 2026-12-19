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
- Initial outpoints use the all-zero ID with the input index. The child uses the computed parent ID. The native engine replays a populated version-zero transaction at each active input index. A missing or timed-out engine gives no script verdict. Invalid parameters are refused. An execution rejection reports an input verdict and makes the aggregate fail. All engine calls share an eight-second execution bound per request.
- `reference_id` identifies a synthetic transaction. `trace` is SHA-256 over `replay_blob` at index zero including all inputs, outputs and witnesses. The browser independently reconstructs these bytes. A match associates a response with its request. It cannot authenticate the service or prove consensus acceptance.
- `fee_sompi` equals total inputs minus total outputs. Compute, storage, normalized transient mass, estimated bytes and the fee floor use the backend model with the supplied signature-operation declarations and assembled witnesses. The floor uses the larger of compute and normalized transient mass. A script pass says nothing about network maturity, actual UTXOs, relay, policy, sufficient fees, binding validation, mempool state or confirmation. A successful current spend can still create an unspendable output. Test the successor separately.

## Regression commands

Set `COVEX_TOCCATA_EXEC` to the absolute path of the pinned local `toccata-exec` before running. Tests requiring the native executable must run with it configured. Use the repository root and Node 22.

```bash
(cd backend && cargo test --locked --bin covex-backend scenario:: -- --test-threads=1)
(cd frontend && npm test -- --no-cache src/lib/transactionScenario.test.js src/lib/logicChecks.test.js src/lib/scenarioLab.test.js src/lib/scenarioBench.test.js src/lib/logicProject.test.js --maxWorkers=2)
```

See [request handling](../backend/src/scenario/multi.rs), [native fixtures](../backend/src/scenario/multi/tests.rs), [browser construction and replay checks](../frontend/src/lib/transactionScenario.js) and [fixture tests](../frontend/src/lib/transactionScenario.test.js).
