# Frontend

The covex.studio site. React and Vite.

| Surface | Path | What it does |
|---|---|---|
| Build | `src/pages/Sandbox.jsx` | Edit SilverScript and ask the API to compile it. |
| Studio | `src/pages/CovenantStudio.jsx` and `src/sites/` | Bind a page to a coin. The page can offer only an action the script has. |
| Explore | `src/pages/Explorer.jsx` | List coins the indexer has read. `amount_kaspa` is the value at first index. |
| Wallet library | `src/wallet/` | Keyring, sighash, and the hosted protocol. The hosted page is built from `../wallet/web`. |
| Recovery builder | `tools/cold-recovery/` | `prebuild` writes the cold-recovery HTML. That file is gitignored here. The public copy is [covex-recovery](https://github.com/CovexStudio/covex-recovery). |

```bash
npm ci
npm test
npm run build
```

`npm run build:webwallet` builds the hosted wallet. `npm run build:extension` builds the extension.

## Visual inspection

Run `npm run build:preview` and `npm run test:visual` from `frontend`. The latter runs one Playwright worker. To inspect an existing build, set `COVEX_TEST_SITE_DIST` to its absolute dist path. The default tests use Chromium and the regular isolated browser fixture. Requests for the event, plan terms and prices use synthetic local records. The test rejects unexpected writes.

Check the natural viewport screenshots in the test output before opening full-page captures. Full-page capture can change the scrollbar layout. Compare the creator frame and Pricing at the same width, then inspect the focused control, the open sheet and the page after Escape. The suite also challenges the measurements with temporary clipping, a covered edge, a missing glyph and a duplicate heading. These changes exist only in a disposable browser document.

For the release check, install the three Playwright engines and run `npm run test:visual:release` against the same build. Stage the verified published contract archive into the build with `python3 ../deploy/stage_contract_archive.py "$COVEX_PUBLIC_RECORDS" dist` first. The listing checks require the matching covenant specs and refuse to count a source error as a successful inspection. The command visits each production router declaration at 390 and 1440 pixels, expands named game families, and includes independent tool URLs. It writes one folder per engine under `test-results`. It exits with failure if any engine fails. Compare the destination, heading, screenshot and fixture state for each redirect. Empty, error and disconnected screens have separate evidence requirements from funded or signed scenarios. The local browser fixtures never grant permission to access a real account.
