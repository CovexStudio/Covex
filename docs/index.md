# Covex developer guide

## Follow an event from its rules to its interface

[Import source files](source-projects.md)&emsp;[Studio projects and application files](studio-projects.md)&emsp;[Example application](examples/family-vault.application.json)

1. Start in [Build](https://covex.studio/build). Import or write a covenant, compile it and simulate both allowed and rejected spends.
2. For a supported project, review the script, wallet totals and recovery requirements before funding. Node acceptance opens Studio for the identified output.
3. [Design and preview the page](design-editor.md). Check the publication contents before approving publication.
4. [Inspect a published event](event-inspection.md). Check the signed record and download the interface files. You can [remix a supported event](event-inspection.md#remix-a-project) or [embed a read-only event card](event-embed.md).

For a no-funds exercise, [create two spending paths](logic-studio.md) and test what happens when a signature is missing.

[Wallet review recovery](wallet-resume.md)&emsp;[Pending outputs](pending-outputs.md)&emsp;[Project funding and spending](logic-studio.md#funding-and-spending-with-public-keys)

[Nine exercises without funds](studio-examples/README.md)&emsp;[Edit path source](path-editor.md)&emsp;[Design several states](design-editor.md)&emsp;[Test a transaction](scenario-transactions.md)&emsp;[Co-sign offline](partial-recovery.md)

[Start with the product](../README.md)&emsp;[Logic Studio](logic-studio.md)&emsp;[Kaspa capability matrix](kaspa-capability-matrix.md)&emsp;[Capacity measurements](capacity.md)

<picture>
  <source media="(max-width: 720px)" srcset="../assets/guide/ecosystem-mobile.svg">
  <img src="../assets/guide/ecosystem.svg" alt="Covex publishes the interface. Covex Wallet signs after approval. Kaspa verifies the spend. Offline recovery provides a separate path for supported contracts." width="1200">
</picture>

## Follow a contract

| Question | Starting point |
| --- | --- |
| What does the editor generate? | [Authoring modes](logic-studio.md), [Sandbox](../frontend/src/pages/Sandbox.jsx) and [diagnostic formatting](../frontend/src/lib/compileErrors.js) |
| What can a node execute? | [Opcode reference](kaspa-capability-matrix.md), [contract support](covenant-support.md) and [reference samples](../backend/toccata-engine/samples/) |
| What is included in a published event? | [Publishing API](../frontend/src/lib/platform/api.js) and [event details](../frontend/src/components/details/EventDetails.jsx) |
| How can a creator page read the chain? | [Site SDK](../frontend/public/site-sdk/v1.js), [bridge methods](../frontend/src/lib/platform/bridge.js) and [Studio SDK catalog](../frontend/src/pages/studio-ide/ideSdk.js) |
| How do I verify a spend? | [Approval flow](wallet-signing.md), [transaction lifecycle](transaction-lifecycle.md) and [broadcast checks](../backend/src/broadcast.rs) |
| What can be recovered independently? | [Recovery tool](https://github.com/CovexStudio/covex-recovery) and [claimability matrix](../frontend/src/lib/redeemer/covenantRedeemer.js) |

The creator's interface, an external observation and a covenant are separate trust decisions. For a price event, read which oracle identity and outcome the script accepts. If the required evidence is unavailable, inspect the published fallback or refund branch. A displayed price cannot replace a required signature.

## Read-only checks

Use a terminal with network access. These requests read public data without a wallet, account token or signing action.

```sh
curl -fsS --max-time 10 https://covex.studio/build-info.json
curl -fsS --max-time 10 https://wallet.covex.studio/build-info.json
curl -fsS --max-time 10 https://covex.studio/api/health
curl -fsS --max-time 10 https://covex.studio/api/status
```

Compare each build's `commit` with its own repository revision. The two repositories have different histories. Compare `protocol_version` across the applications. Inspect network and readiness in health, then check whether `node_sync.mainnet.tip_daa` advances over time. One successful HTTP response alone cannot establish synchronization or prove a spend will be accepted.

For offline API development, read the [sandbox fixture](developers/sandbox.json) directly. These examples are static and deliberately refuse broadcast. To inspect the current public schema, use [OpenAPI](https://covex.studio/api/openapi.json).

## Run locally

Begin with [the frontend setup](../README.md#run-the-site-locally). The SDK example in the README runs inside the Studio host, where the parent handles `chain.tip`. A standalone HTML tab has no such bridge. For simulation, set the DAA score in Studio preview. Restore live mode before interpreting chain data.

The [Rust API](../backend/README.md) needs PostgreSQL, the appropriate SilverScript compiler and a compatible indexed Kaspa node for live chain access. A local backend is mainnet-facing. Use isolated fixtures for tests and a disposable database. Read the [configuration template](../.env.example) for names. Never add keys or private configuration to a pull request.

From the repository root, with the pinned compiler, fixtures and test database prepared as in [Testing](testing.md), run

```sh
cd backend
cargo build --locked
cargo test --locked --release -- --test-threads=1
```

The [conformance guide](../conformance/README.md) documents compiler verification. For wallet changes, run the [sibling checkout parity check](../frontend/scripts/check-wallet-parity.mjs) before the [browser tests](testing.md). The [read capacity](capacity.md) and [compiler capacity](compiler-capacity.md) reports identify what the controlled tests measured.

## Troubleshooting

| Symptom | Next check |
| --- | --- |
| The UI loads but the chain is unavailable | Check that the local API is running and its status reports a healthy connection. Do not treat cached values as current. |
| A source file compiles differently | Compare the compiler digest, language, constructor arguments and exact source bytes. |
| A wallet request expired | Reconnect the reviewed account and inspect the network. Start a fresh review only if no submitted transaction is pending. |
| A submission has no reply | Keep the local transaction ID and check history and chain status. An index may lag. Avoid another send until reconciled. |

## Glossary

**Covenant** means a spending rule that can constrain the transaction using an output.

**UTXO** means an unspent output, identified by transaction ID and output index.

**P2SH** means a pay-to-script-hash lock. A spend reveals the matching script and supplies its required arguments.

**DAA score** measures progress used by Kaspa's difficulty adjustment algorithm. It is not a wall-clock timestamp.

**Sompi** is the smallest KAS unit. There are 100,000,000 sompi per KAS.

**Witness** means the data supplied to satisfy an input's spending conditions.

[Contributing](../CONTRIBUTING.md)&emsp;[Authoring the documentation and visuals](guide-artwork.md)&emsp;[Design system](design-system.md)
