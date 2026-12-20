# Test a successor contract

In **Test → Transaction**, replay a synthetic v0 P2SH transaction, then test one spend of a selected output. The second program can differ from the first. Keep both programs. An output lock identifies the script by hash and cannot reconstruct it.

**Exact P2SH match** means the supplied program produces the selected lock. **All inputs accepted in simulation** means the reference engine accepted the scripts in that particular transaction. Neither result establishes funding safety, real input availability, elapsed time, policy acceptance or confirmation.

## Try a time-locked successor

1. Open `/design?start=successor&view=test` or choose **Next contract**, then **Test → Transaction**. Choose **Run transaction**. This parent commits to a Savings lock generated with this session’s temporary participants.
2. Open **Test successor of output 1**. Confirm the lock matches. Review the condition and witness order. **Prepare successor spend** creates an editable follow-up locally.
3. Run the follow-up with lock time `700000000`. The sample meets the time condition. With the default destination, the output remains under the successor lock. Changing the destination tests a different transaction.
4. Lower the lock time to `699999999` and run again. Rejection leaves the parent output intact. **Fees on accepted steps** excludes the rejected step. **Return to parent** restores the original inputs, outputs and result.

Keep the same session for this exercise. Restarting creates new temporary participants. A saved parent with a hash of the old session’s program cannot be matched by substituting the new participants.

## Choose a second output and a release path

Open the **Family vault** sample and **Test → Transaction**. Add a second input. Choose **Adjust last output to leave 0.01 KAS fee** before **Split output** so the additional input does not simply enlarge the proposed fee. Leave the first output under the project lock. Set the second destination to **Custom lock → Build a sample P2SH lock → Typed paths.json**.

```json
[
  {"label":"Joint release","rules":[{"type":"pay","who":"b"},{"type":"quorum","who":["a","b","c"],"required":2}]},
  {"label":"Return","rules":[{"type":"delay","value":"37"},{"type":"approve","who":"c"}]}
]
```

Choose **Check program locally**, then **Use lock for output 2**. Review the resulting destination, input amounts, outputs and fee. Confirm that all custom bytes are public samples and run the parent.

- Open **Test successor of output 2**. Choose **Joint release**, prepare the spend and run it with two sample signers. Try one signer to see rejection.
- Return to the parent and choose the **Return** path. Sequence `37` satisfies the modeled relative delay with the correct sample signer. Sequence `36` fails.
- Output 1 stays under the original lock. The balance summary includes any other outputs with either matching lock. It counts only accepted steps. Replaying a different child from the parent explores another outcome independently.

The vault example lets a signer choose the destination. Selecting a P2SH output in Test does not add a destination constraint to the vault.

## Replay the supplied pair or a raw program

Import [05](studio-examples/05-successor.json) as the project. Run its transaction and open **Test successor of output 1**. Choose **Public Studio project** and select [05b](studio-examples/05b-next-state.json). Confirm the exact match, prepare the follow-up and check the sample consent. The populated input is `99000000` sompi. An output of `98000000` passes, while `97999999` fails. Read [the example notes](studio-examples/README.md) for what the script checks.

For a separate raw exercise, start with the vault and set a custom destination using **Redeem hex or assembly**. Enter `87` (OpEqual), check the program and use its lock. Run the parent, prepare its successor and enter `01 01` under **Sample witness items**. Compare with `01 02`. The first pair passes and the second fails. Anyone can provide two equal items. This exercise must never receive funds.

## Boundaries and verification

- Use only public sample data. Local matching does not run the VM. Running a custom transaction sends the public scripts and populated sample witnesses to the simulation service after confirmation. The follow-up also sends the parent for replay. Custom parent bytes need fresh consent even with a typed child. Never enter private keys, live signatures or secret preimages.
- The file picker accepts the existing public Studio project format under 160 KB for the current network. Fixed participant keys and analysis-only projects are refused. Raw code keeps its exact program semantics, including embedded keys. The tool does not sign raw inputs or derive witness material from a hash.
- The client checks the accepted parent receipt, populated replay digest, synthetic transaction ID, selected output value and exact P2SH lock. The service replays the parent and uses its selected output for one child input. The original invented outpoints, sequence and output order matter.
- Test does not save a new recovery kit. Keep the public successor separately. An arbitrary external successor remains blocked for assisted funding. The exercise makes no RPC call, wallet request or broadcast. It does not simulate v1 bindings, mempool eviction, reorganizations or multiple descendants.
- The focused suite uses the local pinned v0 reference engine (Rusty Kaspa 2.0.1) and compares synthetic parent IDs against kaspa-wasm. The production node and relay policy are separate. Browser fixture results do not measure production fees or mass.

From the repository root with the locked frontend dependencies installed, run the following. The three native checks are skipped when `COVEX_TOCCATA_EXEC` is unset. Verify that none were skipped when recording native results.

```sh
cargo build --locked --manifest-path backend/toccata-engine/Cargo.toml --bin toccata-exec
export COVEX_TOCCATA_EXEC="$PWD/backend/toccata-engine/target/debug/toccata-exec"
test -x "$COVEX_TOCCATA_EXEC" && cd frontend && \
  npx --no-install vitest run --maxWorkers=1 src/lib/successorScenario.test.js \
    src/lib/transactionScenario.test.js src/lib/scenarioEvidence.test.js
```
