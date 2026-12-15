<p align="center">
  <picture>
    <source media="(max-width: 720px)" srcset="assets/readme/hero-narrow.png">
    <img src="assets/readme/hero.png" alt="Covex. Covenants on Kaspa. The script is the rule." width="1050">
  </picture>
</p>

<p align="center">
  <a href="https://covex.studio">covex.studio</a>
  ·
  <a href="https://wallet.covex.studio">Wallet</a>
  ·
  <a href="https://github.com/CovexStudio/covex-recovery">Recovery</a>
  ·
  <a href="https://covex.studio/kaspa">What Kaspa is</a>
</p>

Covex is an open studio for Kaspa covenants. You write the spend rule, Kaspa checks it, and the page on top of the coin only offers what that rule allows. Covex does not hold the key. The wallet on your device signs. If this website is down, the recovery file still builds the spend from the script you saved.

<p align="center">
  <picture>
    <source media="(max-width: 720px)" srcset="assets/readme/flow-narrow.png">
    <img src="assets/readme/flow.png" alt="You, on your own device. Studio compiles the rule, indexes the coin, and publishes the page. Wallet holds the key, reviews the spend, and signs. Recovery is one HTML file with no Covex server. All three meet a Kaspa covenant coin. Every full node runs the script. The spend lands, or the node refuses it." width="1050">
  </picture>
</p>

## Three public repositories

| Repository | What it is | Open it |
|---|---|---|
| [Covex](https://github.com/CovexStudio/Covex) | The studio, the site, the indexer, the compiler route, and the wallet surface that ships with them. | [covex.studio](https://covex.studio) |
| [Covex-Wallet](https://github.com/CovexStudio/Covex-Wallet) | The key-holding programs. Hosted wallet, browser extension, and the library they sign with. | [wallet.covex.studio](https://wallet.covex.studio) |
| [covex-recovery](https://github.com/CovexStudio/covex-recovery) | The file you keep. It builds a covenant spend when covex.studio cannot be reached. | Save the HTML |

This repository is the whole product. The other two are the same wallet code and the same recovery file, published where a person can audit them without walking the studio.

## What you can do with it

<p align="center">
  <picture>
    <source media="(max-width: 720px)" srcset="assets/readme/steps-narrow.png">
    <img src="assets/readme/steps.png" alt="One, write SilverScript or the script bytes. Two, compile with the pinned silverc on Build. Three, lock a P2SH coin. The redeem is the rule. Four, Studio binds a page to that coin. Five, Covex Wallet signs on the device. Six, Kaspa runs the script." width="1050">
  </picture>
</p>

Build is the compiler. Studio is the page. Explore is the index of coins that are already on the chain. The wallet is a different origin on purpose: the browser will not let covex.studio read the vault stored on wallet.covex.studio.

A covenant here is a Kaspa UTXO whose script says how that coin may move. A timelock, a hashlock, a threshold of keys, a refund after a delay, a continuation that carries the next state. The page can be beautiful. The page cannot move the coin. Only a transaction the node accepts can do that.

## How it runs

A person writes SilverScript in the browser. The API compiles it with the pinned silverc and stores the page. The wallet on another origin signs the spend. Kaspa nodes run the script.

<p align="center">
  <picture>
    <source media="(max-width: 720px)" srcset="assets/readme/runtime-narrow.png">
    <img src="assets/readme/runtime.png" alt="Browser writes the rule and binds a page. The API runs the pinned silverc and Postgres, and holds no signing key. The wallet reviews the spend and keeps the key. Kaspa runs the script, or the node refuses it." width="1050">
  </picture>
</p>

The repository is the studio, the indexer, the compiler route, and the wallet. Programs for events already on the chain stay with those events. The chain has the script.

## Why this is Kaspa

Covex is built on Kaspa because the network can do both of the things a covenant needs at once. The spend rule is enforced by proof of work, and a block arrives fast enough that the people on the page are still there when it confirms.

Kaspa is a block DAG. Miners produce blocks in parallel. Each block names several parents. GHOSTDAG turns that graph into one order, and honest work stays in the record. That is the protocol running today. The paper is [PHANTOM / GHOSTDAG](https://eprint.iacr.org/2018/104.pdf).

[Crescendo](https://github.com/kaspanet/kips/blob/master/kip-0014.md) activated on 5 May 2025. The target went from one block a second to ten. The interval is 100 milliseconds. Confirmation is still probabilistic, and it is measured in seconds.

[Toccata](https://docs.kaspa.org/toccata) activated on 30 June 2026 at DAA score 474,165,565. From that score on, covenant script is valid on mainnet. SilverScript compiles to it. Covex indexes covenants from that activation forward.

<p align="center">
  <picture>
    <source media="(max-width: 720px)" srcset="assets/readme/kaspa-narrow.png">
    <img src="assets/readme/kaspa.png" alt="A single proof-of-work chain makes blocks wait their turn. An elected producer is fast because someone was elected, and the receipt is only as good as that operator. Kaspa is proof of work, blocks in parallel, GHOSTDAG, ten blocks a second, and the script inside the coin." width="1050">
  </picture>
</p>

A chain that stays a single file of blocks has to slow down to stay decentralized. A chain that goes fast usually does it by electing a block producer, a committee, or a sequencer. Kaspa keeps the miners and raises the rate by letting blocks confirm together. There is no Covex sequencer and no Covex validator. When the site is gone, the coin is still a Kaspa coin. That is why the recovery file exists.

The same account is on the site, with the papers and the KIPs: [What is Kaspa](https://covex.studio/kaspa).

DAGKnight is the next consensus proposal. It is not the protocol ordering blocks today. A later rate target is a different plan again. Covex is written for the network that is live: GHOSTDAG, ten blocks a second, Toccata covenants.

## How the repository is laid out

| Path | What lives there |
|---|---|
| `frontend/` | The site. React, Vite, Build, Studio, Explore, and the wallet library at `frontend/src/wallet`. |
| `backend/` | The Rust indexer and API. Compile, catalog, covenant records, Postgres. No signing key. |
| `wallet/` | Hosted wallet (`web/`) and browser extension (`extension/`). |
| `covenant/` | Checks used when standing a covenant up on a node you run. |
| `conformance/` | Checks that a build still matches the rules the site claims. |
| `docs/` | Handbook, restore steps, operator runbook, developer guide. |
| `deploy/` | Nginx samples, install scripts, and how to stand a host up. |
| `scripts/` | Generators and publish gates. |
| `shared/` | Config the programs agree on. |
| `ops/`, `tests/`, `tools/` | Helpers, cross-cutting tests, and small utilities. |

Each of those directories has its own `README.md`.

The long runbook (API, tiers, how to run the stack) is [docs/HANDBOOK.md](docs/HANDBOOK.md). Rebuilding a machine from this tree is [docs/RESTORE-FROM-GITHUB.md](docs/RESTORE-FROM-GITHUB.md).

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

## What is deliberately not in git

Seeds, private keys, the production env file, database dumps, and TLS keys. The backend is written to exit if an oracle or referee key is set. A publish of this tree does not make Covex able to spend your coin.

Programs for events already on the chain are not in this repository. The studio can still compile a script you write, index a coin, and serve the page. The spend rule of an event that is already live is the script on that coin.

Prompt files, session notes, and server backups are not the product, so they are not in this repository either.

## License

[MIT](LICENSE). Copyright 2026 Covex Studio.
