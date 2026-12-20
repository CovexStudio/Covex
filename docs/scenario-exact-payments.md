# Exact payments with an independent withdrawal

An exact single-output payment fixes how much reaches the recipient. Every additional sompi in that input becomes a fee. Studio calculates the proposed deposit from the actual script and witness layout. It refuses to round the deposit or silently redirect the excess.

## Rehearse a payment

Start a **Family vault** project in Logic Studio. Leave the participant keys blank for this exercise. In the typed Code editor, apply the following `paths.json` to a fresh sample.

```json
[
  {
    "label": "Pay Bob",
    "rules": [
      {"type":"pay","who":"b"},
      {"type":"amount","value":"99000000"},
      {"type":"feeCap","value":"1000000"},
      {"type":"quorum","who":["a","b","c"],"required":2}
    ]
  },
  {
    "label": "Recover",
    "rules": [
      {"type":"time","value":"700000000"},
      {"type":"approve","who":"d"}
    ]
  }
]
```

1. Open **Test version 1 withdrawals** in project review and select **Use exact deposit**.
2. Select **Test all exits**. The simulation tests each spend and the corresponding transaction with a required signature removed. It uses temporary signing participants and invented previous outputs. No wallet access, live transactions or funds are required.
3. Increase the amount by one sompi. The result clears and Studio blocks the mismatched quote. Restore the calculated deposit to repeat the checks.
4. Try replacing Dana with Alice on the alternative path. Studio can still compile the rules, but funding stops because the exact payment may already rely on Alice. Likewise, adding an amount cap to the alternate path removes its flexibility.

For these exact rules, the isolated fee model gave the following amounts. Recalculate after any change.

| Alternative | Input in sompi | Output in sompi | Modeled fee in sompi |
| --- | ---: | ---: | ---: |
| Two participants approve payment to Bob | 99,574,000 | 99,000,000 | 574,000 |
| Dana withdraws to a chosen recipient | 99,574,000 | 99,007,000 | 567,000 |

Only one alternative can spend the coin. The payment rule applies to the first path. The second permits a different destination under its own conditions. The score is a sample absolute threshold. It may already have passed on a live network. Native script checks do not prove the transaction is mature or acceptable to a node.

## What Studio checks

- A fixed amount requires a fixed participant destination on that path. The project needs a separate signed path able to choose its output amount and address, without a fee cap, renewal or external lock. It must be possible to satisfy every signature group on that path while excluding every signer listed on any exact path. The native rehearsal omits those keys when testing that alternative.
- Studio uses the largest of the fixed amounts plus their respective witness-based fee targets. It checks every withdrawal at that one proposed deposit. It stops on incompatible outputs, fee limits, missing signers, excess signature checks, unsupported witnesses, insufficient value or mass limits. It does not search for alternative funding amounts after a failed quote.
- The existing single-input withdrawal planner permits at most 1,000 sompi above its target fee, subject to the tighter script cap, 0.05 KAS ceiling and 10% limit. The creation fee is separate. Multiple ordinary wallet coins can fund the one unbound P2SH output. The planner returns eligible change to the funding key.
- Agreements bind the public project and exact deposit. A proposal with a mismatched deposit is refused. When participant keys are present, **Fund or spend this project** offers the same rehearsal without using the wallet. The preview always reruns the tests before looking for wallet coins. The user must verify the public project, acknowledge fees and alternate withdrawals, review the final transaction, authorize the wallet and explicitly choose to submit.
- Fee estimates can change. If the modeled fee rises above the amount available to the exact branch, that branch can become unusable. The alternate path still depends on its own keys and conditions. Preserve the public project, the verified recovery tool and independent records of the actual funding coin. The offline tool constructs a transaction from supplied records. It does not prove that the coin is still available.
- Single-path fixed payments remain ineligible for assisted funding. Raw programs, preimage-dependent projects, analysis copies and external successor locks keep their previous restrictions. This workflow does not combine several contract inputs, add fee inputs to a withdrawal, create covenant bindings or enable unsigned spending. See [linked successor simulation](scenario-successors.md) for a separate v0 test.

## Regression checks

Use Node 22 with the locked frontend dependencies. The v1 checks require a trusted local `toccata-replay2` executable supplied separately and configured via `COVEX_TOCCATA_REPLAY2`. The repository’s v0 `toccata-exec` build does not provide that mode. With an authorized binary configured, run from the repository root.

```sh
test -n "$COVEX_TOCCATA_REPLAY2" && test -x "$COVEX_TOCCATA_REPLAY2" && cd frontend && \
  npx --no-install vitest run --maxWorkers=1 src/lib/logicExactFunding.test.js \
    src/lib/logicSpend.test.js src/lib/projectAgreement.test.js
```

Verify that no native checks were skipped. These fixtures execute both fee-paying inputs, reconstruct the new outpoint from the transaction ID, import the original public project, and exercise each spend against the local v1 reference VM. A second fixture checks two fixed recipient alternatives and a recovery threshold met without the fixed-path signer. Malformed proposals, incorrect amounts and insufficient approvals are separate negative cases.
