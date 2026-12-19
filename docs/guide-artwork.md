# Repository graphics and screenshots

The three repositories share the Covex wordmark, dark background and type scale. Each uses its own illustration. All generated files live in `assets/guide/` in their respective repositories. The HTML picture elements use the narrow artwork up to 720 CSS pixels and include an ordinary image fallback.

## Generate the diagrams and social previews

Use adjacent `Covex`, `Covex-Wallet` and `covex-recovery` checkouts. Install the [frontend dependencies](../README.md#run-the-site-locally) and Playwright Chromium. From the Covex repository root, run

```sh
node scripts/docs/illustrate.mjs
```

[The generator](../scripts/docs/illustrate.mjs) reads the [wordmark](../frontend/public/covex-wordmark.svg) and renders the SVGs and JPEGs locally. It writes the six SVG variants and `social.jpg` in each project. Review the changes in all three working trees. The [1280 × 640 Covex preview](../assets/guide/social.jpg) and its counterparts in the wallet and recovery repositories can be used in the repository social preview settings. Committing a file alone does not set that preference.

## Refresh screenshots

After building the frontend, run `node scripts/docs/studio-gallery.mjs` to capture Build, the Studio workbench, a design override and sample signer cases in a clean Chromium profile. The script serves the local build, blocks outbound requests and uses the built-in demonstration. Run it last if refreshing the full gallery.

Use clean browser profiles, isolated test accounts and empty forms. Inspect every source capture for credentials, real accounts, signed requests, personal data and stale product information. Never capture wallet recovery words. Keep the uncompressed originals outside the repositories.

Prepare these reviewed captures in a single directory with the following subdirectories.

| Folder | Source |
| --- | --- |
| `readyafter/` | `chromium-390-sandbox.png`, `chromium-390-studio.png` and `chromium-390-wallet.png` from the editor, empty workspace and empty wallet setup |
| `signing-screens/` | `signing-390-review.png` from [the isolated spend harness](../frontend/scripts/check-spend-recovery.mjs) |
| `wallet-review/` | `wallet-390-summary.png` and `wallet-390-consent.png` from [the wallet harness](../frontend/scripts/check-wallet-review.mjs) |

Set `COVEX_REVIEW_DIR` to the corresponding capture subdirectory for each browser harness. After checking both recovery files, set `REVIEWED_CAPTURES` to the parent directory and run

```sh
node scripts/docs/gallery.mjs "$REVIEWED_CAPTURES"
```

[The gallery script](../scripts/docs/gallery.mjs) preserves screenshot dimensions and renders the sibling recovery files with network access blocked. It takes no wallet inputs. The JPEG output limit is 100,000 bytes per image.

## Review the result

With Python 3 and `markdown-it-py` available, run the [local guide check](../scripts/docs/check.mjs). Set the output directory to a private location outside the repositories if you want screenshots.

```sh
COVEX_DOCS_DIR="$(mktemp -d)"
export COVEX_DOCS_DIR
node scripts/docs/check.mjs
node scripts/docs/check-examples.mjs
```

Inspect the light and dark screenshots for typography, labels, legibility, focus of the illustrations and accurate alt text. The check uses CommonMark with table support and approximate GitHub styling. Recheck the published pages on GitHub because its HTML sanitizer and image processing can differ. External URLs require separate public checks.
