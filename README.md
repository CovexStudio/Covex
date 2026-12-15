<div align="center">

```
 #####   #####  #     # ####### #     #
#       #     # #     # #        #   #
#       #     # #     # #####     ###
#       #     #  #   #  #        #   #
 #####   #####    ###   ####### #     #

        covenants on Kaspa
        the script is the rule
```

[covex.studio](https://covex.studio) · [wallet](https://wallet.covex.studio) · [recovery](https://github.com/CovexStudio/covex-recovery) · [what Kaspa is](https://covex.studio/kaspa)

</div>

Covex is an open studio for Kaspa covenants. You write the spend rule, Kaspa checks it, and the page on top of the coin only offers what that rule allows. Covex does not hold the key. The wallet on your device signs. If this website is down, the recovery file still builds the spend from the script you saved.

```
                         you, on your own device
                                    |
                    +---------------+---------------+
                    |               |               |
                    v               v               v
            +---------------+ +-----------+ +----------------+
            | Covex         | | Wallet    | | Recovery       |
            | compile       | | hold key  | | one HTML file  |
            | index         | | sign      | | no Covex server|
            | publish a page| | broadcast | |                |
            +-------+-------+ +-----+-----+ +--------+-------+
                    \               |               /
                     \              |              /
                      +-------------+-------------+
                                    |
                                    v
                          a Kaspa covenant coin
                    every full node runs the script
                    the spend lands, or the node refuses it
```

## Three public repositories

| Repository | What it is | Open it |
|---|---|---|
| [Covex](https://github.com/CovexStudio/Covex) | The studio, the site, the indexer, the compiler route, and the wallet surface that ships with them. | [covex.studio](https://covex.studio) |
| [Covex-Wallet](https://github.com/CovexStudio/Covex-Wallet) | The key-holding programs. Hosted wallet, browser extension, and the library they sign with. | [wallet.covex.studio](https://wallet.covex.studio) |
| [covex-recovery](https://github.com/CovexStudio/covex-recovery) | The file you keep. It builds a covenant spend when covex.studio cannot be reached. | Save the HTML |

This repository is the whole product. The other two are the same wallet code and the same recovery file, published where a person can audit them without walking the studio.

## What you can do with it

```
  1. WRITE          2. COMPILE         3. LOCK
  SilverScript      pinned silverc     a P2SH coin
  or script bytes   on Build           the redeem is the rule

  4. PAGE           5. SIGN            6. NODE
  Studio binds a    Covex Wallet       Kaspa runs the script
  page to that      signs on device    accept, or refuse
  coin
```

Build is the compiler. Studio is the page. Explore is the index of coins that are already on the chain. The wallet is a different origin on purpose: the browser will not let covex.studio read the vault stored on wallet.covex.studio.

A covenant here is a Kaspa UTXO whose script says how that coin may move. A timelock, a hashlock, a threshold of keys, a refund after a delay, a continuation that carries the next state. The page can be beautiful. The page cannot move the coin. Only a transaction the node accepts can do that.

## Why this is Kaspa

Covex is built on Kaspa because the network can do both of the things a covenant needs at once. The spend rule is enforced by proof of work, and a block arrives fast enough that the people on the page are still there when it confirms.

Kaspa is a block DAG. Miners produce blocks in parallel. Each block names several parents. GHOSTDAG turns that graph into one order, and honest work stays in the record. That is the protocol running today. The paper is [PHANTOM / GHOSTDAG](https://eprint.iacr.org/2018/104.pdf).

[Crescendo](https://github.com/kaspanet/kips/blob/master/kip-0014.md) activated on 5 May 2025. The target went from one block a second to ten. The interval is 100 milliseconds. Confirmation is still probabilistic, and it is measured in seconds.

[Toccata](https://docs.kaspa.org/toccata) activated on 30 June 2026 at DAA score 474,165,565. From that score on, covenant script is valid on mainnet. SilverScript compiles to it. Covex indexes covenants from that activation forward.

```
  single chain, proof of work          a leader, then a receipt
  ---------------------------------    ---------------------------------
  blocks wait their turn               fast, because someone was elected
  a covenant spends, then you wait     the receipt is only as good as
                                       the operator who ordered it

  Kaspa
  ---------------------------------
  proof of work
  blocks in parallel
  GHOSTDAG orders them
  ten blocks a second, live
  the script rides inside the coin
```

A chain that stays a single file of blocks has to slow down to stay decentralized. A chain that goes fast usually does it by electing a block producer, a committee, or a sequencer. Kaspa keeps the miners and raises the rate by letting blocks confirm together. There is no Covex sequencer and no Covex validator. When the site is gone, the coin is still a Kaspa coin. That is why the recovery file exists.

The same account is on the site, with the papers and the KIPs: [What is Kaspa](https://covex.studio/kaspa).

DAGKnight is the next consensus proposal. It is not the protocol ordering blocks today. A later rate target is a different plan again. Covex is written for the network that is live: GHOSTDAG, ten blocks a second, Toccata covenants.

## How the repository is laid out

| Path | What lives there |
|---|---|
| `frontend/` | The site. React, Vite, Build, Studio, Explore, and the wallet library at `frontend/src/wallet`. |
| `backend/` | The Rust indexer and API. Compile, catalog, covenant records, Postgres. No signing key. |
| `wallet/` | Hosted wallet (`web/`) and browser extension (`extension/`). |
| `covenant/` | Covenant programs and notes that ship with the studio. |
| `contracts-next/` | Contracts being brought up beside the live set. |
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

Internal agent scratch, coordination logs, and server backups are not the product, so they are not in this repository either.

## License

[MIT](LICENSE). Copyright 2026 Covex Studio.
