<picture>
  <source media="(max-width: 720px)" srcset="assets/guide/hero-mobile.svg">
  <img src="assets/guide/hero.svg" alt="Covex. The script is the rule. A studio for Kaspa covenants." width="1200">
</picture>

# Covex Studio

**Design a page, write its spending rules and test what happens when someone tries to spend.** Covex brings a visual editor, a Kaspa script workbench and an event explorer together. Start with a local project, inspect an existing output or follow a transaction all the way to its recovery files.

[Open Studio](https://covex.studio/studio) · [Build a rule](https://covex.studio/build) · [Explore events](https://covex.studio/explore) · [Review a spend](https://covex.studio/build?mode=spend) · [Save recovery files](https://github.com/CovexStudio/covex-recovery#save-and-verify)

## Try the editor with Nightwalk

[![Nightwalk in Studio. A moonlit alpine landscape, eleven editable layers, a text headline and canvas controls.](assets/guide/nightwalk.png)](docs/showcase/README.md)

[**Download the project**](docs/showcase/nightwalk.studio.json?raw=true) · [Import in Studio](https://covex.studio/studio?import=1) · [Follow the walkthrough](docs/showcase/README.md) · [View the full canvas](assets/guide/nightwalk.png)

In **Studio → Import project**, choose the file and select **Import copy**. Change the **Title** layer, open **Preview**, then **Export** your version. The design stays in this browser profile. You can do this without a wallet, funding or publishing.

## Test a spending rule

A covenant limits how a particular output can be spent. In Build, change one condition and try the same spend twice. Compare the script bytes and the verdict. The [time-locked savings exercise](docs/studio-examples/README.md#first-exercise) shows what changes when the lock time is one unit too early.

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

**Paid placement has a fixed validity period.** When its benefits lapse, the covenant and its funds remain unchanged. Review [pricing](https://covex.studio/pricing) separately from network fees.

## Can the same grant be approved twice?

Try the [community treasury in Studio](https://covex.studio/studio?vprog=treasury). Open **Simulator**, select Mira and Leo and choose **Run request**. Grant 042 reserves 250 of the 1,000 fictional credits. Run the same request again. **Replay blocked** leaves 750 available and 250 reserved.

Compare the [local interpreter](frontend/src/lib/vprogModel.js) with its [test cases](frontend/src/lib/vprogModel.test.js), or try the [shorter roadmap example](https://covex.studio/roadmap#treasury). Both run locally. Neither creates a proof or moves KAS. The [protocol review](docs/protocol-readiness.md) explains what a real settlement would require.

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

Open Studio directly to design locally. Funded workspaces are scoped to an account and network. Editing an external project requires a separate ownership check. For uncertain site submissions, look under [My activity](https://covex.studio/activity). Checking a saved ID sends it to the public indexer. A missing result leaves the payment unresolved.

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
| Prepare for an outage | [Offline project and Co-sign tools for 20261227-r2](https://github.com/CovexStudio/covex-recovery/blob/c07c8905e038e575dabe00680ca666242cb6e269/docs/offline-kit.md) |

## What a result tells you

| Evidence | What it establishes | What to check next |
| --- | --- | --- |
| Local design export | A copy of the page and its project files | Import it separately and compare the preview |
| Compiled script | The bytes produced for a particular source and arguments | Exercise both accepted and rejected paths |
| Simulation | The verdict for one set of inputs | Verify current outputs, fees and required witnesses |
| Node acceptance | A submission result for a matching transaction ID | Check inclusion and the exact output before relying on it |
| Published page | The interface a visitor receives | Inspect the [public files](docs/event-inspection.md) and compare the on-chain rule independently |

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
npm run build:preview
npm run dev -- --host 127.0.0.1
```

Open the local address printed by Vite. The preview in `frontend/dist/` is labeled for local use. A [release build](docs/testing.md) requires clean checkouts and explicit site and wallet revisions. Development mode forwards most `/api` calls to a separate backend on port 3006. Some features also use public services. A local page can still request real wallet actions. Use the [isolated tests](docs/testing.md) for transaction work.

See the [local setup notes and glossary](docs/index.md) for the Rust API, PostgreSQL, compiler dependencies and troubleshooting.

## Three repositories

[Covex](https://github.com/CovexStudio/Covex) contains the website, API, shared wallet code and offline tool builder.

[Covex Wallet](https://github.com/CovexStudio/Covex-Wallet) contains the hosted wallet and extension sources. The wallet reviews requests and keeps signing keys on the user's device.

[Covex Recovery](https://github.com/CovexStudio/covex-recovery) distributes the built files for supported recovery paths. Keep your own kit separately.

[Contribution guide](CONTRIBUTING.md)&emsp;[Documentation and artwork](docs/guide-artwork.md)&emsp;[MIT license](LICENSE)
