# Covex Studio projects

[Open Studio](https://covex.studio/studio?pick=1) · [Family vault example](examples/family-vault.application.json) · [Rule reference](logic-studio.md) · [Kaspa capability matrix](kaspa-capability-matrix.md)

A project can begin with code, an existing application file or a set of spending conditions. Keep the public definition separate from private recovery information.

## Work on one project

| View | What you can check |
| --- | --- |
| Code | Edit spending paths in `paths.json` or switch to raw script and assembly. Build accepts SilverScript and Argent. Editing raw bytes creates a separate representation. |
| Logic | Inspect spending alternatives and conditions. For opaque code, inspect instruction order and data pushes. A listed check may be skipped on a particular path. |
| Design | Edit content, sections, layout and action labels. Use each preview state to try a variant. Your default design applies until that state is customized. |
| Test | Select a spending path, choose sample participants and compare expected and actual execution results. No wallet approval or submission is involved. |

For a first project, choose **Family vault** in the [Studio launcher](https://covex.studio/studio?pick=1). The approval path needs two of three participants. The alternative requires a separate signature and a transaction lock time of at least the configured score. Open **Design**, change the title, select **Active** and edit its subtitle. Switch back to **Default design** to compare. Open an action in the preview and choose **Test this path**. Try selecting just one of the three signers, then two. Check the returned script verdict in each case.

A state preview is a design choice. It does not assert that a real event has reached that state. Preview labels cannot change the path reviewed by a wallet. A changed path or participant gets a separate presentation binding. The file editor and freeform canvas remain available for existing Studio workspaces. Public page publication still uses its own review and signatures.

## Read and change a rule

A fresh [Studio](https://covex.studio/studio?pick=1) opens in Code. Existing file projects can reopen in their own workspace. On a phone, use **Projects** beside the project name to open the project list.

![Code editor showing the family vault paths, four participant identifiers and a test payment preview](../assets/guide/paths.jpg)

The `paths.json` tab edits the public `paths` array inside the project. It uses the same rule definitions as Logic. Each object in the outer array is an alternative. Every rule inside one path must hold. The letters below the editor identify participant slots. The example uses temporary keys.

Try changing the family vault’s `"required":2` to `"required":3`. **Apply rules** compiles the change, records it in the tab and refreshes the review. Put the cursor in the edited condition and choose **View in Logic**. Compare two signers with all three in **Test**. Use **Undo** to restore the previous threshold.

Studio [keeps eligible public rules for review](path-editor.md) in this tab. Choose **Pause edits** to inspect the applied version in another view, then **Resume edits** to continue. Incomplete text stays in memory. While editing, review, simulation and financial actions are unavailable. **Export paths** downloads only the edited rules. Amounts in sompi and delay values are decimal strings. The threshold is an integer. A standalone array is only one part of a project. Export the application for portability.

Open **Logic**. Select **Multiple signatures** to see the actual range of bytes emitted for the threshold condition. Select **Edit condition** to change the quorum. On a phone, choose a path before tapping a condition. Choose **Rules** to add a constraint. **New project** starts an empty spending path.

Open **Code → Raw script** to try separate raw bytes or assembly. Find and Replace matches literal text, including comments. Click a compiler location when available to jump to the token. Type an instruction prefix or press **Ctrl+Space**. Inline suggestions leave out pushes that require an explicit payload. Use the instruction library for those. For SilverScript or Argent, choose the [source terminal](https://covex.studio/sandbox). Compilation and execution have separate checks.

## Design for a state

![A family vault application with an Active design, two actions and a purple accent](../assets/guide/designer.jpg)

This isolated preview shows an example of a state override. Choose a layer to edit its properties or click the heading directly in the canvas. Drag a layer or use **Up** and **Down** in Sections. Notices render above the body. Split layouts group side sections separately. The divider accepts the left and right arrow keys on wide displays.

**Style** controls the background, accent, type, heading alignment, spacing, panel corners and entrance motion. Reset a solid background to return to the backdrop controls. A custom background with a low-contrast accent uses black or white ink. Use [custom widths, layer controls and reusable styles](design-editor.md) to check layouts and action bindings. Visitors who request reduced motion skip the heading animation.

**Resolved**, **Refunded** and **Refund available** are separate visual states. Editing a preview cannot resolve an event or refund funds. Existing file workspaces have a separate sandbox for custom interface code. Use **Split** to edit files next to their preview, or **Design** to work on the canvas. Save the ZIP separately from declarative page settings.

## Compare scenarios

![Generated signer cases for the family vault before execution](../assets/guide/cases.jpg)

Choose **Add signer sets** to compare sufficient and insufficient groups. **Expected** is the prediction. **Observed** changes only when the engine returns a result. Rerun a single edited case or run the set. The example uses a synthetic input. Its output, fee difference and remaining locked amount describe that scenario alone. A rejected spend leaves the input in place. The test does not fetch oracle responses or model later transactions.

## Move a project

Use **Project → Export application** to download a public JSON file. Use **Import project** on the opening screen to load either a rules file or a complete application as a new local copy. On a phone, open **Recent projects** to find saved tab designs. Within a project, opening another file asks for confirmation. Save an export before leaving a shared or temporary browser. Storage in a tab can disappear. A local project URL alone does not transfer your file.

The existing rules-only export works with the independent [recovery tool](https://github.com/CovexStudio/covex-recovery). Extract the complete `covenant` object from an application or export the rules separately. Test the recovery file before locking funds. A draft can have unbound participants. It cannot identify a funded output. Keep the redeem script, outpoint and any additional conditions separately.

## Create and validate files locally

With Node 22.15 or newer and dependencies installed in `frontend`, run these commands from that folder. The network argument labels the file. The example uses unbound participants. These commands do not call a node.

```sh
node scripts/studio-application.mjs example mainnet > family.json
node scripts/studio-application.mjs verify mainnet family.json
node -e 'const {pages,covenant:{project}}=require("./family.json");console.log(JSON.stringify({pages,project},null,2))' > input.json
node scripts/studio-application.mjs pack mainnet input.json > packed.json
node scripts/studio-application.mjs verify mainnet packed.json
```

The example has two designs and two spending paths. Edit the public fields in `input.json` before packing. **Project → Copy developer instructions** copies a static guide. It does not send anything to an external service. Share only information you intend to make public.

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
