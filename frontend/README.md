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
