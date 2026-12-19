<picture>
  <source media="(max-width: 720px)" srcset="assets/guide/hero-mobile.svg">
  <img src="assets/guide/hero.svg" alt="Covex. The script is the rule. A studio for Kaspa covenants." width="1200">
</picture>

**[Open Build](https://covex.studio/sandbox)** · [Explore events](https://covex.studio/explore) · [Studio](https://covex.studio/studio) · [Wallet](https://wallet.covex.studio) · **[Save recovery files](https://github.com/CovexStudio/covex-recovery)**

# Covex

Design a Kaspa spending rule, test it with temporary keys and build a page where people can use it. A covenant can restrict who spends a coin, when it can move and what the next transaction must create. Kaspa enforces the script. The page helps people understand and use it.

[![A family vault in Visual mode with two alternative spending paths and the selected rule’s script bytes](assets/guide/visual.jpg)](https://covex.studio/studio?pick=1)

*Try the family vault above. Two people can approve together. A separate path requires a delay and a recovery signature. The original approval path stays open after that delay.*

| I want to… | Start here |
| --- | --- |
| Make a rule without code | [Guided and Visual modes](docs/logic-studio.md) |
| Write a script or inspect bytes | [SilverScript editor](https://covex.studio/sandbox) · [Advanced mode](docs/logic-studio.md#inspect-raw-bytes) |
| Learn from a community project | [Inspect and remix an event](docs/event-inspection.md) · [Embed its public summary](docs/event-embed.md) |
| Review a proposed spend | [Check a spending path](docs/logic-studio.md#funding-and-spending-with-public-keys) · [My activity](https://covex.studio/activity) |
| Prepare for an outage | [Save the right recovery files](https://github.com/CovexStudio/covex-recovery#which-file-do-you-have) |

## Try it without moving funds

1. Open [Build](https://covex.studio/sandbox) and choose a rule or enter SilverScript. Choose **Project → Visual builder** to start with [spending conditions](docs/logic-studio.md).
2. Compile the draft. Inspect its arguments, entry points and diagnostics. Try one valid case and one that should fail. Stop before funding.
3. Open an event in [Explore](https://covex.studio/explore). Use **Details** to compare the published source, script hash and root outputs. [Studio](https://covex.studio/studio) is where a creator works on the interface for a funded or claimed covenant.

Open [Studio](docs/studio-projects.md) to edit a rule and inspect the bytes it generates. [Design an event state](docs/studio-projects.md#design-for-a-state) and [compare signer combinations](docs/studio-projects.md#compare-scenarios) without connecting a wallet. The guide includes a portable family vault example and offline file validation commands.

**The public application uses Kaspa mainnet.** Drafting a rule moves no KAS. Funding locks real coins and incurs a network fee. Save the recovery kit and verify the [offline files](https://github.com/CovexStudio/covex-recovery#save-and-verify) first. Some branches require another signer or evidence you cannot recreate later. [Paid placement](https://covex.studio/pricing) raises an event in Explore for a fixed validity period. When it lapses, the spending conditions stay the same.

<p align="center">
  <a href="assets/guide/build.jpg"><img src="assets/guide/build.jpg" width="28%" alt="Build editor with the SilverScript compiler and Source tab selected"></a>
  <a href="assets/guide/studio.jpg"><img src="assets/guide/studio.jpg" width="28%" alt="The editable family vault and project actions on a phone"></a>
  <a href="assets/guide/cosign.jpg"><img src="assets/guide/cosign.jpg" width="37%" alt="Isolated co-sign review showing fee and net wallet change"></a>
</p>

*Build, Studio and a co-signing review on mobile. The review uses isolated test inputs. Select a screen to enlarge it.*

### From a blank editor to a first rule

Open [Build](https://covex.studio/build) and choose **Fixed owner**. Covex inserts a short SilverScript contract. Inspect the generated condition and enter the intended public key below the editor. **Compile** requests bytecode. Changing the key invalidates the previous result. Test an authorized and an unauthorized spend before considering funding.

- **Add a rule** searches conditions and opcode names. If a rule requires a hash, enter the commitment. Keep its preimage private.
- **Source**, **Opcodes** and **Argent** have separate working buffers. Keep an independent copy before reloading. The browser only tries to restore the SilverScript draft in the same tab.
- [Visual builder](https://covex.studio/design) provides another way to create a project. Opening the builder does not translate an arbitrary text draft into visual blocks.

[Run the Build browser checks](docs/HANDBOOK.md#browser-checks) · [Inspect a published event and make an independent copy](docs/event-inspection.md)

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
| Compile and inspect a rule | [Editor](frontend/src/pages/Sandbox.jsx) · [Compiler adapter](backend/src/compiler.rs) · [Opcode reference](https://covex.studio/opcodes) |
| Build and publish an event | [Studio workspace](frontend/src/pages/studio-ide/) · [Creator SDK](frontend/public/site-sdk/v1.js) · [Publishing client](frontend/src/lib/platform/api.js) |
| Check a proposed spend | [Transaction lifecycle](docs/transaction-lifecycle.md) · [Wallet approval and recovery](docs/wallet-signing.md) |
| Verify the implementation | [Conformance tests](conformance/README.md) · [Automated checks](docs/testing.md) · [Read capacity](docs/capacity.md) · [Compiler limits](docs/compiler-capacity.md) · [Documentation index](docs/index.md) |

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

- [Covex](https://github.com/CovexStudio/Covex) contains the website, API, shared wallet code and offline tool builder.
- [Covex Wallet](https://github.com/CovexStudio/Covex-Wallet) contains the hosted wallet and extension sources. The wallet reviews requests and keeps signing keys on the user's device.
- [Covex Recovery](https://github.com/CovexStudio/covex-recovery) distributes the built files for supported recovery paths. Keep your own kit separately.

[Contribution guide](CONTRIBUTING.md) · [Documentation and artwork](docs/guide-artwork.md) · [MIT license](LICENSE)
