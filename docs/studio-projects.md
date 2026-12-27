# Covex Studio projects

Select **Start blank** or **Import project** to design before funding. Use the [Nightwalk sample](showcase/README.md) to try the canvas, static preview and export. These local designs are visible across accounts in the same browser profile. Export a copy before clearing site data or changing devices.

The funded workspace library follows the connected account and network. A compiled project can return to Build for funding. An accepted matching output can open the editor. Use **Add covenant** for an external claim. [Inspecting an output](spend.md) grants no publication permission. In Data, `chain.output` exposes the unique observed output when available and `chain.activity` supplies activity. Neither feed authorizes a spend.

[Open Build](https://covex.studio/build)&emsp;[Family vault example](examples/family-vault.application.json)&emsp;[Rule reference](logic-studio.md)&emsp;[Kaspa capability matrix](kaspa-capability-matrix.md)

Develop the covenant in Build. Compile it, test successful and rejected spends, then review funding. Once the configured node accepts the funding transaction and its output is identified, Covex opens Studio automatically. Design the interface there, preview it and publish separately when the checks pass.

**Archive in this browser** moves a project after active projects for this account and network. **Restore project** reverses the preference. Neither action changes a published event or moves funds. A geometric cover identifies a project when no preview is available. The amount marked **At funding** is historical.

Select an unlocked page layer in Design. Under **Show on**, choose all screens, widths up to 600 px, or widths above 600 px. Design keeps both sets editable. Use Preview to check what visitors will see. Layer visibility has no effect on a spending condition.


## Find a layer without moving it

In **Design**, open **Layers** and search by name, component type, text or file name. The canvas keeps its full composition. From a layer name, press Ctrl or Cmd with F to focus search. Press Enter to select a result. Use Up, Down, Home and End to navigate the stack. Hold Shift to extend the selection. Clear the search before dragging to reorder.

Press F2 on a layer name or use its rename control on a phone. Enter saves the name and Escape cancels. Keyboard navigation in the layer list leaves positions unchanged. Focus the canvas to nudge artwork with an arrow key. Check new items for overlap when a board is crowded.

## Position layers on the canvas

Focus the board. Hold Space and drag to pan temporarily. Use plus and minus to zoom about the center. Shift 2 frames selected layers and Shift 1 fits the board. Browser zoom shortcuts are unchanged.

Select at least two unlocked layers or complete groups. In Design under **Align**, set a pixel gap, choose **Across** or **Down** and select **Apply spacing**. Groups move as units. If the selection would cross the edge, Studio shifts it to fit. Locked, hidden, rotated or partially selected groups require manual placement. Undo reverses the arrangement in one step.

## Work on one project

| Starting material | Where to work |
| --- | --- |
| SilverScript, Argent, assembly, redeem bytes or a source JSON file | [Build](https://covex.studio/build) → **Import**. See the [source format](source-projects.md). |
| Public spending rules or a v1 application | [Logic Studio](https://covex.studio/design?view=code), the rule editor at the historical `/design` address. Use **Code**, **Logic** and **Test**. |
| A funded covenant | [Studio](https://covex.studio/studio). Select the saved workspace to edit its page and cover. Use **Preview** to check device sizes and states. |
| A published event | [Review the public files](event-inspection.md) before creating an independent remix in Build. |

For a no-funds exercise, open [Family vault](https://covex.studio/design?start=vault&view=logic). Leave every participant key blank. **Approve** requires two of three participants. **Recover** needs Dana’s signature and a transaction lock time of at least the configured score. Open **Test** and compare one signer with two. Check the returned script verdict in each case.

## Read and change a rule

Open **Code** in the [rule editor](https://covex.studio/design?start=vault&view=code). A new source file in Build has its own language editor.

The `paths.json` tab edits the public `paths` array inside the project. It uses the same rule definitions as Logic. Each object in the outer array is an alternative. Every rule inside one path must hold. The letters below the editor identify participant slots. The example uses temporary keys.

Try changing the family vault’s `"required":2` to `"required":3`. **Apply rules** compiles the change, records it in the tab and refreshes the review. Put the cursor in the edited condition and choose **View in Logic**. Compare two signers with all three in **Test**. Use **Undo** to restore the previous threshold.

The editor [keeps eligible public rules for review](path-editor.md) in this tab. Choose **Pause edits** to inspect the applied version in another view, then **Resume edits** to continue. Incomplete text stays in memory. While editing, review, simulation and financial actions are unavailable. **Export paths** downloads only the edited rules. Amounts in sompi and delay values are decimal strings. The threshold is an integer. A standalone array is only one part of a project. Export the application for portability.

Open **Logic**. Select **Multiple signatures** to see the actual range of bytes emitted for the threshold condition. Select **Edit condition** to change the quorum. On a phone, choose a path before tapping a condition. Choose **Rules** to add a constraint. A [blank project](https://covex.studio/design?start=custom&view=logic) starts with one empty path.

Open **Code → Raw script** to try separate raw bytes or assembly. Find and Replace matches literal text, including comments. Click a compiler location when available to jump to the token. Type an instruction prefix or press **Ctrl+Space**. Inline suggestions leave out pushes that require an explicit payload. Use the instruction library for those. For SilverScript or Argent, choose the [source terminal](https://covex.studio/build). Compilation and execution have separate checks.

## Design for a state

Open a funded workspace and select **Preview → Screen**. Choose **Edit screen** to customize a heading, message and accent. Test the result at different widths. The screen is a design preview. It cannot change event status or authorize a transaction. See [Editing a Studio page](design-editor.md) for the canvas, custom code, state bindings, save options and publication checks.

## Compare scenarios

Choose **Add signer sets** to compare sufficient and insufficient groups. **Expected** is the prediction. **Observed** changes only when the engine returns a result. Rerun a single edited case or run the set. The example uses a synthetic input. Its output, fee difference and remaining locked amount describe that scenario alone. A rejected spend leaves the input in place. The test does not fetch oracle responses or model later transactions.

## Move a project

In the rule editor, use **Project → Export application** to download a public JSON file. **Project → Open application** checks a complete v1 file and asks before replacing your current project. **Import** and **Export** in the file toolbar handle rules-only project files. Open **File** first on smaller screens.

**Save draft** keeps the project in this tab. The Studio picker lists saved local projects under **Continue in Build**. Export before closing the tab. A local URL alone cannot transfer the file. Existing v1 designs remain in the application export. They do not automatically become the HTML or CSS of a new funded site.

For older file-based Studio drafts, use the original browser and saved link. An unfunded project opens in Build for review. Where available, **Download saved design** exports a ZIP. After supported funding, Studio can inherit a copy while retaining the original draft. If a submission was interrupted, use **Recover funding status** with the original account before considering any new transaction.

For supported rules, check the exported project with the independent [recovery tool](https://github.com/CovexStudio/covex-recovery). Extract the complete `covenant` object from an application or export the rules separately. Test the recovery file before locking funds. A draft can have unbound participants. It cannot identify a funded output. Keep the redeem script, outpoint and any additional conditions separately.

## Create and validate files locally

With Node 22.15 or newer and dependencies installed in `frontend`, run these commands from that folder. The network argument labels the file. The example uses unbound participants. These commands do not call a node.

```sh
node scripts/studio-application.mjs example mainnet > family.json
node scripts/studio-application.mjs verify mainnet family.json
node -e 'const {pages,covenant:{project}}=require("./family.json");console.log(JSON.stringify({pages,project},null,2))' > input.json
node scripts/studio-application.mjs pack mainnet input.json > packed.json
node scripts/studio-application.mjs verify mainnet packed.json
```

The example carries two historical page configurations and two spending paths. Edit the public fields in `input.json` before packing. **Project → Copy developer instructions** copies a static guide. It does not send anything to an external service. Share only information you intend to make public.

## Application v1

The [interchange code](../frontend/src/lib/studioBundle.js) accepts at most 800,000 bytes of UTF-8 JSON. Use the [example file](examples/family-vault.application.json) as a machine-readable starting point. The packer accepts only `project` and `pages`. It builds the following envelope.

| Field | Contract |
| --- | --- |
| `format` | Exact string `covex.application.v1` |
| `covenant` | [Logic project v1](../frontend/src/lib/logicProject.js) with its public project, derived artifact and inner checksum. The importer validates it against the active network and recomputes the artifact. |
| `pages` | A mandatory `base` and optional state keys from [stages](../frontend/src/lib/studioBundle.js). Each stores a [site configuration v1](../frontend/src/lib/siteDesign.js). Unknown or noncanonical settings in a package fail validation. |
| `sha256` | Lowercase SHA-256 over compact UTF-8 JSON of the other three fields. Recursively sort object keys using JavaScript string ordering, preserve arrays and use JSON.stringify. |

The optional style overrides use integers in pixels. The accepted ranges are 22 to 96 for `titleSize`, 20 to 56 for `phoneSize`, 8 to 64 for `gap`, 8 to 48 for `inset` and 0 to 32 for `corners`. The `background` is a six-digit hex color including its leading hash. Use `start`, `center` or `end` for `align` and `fade` or `rise` for `motion`. Omit an override to inherit its default. Older readers can reject files containing new settings. Keep the original export.

A checksum detects changes to the supplied data. Verify authorship separately. Application files contain declarative layouts. Keep HTML, CSS, JS and image assets from a file-based workspace in its own ZIP. User-entered witness values, wallet sessions, signing approvals and live UTXOs are outside this format. Never put secrets in public text, links or script literals.

The supported rule model has four participant slots, up to 12 alternative paths and up to 32 conditions per path. Use decimal strings for sompi, scores and delays. The witness list describes types in push order. The simulator tests individual version 0 P2SH spends with sample inputs. A successful replay does not establish relay acceptance, adjusted fees, confirmation or a general spending solution for an opaque script.

## Regression checks

Run `node scripts/check-application-views.mjs`, `node scripts/check-account-pages.mjs` and `node scripts/check-build-workspace.mjs` in `frontend` after a production build. Install Playwright browsers for the engines you use. The application and account checks use intercepted local files and synthetic data. Set `BROWSERS="chromium firefox webkit"` to run both checks across engines.
