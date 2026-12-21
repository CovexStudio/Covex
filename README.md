<picture>
  <source media="(max-width: 720px)" srcset="assets/guide/hero-mobile.svg">
  <img src="assets/guide/hero.svg" alt="Covex. The script is the rule. A studio for Kaspa covenants." width="1200">
</picture>

**[Open Build](https://covex.studio/build)**&emsp;[Explore events](https://covex.studio/)&emsp;[Studio](https://covex.studio/studio)&emsp;[Wallet](https://wallet.covex.studio)&emsp;**[Save recovery files](https://github.com/CovexStudio/covex-recovery)**&emsp;[Report a security concern](SECURITY.md)

# Covex

Write a spending rule in Build. Test a valid spend and a failure before committing funds. After the node accepts the funding transaction, Studio opens the workspace for that output. Design the interface, preview it and review the public files before publishing.

[![Build with SilverScript, a compiler and the searchable opcode panel](assets/guide/build-source.png)](https://covex.studio/build)

*Add a signature requirement to a relative time lock in the opcode panel. Compare the [SilverScript preview](docs/source-projects.md#configure-an-instruction) with the original before inserting it.*

## Already have a funded output?

[Build → Spend](https://covex.studio/build?mode=spend) can inspect a P2SH output without an event or a Studio project. Inspect public PSKT and PSKB files locally or supply a public reference and the matching redeem script. Check the recipients, amounts, fees and required signatures in [the spend guide](docs/spend.md). Bring a [portable public record](docs/external-projects.md) or an exact [Co-sign file](docs/cosign.md).

[![Spend with a synthetic public script output and a signature argument](assets/guide/spend.png)](https://covex.studio/build?mode=spend)

*The address and amounts in this rehearsal are synthetic. Do not send funds to them.*

## Try it without moving funds

1. Open [Build](https://covex.studio/build). Paste a draft, or use **Import** for a [source file or portable project](docs/source-projects.md). Select SilverScript, Argent or Raw script. Save independent copies with **Export**.
2. **Compile** and compare the output with the source and public arguments. Check instruction order in **Logic**. In **Simulate**, vary a witness or condition and check the verdict. Stop before **Review & Fund**.
3. For editable spending paths, open [Logic Studio](docs/logic-studio.md). Use the [transaction lab](docs/scenario-transactions.md) to follow an output into another simulated spend. An accepted fixture only describes that particular test.
4. Open an event in [Explore](https://covex.studio/explore). [Inspect its available sources](docs/event-inspection.md), compare the script and funding output and check the [public summary](docs/event-embed.md).

[![Explore with a ranked row of public listings and their actions](assets/guide/explore.jpg)](https://covex.studio/explore)

[Homepage and live DAG](assets/guide/home.jpg)&emsp;[Oracle tools in the opcode panel](assets/guide/oracle.png)

## From funding to publication

**The public application uses Kaspa mainnet.** Funding locks real coins and incurs a network fee. Save the [offline files](https://github.com/CovexStudio/covex-recovery#save-and-verify) and check which signatures, secrets and external evidence a spend will require. A recovery kit cannot create missing rights.

```mermaid
sequenceDiagram
    actor Creator
    participant Build
    participant Wallet
    participant Node
    participant Studio
    Creator->>Build: Import, compile and simulate
    Build->>Wallet: Request approval for reviewed outputs
    Wallet-->>Creator: Show inputs, fee and change
    Creator->>Wallet: Approve transaction
    Wallet->>Node: Submit funded transaction
    Node-->>Build: Acceptance and transaction ID
    Build->>Studio: Open workspace for the accepted output
    Creator->>Studio: Design and preview
    Studio->>Node: Check funding evidence via the API
    Studio->>Wallet: Request separate publication signature
```

If submission is uncertain, check the transaction before trying again. An accepted output can be pending confirmation. A workspace can preserve your edits while its identity is being verified. Publishing and spending have separate checks.

Studio appears for the connected account when a compiled project or suitable workspace is available. Unfunded projects return to Build. A funded external project needs its own ownership check for editing.

[![Studio library with one synthetic funded project](assets/guide/studio-library.png)](https://covex.studio/studio)

*The generated mark identifies this synthetic project. A saved design can show a sandboxed static preview.*

[![Studio canvas with a treasury page, layers, ruler and page properties](assets/guide/funded-studio.png)](https://covex.studio/studio)

*Isolated Studio session with a simulated treasury. The canvas edits the page. A different spending rule requires a separate covenant.*

| Task | Guide |
| --- | --- |
| Review editable spending conditions | [Path editor](docs/path-editor.md)&emsp;[Logic and spending](docs/logic-studio.md#funding-and-spending-with-public-keys) |
| Check a sample project | [Test fixtures](docs/studio-examples/README.md)&emsp;[Browser checks](docs/HANDBOOK.md#browser-checks) |
| Work on a funded interface | [Projects](docs/studio-projects.md)&emsp;[Design](docs/design-editor.md)&emsp;[Paid placement](https://covex.studio/pricing) |
| Inspect a proposed spend | [My activity](https://covex.studio/activity)&emsp;[Co-sign format](docs/partial-recovery.md) |
| Prepare for an outage | [Offline project and Co-sign tools](https://github.com/CovexStudio/covex-recovery/blob/main/docs/offline-kit.md) |

## Release notes, December 20, 2026

**Explore** returns to the homepage. Scroll to the listings or [open events directly](https://covex.studio/explore). Filter by title, description, creator or identifier. Select the bookmark on an event to save it in this browser.

**Build** keeps the site navigation until you expand the editor. Escape restores the workspace. Use **File** to rename a draft, open another source, download a file or try a verified example separately. Choose **Opcodes → Add Oracle** to configure a signed outcome. Review the exact message, provider keys and threshold. **Preview** shows the generated code. **Insert into terminal** makes one undoable edit. A legacy DSL declaration alone adds no signature checks. Funding stays blocked for DSL previews.

**Studio** groups projects by account and network. In Design, select a layer and choose **Zoom to selection**. Hold Space and drag to pan. Plus and minus zoom. Shift 2 frames a selection and Shift 1 fits the board when the canvas has focus. Unlocked text supports **Fit height to text**. A project can be archived locally without taking its event offline. Set layer visibility for compact or wide screens and check both in Preview.

**Spend** preserves explicit positions for mixed ordinary and contract inputs, ordered outputs and a public payload. [Check supported layouts](docs/spend.md) before exchanging signatures. You can change the wrapper of a supported single PSKT v2 record. Signing converted transactions remains unavailable because the SDK can drop required fields.

**Recovery** has a [dated local signer and a separate offline ZIP](https://github.com/CovexStudio/covex-recovery). Save both signer files for supported kit signing. The ZIP checks Logic and Co-sign records without using a private key.

The count covers distinct public projects, including matches beyond the visible page. Search and saved views keep the same order. Active placement comes first by tier, followed within each tier by verified locked value and then project creation time. Equal results keep their original order. Paid placement benefits run for a fixed validity period. When they lapse, the covenant and its funds are unchanged.

The server checks a creator’s signature against the project target, owner and exact record digest on publication. It rechecks the record binding when reading cached verification results. Keep your own signed record, source and file hashes to check a hosted revision independently. The operator still controls the server and the code it delivers.

The [read lab](docs/capacity-read-lab.md) recorded 720,000 validated HTTP reads in 30 minutes on a prior candidate with 10,000 open sockets and 2,000 active readers. This measures a synthetic read workload. See the [write and restart experiment](docs/capacity-writes.md) for a separate workload.

## What the node checks

<picture>
  <source media="(max-width: 720px)" srcset="assets/guide/flow-mobile.svg">
  <img src="assets/guide/flow.svg" alt="Write the rule, compile to a redeem script, fund the output, then provide the witness for a node to check." width="1200">
</picture>

A script-hash output commits to the redeem script. Its locking bytes are `aa 20 <32-byte BLAKE2b digest> 87`. A spend supplies the required arguments and signatures, then pushes the redeem script. The node checks the commitment and executes the script in the context of that transaction.

A successful compilation alone cannot establish that a wallet can satisfy every branch or that a relay will accept the transaction. The [Kaspa capability matrix](docs/kaspa-capability-matrix.md) separates opcode recognition, activation, policy and application support. The [covenant guide](docs/covenant-support.md) covers timelocks, signature types, bindings and external evidence.

## How the pieces fit

| Task | Where to look |
| --- | --- |
| Compile and inspect a rule | [Editor](frontend/src/pages/Sandbox.jsx)&emsp;[Compiler adapter](backend/src/compiler.rs)&emsp;[Opcode reference](https://covex.studio/opcodes) |
| Build and publish an event | [Studio workspace](frontend/src/pages/studio-ide/)&emsp;[Creator SDK](frontend/public/site-sdk/v1.js)&emsp;[Publishing client](frontend/src/lib/platform/api.js) |
| Check a proposed spend | [Transaction lifecycle](docs/transaction-lifecycle.md)&emsp;[Wallet approval and recovery](docs/wallet-signing.md) |
| Verify the implementation | [Conformance tests](conformance/README.md)&emsp;[Automated checks](docs/testing.md)&emsp;[Read capacity](docs/capacity.md)&emsp;[Compiler limits](docs/compiler-capacity.md)&emsp;[Documentation index](docs/index.md) |

Publishing a page uses a message signature over a challenge. Funding and spending use transaction approvals. Before approving, compare the wallet's network, inputs, destination locks, change and fee with the action you intended.

## Read the chain from a Studio page

Load the [site SDK](frontend/public/site-sdk/v1.js) in a creator page hosted by Studio. This example asks the surrounding Covex page for its latest DAA score. It works without connecting a wallet. In a simulated preview the score can come from the simulation.

```html
<output id="score" aria-live="polite">Reading Kaspa…</output>
<script src="/site-sdk/v1.js"></script>
<script>
  const score = document.getElementById('score')
  Covex.chain.tip()
    .then(({ daa }) => {
      if (!/^[1-9][0-9]*$/.test(daa)) throw new Error('Missing DAA score')
      score.textContent = 'DAA score ' + daa
    })
    .catch(() => { score.textContent = 'Chain data unavailable' })
</script>
```

For an external integration, start with the [public API schema](https://covex.studio/api/openapi.json) and the [offline responses](docs/developers/sandbox.json). The [integration guide](docs/index.md#read-only-checks) explains how to inspect the site and wallet versions.

## Run the site locally

Use Git, Node.js 22 and npm. Fetching the source and dependencies requires a network connection. Run these commands in a new directory.

```sh
git clone https://github.com/CovexStudio/Covex.git
cd Covex/frontend
npm ci
npm test -- --maxWorkers=4 src/lib/verifyPlanSignatures.test.js
npm run build
npm run dev -- --host 127.0.0.1
```

Open the local address printed by Vite. The production build writes `frontend/dist/`. Development mode forwards most `/api` calls to a separate backend on port 3006. Some features also use public services. A local page can still request real wallet actions. Use the [isolated tests](docs/testing.md) for transaction work.

See the [local setup notes and glossary](docs/index.md) for the Rust API, PostgreSQL, compiler dependencies and troubleshooting.

## Three repositories

[Covex](https://github.com/CovexStudio/Covex) contains the website, API, shared wallet code and offline tool builder.

[Covex Wallet](https://github.com/CovexStudio/Covex-Wallet) contains the hosted wallet and extension sources. The wallet reviews requests and keeps signing keys on the user's device.

[Covex Recovery](https://github.com/CovexStudio/covex-recovery) distributes the built files for supported recovery paths. Keep your own kit separately.

[Contribution guide](CONTRIBUTING.md)&emsp;[Documentation and artwork](docs/guide-artwork.md)&emsp;[MIT license](LICENSE)
