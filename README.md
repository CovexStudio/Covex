<p align="center">
  <picture>
    <source media="(max-width: 720px)" srcset="assets/readme/hero-narrow.png">
    <img src="assets/readme/hero.png" alt="Covex. The script is the rule." width="1050">
  </picture>
</p>

<p align="center">
  <a href="https://covex.studio">covex.studio</a>
  ·
  <a href="https://wallet.covex.studio">Wallet</a>
  ·
  <a href="https://github.com/CovexStudio/covex-recovery">Recovery</a>
</p>

Rules written in SilverScript, enforced by Kaspa. Build the event interface around them in Studio and publish it with one signature.

<p align="center">
  <picture>
    <source media="(max-width: 720px)" srcset="assets/readme/path-narrow.png">
    <img src="assets/readme/path.png" alt="Write SilverScript. Compile with the pinned silverc. Build the page in Studio. Sign once, on the device. Kaspa runs the script, or the node refuses it." width="1050">
  </picture>
</p>

Covex holds no signing key. The page offers only what the script allows. If this site is down, the recovery file still builds the spend.

Kaspa is proof of work, ten blocks a second since 5 May 2025, and covenant script has been valid since Toccata on 30 June 2026. The papers are on [What is Kaspa](https://covex.studio/kaspa).

## Three repositories

| Repository | What it is | Open it |
|---|---|---|
| [Covex](https://github.com/CovexStudio/Covex) | Studio, indexer, compiler route, and the site. | [covex.studio](https://covex.studio) |
| [Covex-Wallet](https://github.com/CovexStudio/Covex-Wallet) | Hosted wallet, browser extension, and the library they sign with. | [wallet.covex.studio](https://wallet.covex.studio) |
| [covex-recovery](https://github.com/CovexStudio/covex-recovery) | The file you keep when the site cannot be reached. | Save the HTML |

This repository is the product. The wallet and the recovery file are also published on their own, so each can be read without the rest.

## How it runs

A person writes the rule in the browser. The API compiles it with the pinned silverc and stores the page. The wallet, on another origin, signs. Kaspa nodes run the script.

Build is the compiler. Studio is the page. Explore is the index of coins already on the chain. The browser will not let covex.studio read the vault stored on wallet.covex.studio.

## Layout

| Path | What lives there |
|---|---|
| `frontend/` | The site. React, Vite, Build, Studio, Explore, and the wallet library at `frontend/src/wallet`. |
| `backend/` | The Rust indexer and API. Compile, catalog, covenant records, Postgres. No signing key. |
| `wallet/` | Hosted wallet (`web/`) and browser extension (`extension/`). |
| `covenant/` | Checks used when standing a covenant up on a node you run. |
| `conformance/` | Checks that a build still matches what the site claims. |
| `docs/` | Handbook, restore steps, operator runbook, developer guide. |
| `deploy/` | Nginx samples, install scripts, and how to stand a host up. |
| `scripts/` | Generators and publish gates. |
| `shared/` | Config the programs agree on. |
| `ops/`, `tests/`, `tools/` | Helpers, cross-cutting tests, and small utilities. |

Each of those directories has its own `README.md`.

The long runbook is [docs/HANDBOOK.md](docs/HANDBOOK.md). Rebuilding a machine from this tree is [docs/RESTORE-FROM-GITHUB.md](docs/RESTORE-FROM-GITHUB.md).

## Run the site locally

```bash
git clone https://github.com/CovexStudio/Covex.git
cd Covex/frontend
npm ci
npm test
npm run build
```

The backend is Rust. From `backend/`:

```bash
cargo build
cargo test
```

Copy `.env.example` to `.env` and point `KASPA_WRPC_URL` at a mainnet node you run. The example file has names, not production passwords. The service refuses any network value other than mainnet.

The cold-recovery HTML is produced by `frontend` `prebuild` and is gitignored in this repository. The copy you can download without building is [covex-recovery](https://github.com/CovexStudio/covex-recovery).

## Not in this repository

Seeds, private keys, the production env file, database dumps, and TLS keys. The backend exits if an oracle or referee key is set. Publishing this tree does not let Covex spend a coin.

Programs for events already on the chain are not here. The studio can still compile a script you write, index a coin, and serve the page. The spend rule of an event that is already live is the script on that coin.

Prompt files, session notes, and server backups are not the product.

## License

[MIT](LICENSE). Copyright 2026 Covex Studio.
