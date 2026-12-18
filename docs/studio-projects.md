# Covex Studio projects

[Open Studio](https://covex.studio/studio?pick=1) · [Family vault example](examples/family-vault.application.json) · [Rule reference](logic-studio.md) · [Kaspa capability matrix](kaspa-capability-matrix.md)

A project can begin with code, an existing application file or a set of spending conditions. Keep the public definition separate from private recovery information.

## Work on one project

| View | What you can check |
| --- | --- |
| Code | Build accepts SilverScript and Argent. Logic Studio’s Advanced view accepts raw script or assembly and displays generated instructions. Editing raw bytes creates a separate representation. |
| Logic | Inspect spending alternatives and conditions. For opaque code, inspect instruction order and data pushes. A listed check may be skipped on a particular path. |
| Design | Edit content, sections, layout and action labels. Use each preview state to try a variant. Your default design applies until that state is customized. |
| Test | Select a spending path, choose sample participants and compare expected and actual execution results. No wallet approval or submission is involved. |

For a first project, choose **Family vault** in the [Studio launcher](https://covex.studio/studio?pick=1). The approval path needs two of three participants. The alternative requires a separate signature and a transaction lock time of at least the configured score. Open **Design**, change the title, select **Active** and edit its subtitle. Switch back to **Default design** to compare. Open an action in the preview and choose **Test this path**. Try selecting just one of the three signers, then two. Check the returned script verdict in each case.

A state preview is a design choice. It does not assert that a real event has reached that state. Preview labels cannot change the path reviewed by a wallet. A changed path or participant gets a separate presentation binding. The file editor and freeform canvas remain available for existing Studio workspaces. Public page publication still uses its own review and signatures.

## Move a project

Use **Project → Export application** to download a public JSON file. Use **Open application** on the launcher to open a separate local copy. Within a project, opening another file asks for confirmation. Save an export before leaving a shared or temporary browser. Storage in a tab can disappear. A local project URL alone does not transfer your file.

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

A checksum detects changes to the supplied data. Verify authorship separately. Application files contain declarative layouts. Keep HTML, CSS, JS and image assets from a file-based workspace in its own ZIP. User-entered witness values, wallet sessions, signing approvals and live UTXOs are outside this format. Never put secrets in public text, links or script literals.

The supported rule model has four participant slots, up to 12 alternative paths and up to 32 conditions per path. Use decimal strings for sompi, scores and delays. The witness list describes types in push order. The simulator tests individual version 0 P2SH spends with sample inputs. A successful replay does not establish relay acceptance, adjusted fees, confirmation or a general spending solution for an opaque script.

## Regression checks

Run `node scripts/check-application-views.mjs`, `node scripts/check-account-pages.mjs` and `node scripts/check-build-workspace.mjs` in `frontend` after a production build. Install Playwright browsers for the engines you use. The application and account checks use intercepted local files and synthetic data. Set `BROWSERS="chromium firefox webkit"` to run both checks across engines.
