<p align="center">
  <picture>
    <source media="(max-width: 720px)" srcset="assets/readme/hero-narrow.png">
    <img src="assets/readme/hero.png" alt="Covex. The script is the rule." width="1050">
  </picture>
</p>

<p align="center">The script is the rule.</p>

<p align="center">
  
  <a href="https://covex.studio">covex.studio</a>
  
  <a href="https://wallet.covex.studio">Wallet</a>
  
  <a href="https://github.com/CovexStudio/covex-recovery">Recovery</a>
</p>

Rules written in SilverScript, enforced by Kaspa. Build the event interface around them in Studio and publish it with one signature.

<p align="center">
  <picture>
    <source media="(max-width: 720px)" srcset="assets/readme/path-narrow.png">
    <img src="assets/readme/path.png" alt="Write SilverScript in the browser. Compile with the pinned silverc. Lock 35 bytes: aa, 20, blake2b256 of the redeem script, 87. Sign on the device: 41, the 64-byte Schnorr signature, 01, then the redeem script. The node runs that script. Publishing the page does not spend the coin." width="1050">
  </picture>
</p>

Four programs do this, and none of them holds the key. The browser edits. The API compiles with the pinned silverc and returns an unsigned funding transaction. The wallet rebuilds that transaction and signs it on the device. A Kaspa node runs the redeem script. The page can offer only an action the script already has. Publishing the page is `covex.page.signMessage` over a challenge the server issued, and that signature does not spend the coin. If this site is down, the recovery file still builds the spend.

Kaspa is proof of work, ten blocks a second since 5 May 2025, and covenant script has been valid since Toccata on 30 June 2026. The papers are on [What is Kaspa](https://covex.studio/kaspa).

## How the pieces fit

```mermaid
flowchart LR
  subgraph B["Your browser"]
    S["covex.studio<br/>Build, Studio, Explore, event pages<br/>frontend/"]
    W["Covex Wallet<br/>wallet.covex.studio or the extension<br/>Covex-Wallet"]
    R["Saved recovery HTML<br/>covex-recovery"]
  end
  A["Covex API<br/>api.covex.studio and covex.studio/api<br/>compile, store events, index<br/>backend/"]
  N["Kaspa node<br/>runs the redeem script"]
  S -->|"compile, prepare, publish"| A
  A -->|"redeem script, unsigned transaction"| S
  S <-->|"covexHosted v1 or covex.page.*"| W
  S -->|"signed transaction"| A
  A -->|"submit and index over wRPC"| N
  R -->|"signed spend, sent by you"| N
```

The site never sees the seed. The API never holds a key. The wallet signs a transaction it rebuilt itself. The node is the only judge of a spend. The recovery file is the same signing path without the site or the API.

<p align="center">
  <picture>
    <source media="(max-width: 720px)" srcset="assets/readme/opcodes-narrow.png">
    <img src="assets/readme/opcodes.png" alt="Signature script: 41, the 64-byte Schnorr signature, 01, then the redeem script. Locking script: aa, 20, blake2b256 of the redeem script, 87. 41 pushes 65 bytes. 01 is SIG_HASH_ALL. 87 is OpEqual. Do not put OpDrop after b0 or b1." width="1050">
  </picture>
</p>

The signature script runs first. It pushes the satisfier, then reveals the redeem script. The locking script is the 35 bytes the coin already committed to. The revealed script has to hash to that commitment. The sighash covers the locking script, not the redeem script.

<p align="center">
  <picture>
    <source media="(max-width: 720px)" srcset="assets/readme/shapes-narrow.png">
    <img src="assets/readme/shapes.png" alt="Scripts the builder emits. P2SH output is aa, 20, the hash, 87. Singlesig, hashlock, timelock, relative timelock, deadman, a hash arm with a refund arm, and multisig. Teal chips are opcodes. Gray chips are data." width="1050">
  </picture>
</p>

## What the node checks

The coin is a P2SH output. The locking script is 35 bytes:

```
aa 20 <blake2b256 of the redeem script> 87
```

`aa` is OpBlake2b. `20` pushes the 32-byte hash. `87` is OpEqual. The redeem script is not in the output. Spending reveals it. The signature script is the satisfier, then that redeem script.

A signature on the wire is 66 bytes: `41`, the 64-byte Schnorr signature, and `01`. `41` is OpData65. `01` is SIG_HASH_ALL. The 65 bytes that land on the stack are the signature plus that type byte.

The sighash covers the locking script, which is the P2SH wrapper, not the redeem script. The wallet rebuilds that digest. A page does not get to invent it.

Kaspa counts every CheckSig in the redeem script, including both arms of an If. OpCheckMultiSig counts as one per listed key. The number declared on the input has to match. Low or high, the node rejects the spend.

OpCheckLockTimeVerify (`b0`) and OpCheckSequenceVerify (`b1`) pop the value they check. OpDrop (`75`) after either one drops the signature, and the spend fails. The scripts below do not put a drop there.

The consensus element limit since Toccata is 1,000,000. `SCRIPT_ELEMENT_LIMIT` in `frontend/src/lib/genesisCovenant.js` is that number. `frontend/src/lib/boundedRefund.js` and `frontend/src/lib/cushionMarket.js` still refuse a redeem longer than 520 bytes. That limit is local to those two files.

| Byte | Name | What it does |
|---|---|---|
| `0x00` | OpFalse | Empty push. Also selects the ELSE arm. |
| `0x20` | OpData32 | Push 32 bytes. A pubkey, or a blake2b hash. |
| `0x41` | OpData65 | Push 65 bytes. The Schnorr signature, then `0x01`. |
| `0x4c` | OpPushData1 | Push of 76 to 255 bytes. |
| `0x4d` | OpPushData2 | Push of 256 to 65535 bytes. |
| `0x4e` | OpPushData4 | Longer push. |
| `0x51` | OpTrue | Pushes 1. Also selects the IF arm. Same byte as Op1. |
| `0x63` | OpIf | Run this arm when the top value is true. |
| `0x67` | OpElse | The other arm. |
| `0x68` | OpEndIf | Close the branch. |
| `0x75` | OpDrop | Drops the top value. Not used after a lock. |
| `0x87` | OpEqual | Compare. The P2SH lock ends on this byte. |
| `0x88` | OpEqualVerify | Compare, and fail the script if the values differ. |
| `0x93` | OpAdd | Integer add. |
| `0x94` | OpSub | Integer subtract. |
| `0x95` | OpMul | Checked multiply. A product that does not fit a signed 64-bit integer fails the script. |
| `0x96` | OpDiv | Checked divide. A divisor of zero fails the script. |
| `0xaa` | OpBlake2b | Hash the top value. 32 bytes out. |
| `0xac` | OpCheckSig | Schnorr check. The type byte is `0x01`. |
| `0xad` | OpCheckSigVerify | The same check. The script fails if it does not pass. |
| `0xae` | OpCheckMultiSig | M of the listed keys. One sig-op per key, in every arm. |
| `0xb0` | OpCheckLockTimeVerify | Absolute lock, by DAA score. Pops the lock. |
| `0xb1` | OpCheckSequenceVerify | Relative lock on the input sequence. Pops it. |

`0xab` is OpCheckSigECDSA. Covenant spends from this builder use Schnorr, `0xac`.

These are the redeem scripts the builder emits. `<lock>` and `<sequence>` are the script's integer encoding of that value, not a literal opcode.

| Shape | Bytes |
|---|---|
| P2SH output | `aa 20 <blake2b256(redeem)> 87` |
| Singlesig | `20 <pubkey> ac` |
| Hashlock | `aa 20 <hash> 88 20 <pubkey> ac` |
| Timelock | `<lock> b0 20 <pubkey> ac` |
| Relative timelock | `<sequence> b1 20 <pubkey> ac` |
| Deadman | `63 20 <owner> ac 67 <lock> b0 20 <heir> ac 68` |
| Hash, or a refund after the lock | `63 aa 20 <hash> 88 20 <key> ac 67 <lock> b0 20 <key> ac 68` |
| Multisig | `<how many signatures> <pubkeys> <how many keys> ae` |

A hashlock satisfier pushes the signature, then the preimage, so OpBlake2b consumes the preimage first. A deadman satisfier pushes the signature, then `51` for the owner arm or `00` for the heir arm. A timelock spend sets the transaction lock time to at least the lock in the script, and the input sequence is not final. The chain has to have reached that score.

An outcome key is an OpCheckSig on that key. Nothing here invents the signature.

The names and bytes are checked in `backend/src/disassembler.rs` and `backend/src/covenant_builder.rs`. The same constants are in `frontend/src/lib/redeemer/covenantRedeemer.js`.

The same file names other bytes that read the transaction being checked. Seven of them have been in consensus since Crescendo: `0xb3` OpTxInputCount, `0xb4` OpTxOutputCount, `0xb9` OpTxInputIndex, `0xbe` OpTxInputAmount, `0xbf` OpTxInputSpk, `0xc2` OpTxOutputAmount, `0xc3` OpTxOutputSpk. The wider names are the Toccata overlay in that file, marked live for kaspad 2.0.1 past DAA score 474165565. That mark is the file's activation table. `0xca` is not named, and the engine rejects it. `0xff` is OpInvalidOpCode.

| Byte | Name | What the name says |
|---|---|---|
| `0xa6` | OpZkPrecompile | Verify a zero-knowledge proof. |
| `0xa7` | OpBlake2bWithKey | Keyed blake2b. |
| `0xb2` | OpTxVersion | Transaction version. |
| `0xb3` | OpTxInputCount | How many inputs. |
| `0xb4` | OpTxOutputCount | How many outputs. |
| `0xb5` | OpTxLockTime | Lock time. |
| `0xb6` | OpTxSubnetId | Subnetwork id. |
| `0xb7` | OpTxGas | Gas. |
| `0xb8` | OpTxPayloadSubstr | A slice of the payload. |
| `0xb9` | OpTxInputIndex | Which input is executing. |
| `0xba` | OpOutpointTxId | Outpoint transaction id. |
| `0xbb` | OpOutpointIndex | Outpoint index. |
| `0xbc` | OpTxInputScriptSigSubstr | A slice of the signature script. |
| `0xbd` | OpTxInputSeq | Input sequence. |
| `0xbe` | OpTxInputAmount | Input amount. |
| `0xbf` | OpTxInputSpk | Input script. |
| `0xc0` | OpTxInputDaaScore | DAA score of the input. |
| `0xc1` | OpTxInputIsCoinbase | Whether the input is coinbase. |
| `0xc2` | OpTxOutputAmount | Output amount. |
| `0xc3` | OpTxOutputSpk | Output script. |
| `0xc4` | OpTxPayloadLen | Payload length. |
| `0xc5` | OpTxInputSpkLen | Length of the input's locking script. |
| `0xc6` | OpTxInputSpkSubstr | A slice of the input's locking script. |
| `0xc7` | OpTxOutputSpkLen | Output script length. |
| `0xc8` | OpTxOutputSpkSubstr | A slice of the output script. |
| `0xc9` | OpTxInputScriptSigLen | Length of the signature script. |
| `0xcb` | OpAuthOutputCount | Authorizing output count. |
| `0xcc` | OpAuthOutputIdx | Authorizing output index. |
| `0xcd` | OpNum2Bin | Integer to bytes. |
| `0xce` | OpBin2Num | Bytes to integer. |
| `0xcf` | OpInputCovenantId | Covenant id of an input. |
| `0xd0` | OpCovInputCount | Covenant input count. |
| `0xd1` | OpCovInputIdx | Covenant input index. |
| `0xd2` | OpCovOutputCount | Covenant output count. |
| `0xd3` | OpCovOutputIdx | Covenant output index. |
| `0xd4` | OpChainblockSeqCommit | Chain block sequence commitment. |
| `0xd5` | OpOutputCovenantId | Covenant id of an output. |
| `0xd6` | OpOutputAuthorizingInput | Which input authorizes the output. |
| `0xd7` | OpCheckSigFromStack | Check a signature whose message is on the stack. |
| `0xd8` | OpCheckSigFromStackECDSA | The ECDSA form of that check. |
| `0xd9` | OpBlake3 | Blake3. |
| `0xda` | OpBlake3WithKey | Keyed blake3. |

## How a coin is made

Four programs do this. None of them holds the key.

| Program | Where it runs | What it may do |
|---|---|---|
| The site | covex.studio | Edit SilverScript, ask for a compile, draw the page, ask the wallet to sign. |
| The API | `api.covex.studio` | Run the pinned compiler, store the page, index coins, return an unsigned funding transaction and its sighash. |
| The wallet | wallet.covex.studio, or the extension | Hold the vault. Rebuild the transaction. Sign after a person approves that transaction. |
| A Kaspa node | Mainnet | Run the redeem script. Accept the transaction or reject it. |

The site and the wallet are different origins. The browser will not let one read the other's storage. A message carries the origin the browser sets. The page cannot write that field.

### Compile

Build is `frontend/src/pages/Sandbox.jsx`. The source is SilverScript. `backend/src/compiler.rs` writes it to a file and runs `silverc`.

Conformance pins that binary at sha256 `1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f`. On the host it is `/usr/local/bin/silverc`, or the path in `SILVERC_PATH`. When `SILVERC_PATH` is set, `compiler.rs` uses that path and does not search `PATH`. When it is unset, the service falls through to `silverc` on `PATH`. The compile route does not re-hash the binary on each request. [conformance/README.md](conformance/README.md) stops if the hash differs.

What comes back is the redeem script, the ABI, and diagnostics with a line and a column. `frontend/src/lib/compileErrors.js` turns each diagnostic into the line and column the editor marks. The API does not sign. A compiled script is not a coin yet.

The service accepts the network value `mainnet` and refuses every other value.

### Fund

`POST /covenant/p2sh/prepare-deploy` (`prepare_deploy_handler` in `backend/src/covenant_builder.rs`) builds the unsigned transaction that creates the P2SH output, and the sighash over it. The handler takes no key. It returns the transaction, so the wallet hashes the transaction rather than a digest the page composed.

The server keeps that prepared session for 10 minutes. After that it is gone, and the wallet asks again.

Mainnet funding requires `COVEX_MAINNET_COVENANTS_ENABLED`. A kind with no tested mainnet spend is refused. The kinds in the shape table above are the ones this builder emits for that path.

`frontend/src/wallet/core/covenantDeploy.js` will not leave change below 3,000,000 sompi as its own output. That dust is folded into the fee.

### Publish the page

Studio stores the page: the text, the sections, and, once the coin exists, its address. Publishing the page is `covex.page.signMessage` over a challenge the server issued. That signature shows the deploying key is the key publishing the page. It does not move the coin.

The spend is a later signature, over the transaction that moves the coin. The page can describe the transaction. The wallet rebuilds it. The 16 fields of that hash are in [Covex-Wallet](https://github.com/CovexStudio/Covex-Wallet#what-gets-signed).

```mermaid
sequenceDiagram
  autonumber
  actor C as Creator
  participant S as covex.studio
  participant A as Covex API
  participant W as Covex Wallet
  participant K as Kaspa node
  C->>S: Write SilverScript in Build
  S->>A: POST /compile on the pinned silverc
  A-->>S: Redeem script, ABI, diagnostics
  C->>S: Run each entry on the test bench
  S->>A: POST /covenant/p2sh/prepare-deploy
  A-->>S: Unsigned funding transaction
  S->>W: Ask for a signature
  W->>W: Rebuild the transaction, show it, person approves
  W-->>S: Signed transaction
  S->>A: POST /covenant/p2sh/submit-deploy
  A->>K: Hand the signed transaction to the node
  C->>S: Build the interface, pages, cover and card in Studio
  S->>A: POST /platform/digest, then GET /platform/challenge
  A-->>S: Digest and a one time challenge
  S->>W: signMessage over the challenge
  W-->>S: Signature. No coin moves.
  S->>A: POST /platform/projects with the signed record
  S->>A: Upload the interface files, cover and card code
  A-->>S: Event at /studio/c/ and its covenant id
```

A covenant made elsewhere enters at the claim section of Build (`/sandbox#claim`) and continues in Studio from the same state as one compiled and funded there. Studio is the workspace at `/studio/w/<covenant id>` (`frontend/src/pages/studio-ide/`). The publish client is `deployEvent` and `publishProject` in `frontend/src/lib/platform/api.js`. The signed record declares the interface entry and the size and sha256 of each file, and the files are uploaded after the record is accepted.

Covex assigns the address of the event. The event is listed on Explore by tier and by the KAS its covenant holds, and only while the covenant holds KAS. A creator does not choose where the event appears.

### Details on every event page

Every event page carries the same Details panel, written by Covex from the event record and the chain, in `frontend/src/components/details/EventDetails.jsx`. It shows each contract's SilverScript source with copy and download, the constructor values, the script hash, code hash, address, source sha256 and compiler sha256, how the result is settled, the steps anyone can run, the signed data the event trusts, the creator fee vault, and the root coins.

Two checks run in the visitor's browser. **Compile it again now** sends the shown source and constructor values to the pinned compiler and compares the resulting lock with `aa 20 <script hash> 87` from the record. Each root coin is read from the public Kaspa API and its output script is compared with the lock the event expects.

### Placement tiers

A paid tier is paid in KAS and lasts for a validity period, then lapses. `GET /api/paid-status?address=<address>` reports `validity_secs`. The live service answers 2,592,000 seconds, which is 30 days. `GET /api/tiers` lists the tiers and their prices. On 15 December 2026 it listed Explorer at 0 KAS, Builder at 50 KAS, PRO at 100 KAS and MAX at 250 KAS. A tier payment may come from any Kaspa wallet. Building, signing and spending a covenant go through Covex Wallet.

### Ask the wallet

Hosted signing uses `postMessage`. The marker is `covexHosted`, version 1, in `frontend/src/wallet/hosted/protocol.js`.

| Kind | Direction | Meaning |
|---|---|---|
| `hello` | Site to wallet | Sent until the wallet answers. |
| `ready` | Wallet to site | Once, to the origin on that hello. |
| `request` | Site to wallet | One call. |
| `response` | Wallet to site | The result. |
| `event` | Wallet to site | Accounts or network changed. |

No message uses a wildcard target. An empty allowlist refuses every origin. Forgetting to pass the list fails closed.

The extension envelope is `{ covex: 1, type, id, payload }` in `frontend/src/wallet/ext/messages.js`. A page may send only `covex.page.*`. Unlock, import, and reveal are `covex.popup.*`, and the worker takes those only from the extension's own origin. The page types, and what each one returns, are in [Covex-Wallet](https://github.com/CovexStudio/Covex-Wallet#what-a-page-is-allowed-to-send).

`signPskt` carries `txJsonString`. It does not carry a digest. A signature approval waits up to 120 seconds. A connect waits up to 10 minutes. The request times out at 130 seconds in `frontend/src/wallet/hosted/hostedProvider.js`.

If the site cannot be reached, [covex-recovery](https://github.com/CovexStudio/covex-recovery) builds the satisfier in the browser from the script and from the key or the preimage you already have.

### Index

Explore lists coins the indexer has read from mainnet. `amount_kaspa` is the value when the coin was first indexed. `current_balance_kas` is a later reading, and it stays null until a check has been made. The public Kaspa API can answer the same address.

The indexer records what a node already accepted. It does not accept the spend.

### Where the steps are

| Step | File |
|---|---|
| Editor | `frontend/src/pages/Sandbox.jsx` |
| Compiler and the pin | `backend/src/compiler.rs` |
| Redeem scripts | `backend/src/covenant_builder.rs` |
| Opcode names | `backend/src/disassembler.rs` |
| The same bytes in the browser | `frontend/src/lib/redeemer/covenantRedeemer.js` |
| Sighash | `frontend/src/lib/redeemer/spendSighash.js` |
| Unsigned funding transaction | `prepare_deploy_handler` in `backend/src/covenant_builder.rs` |
| Deploy assembly | `frontend/src/wallet/core/covenantDeploy.js` |
| Hosted messages | `frontend/src/wallet/hosted/protocol.js` |
| Extension messages | `frontend/src/wallet/ext/messages.js` |
| Vault | `frontend/src/wallet/core/keyring.js` |
| Studio workspace | `frontend/src/pages/studio-ide/` |
| Publish client | `frontend/src/lib/platform/api.js` |
| Details panel | `frontend/src/components/details/EventDetails.jsx` |
| A check you start by hand, against a node you run | `covenant/` |

## Three repositories

```mermaid
flowchart TB
  C["CovexStudio/Covex<br/>site, Studio, API, wallet source, recovery builder"]
  W["CovexStudio/Covex-Wallet<br/>the wallet slice, same paths"]
  R["CovexStudio/covex-recovery<br/>the built recovery file"]
  C -->|"wallet/ and frontend/src/wallet/"| W
  C -->|"frontend/tools/cold-recovery/ builds"| R
  C -.->|"public source of"| S1["covex.studio"]
  W -.->|"public source of"| S2["wallet.covex.studio"]
  R -.->|"GitHub Pages"| S3["covexstudio.github.io/covex-recovery"]
```

| Repository | What it is | Open it |
|---|---|---|
| [Covex](https://github.com/CovexStudio/Covex) | Studio, indexer, compiler route, and the site. | [covex.studio](https://covex.studio) |
| [Covex-Wallet](https://github.com/CovexStudio/Covex-Wallet) | Hosted wallet, browser extension, and the library they sign with. | [wallet.covex.studio](https://wallet.covex.studio) |
| [covex-recovery](https://github.com/CovexStudio/covex-recovery) | The file you keep when the site cannot be reached. | Save the HTML |

This repository is the product. The wallet and the recovery file are also published on their own, so each can be read without the rest.

## Layout

| Path | What lives there |
|---|---|
| `frontend/` | The site. React, Vite, Build, Studio, Explore, and the wallet library at `frontend/src/wallet`. |
| `backend/` | The Rust indexer and API. Compile, catalog, covenant records, Postgres. No signing key. This is the source of the running API: all 184 of its routes, Studio publishing (`/platform/`) and `/covenant/broadcast` included. See [backend/README.md](backend/README.md). |
| `wallet/` | Hosted wallet (`web/`) and browser extension (`extension/`). The same files as `wallet/` in [Covex-Wallet](https://github.com/CovexStudio/Covex-Wallet). |
| `covenant/` | Checks used when standing a covenant up on a node you run. |
| `conformance/` | Checks that a build still matches what the site claims. |
| `docs/` | Handbook, restore steps, operator runbook, developer guide. |
| `deploy/` | Nginx samples, install scripts, and how to stand a host up. |
| `scripts/` | Generators and publish checks. |
| `shared/` | Config the programs agree on. |
| `ops/`, `tests/`, `tools/` | Helpers, cross-cutting tests, and small utilities. |

Each of those directories has its own `README.md`.

The long runbook is [docs/HANDBOOK.md](docs/HANDBOOK.md). Rebuilding a machine from this tree is [docs/RESTORE-FROM-GITHUB.md](docs/RESTORE-FROM-GITHUB.md).

## Run it locally

```bash
git clone https://github.com/CovexStudio/Covex.git
cd Covex/frontend
npm ci
npm test
npm run build
npm run build:webwallet
npm run build:extension
```

```mermaid
flowchart LR
  ci["npm ci"] --> pre["prebuild<br/>release, atlas data, sandbox check,<br/>cold recovery builder"]
  pre --> spec["gen-covenant-spec"] --> vite["vite build<br/>frontend/dist/"]
  ci --> ww["build:webwallet<br/>wallet/web/dist/"]
  ci --> ext["build:extension<br/>wallet/extension/dist/"]
  pre --> cold["frontend/public/tools/cold-recovery/<br/>covex-cold-recovery.html"]
  cold --> chk["check:cold-tool<br/>check:cold-tool-satisfier<br/>check:cold-tool-wasm-glue"]
```

`npm run build` runs `prebuild` first. That step builds the cold recovery file into `frontend/public/tools/cold-recovery/`. Built from this tree it is byte for byte the published file, sha256 `d95fbbfcf47ab0973dc6dfffbf48d690bd6c14cac286e93ec051223092bf6ceb`, which you can also download from [covex-recovery](https://github.com/CovexStudio/covex-recovery). The file is gitignored here. Three checks read the built file: `npm run check:cold-tool`, `npm run check:cold-tool-satisfier` and `npm run check:cold-tool-wasm-glue`.

The KCC-20 compiler test runs only where the pinned compiler is present at `/usr/local/bin/silverc` or at `COVEX_SILVERC`. Without it that one test is skipped.

The backend is Rust. From `backend/`:

```bash
cargo build --locked
cargo test --locked
```

Database tests need `DATABASE_URL` pointing at a Postgres you run. Compiler tests need `silverc`. A few tests read fixtures that are not in this repository and compile only with `RUSTFLAGS="--cfg covex_private_sources"`. Copy `.env.example` to `.env` and point `KASPA_WRPC_URL` at a mainnet node you run. The example file has names, not production passwords. The service refuses any network value other than mainnet.

## License

[MIT](LICENSE). Copyright 2026 Covex Studio.
