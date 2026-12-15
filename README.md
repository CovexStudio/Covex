<p align="center">
  <picture>
    <source media="(max-width: 720px)" srcset="assets/readme/hero-narrow.png">
    <img src="assets/readme/hero.png" alt="Covex. The script is the rule." width="1050">
  </picture>
</p>

<p align="center">The script is the rule.</p>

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
    <img src="assets/readme/path.png" alt="Write SilverScript in the browser. Compile with the pinned silverc. Lock the output as aa 20, the blake2b of the redeem script, 87. Sign on the device: 41, the 64-byte signature, 01, then the redeem script. The node runs that script." width="1050">
  </picture>
</p>

Covex holds no signing key. The page offers only what the script allows. If this site is down, the recovery file still builds the spend.

Kaspa is proof of work, ten blocks a second since 5 May 2025, and covenant script has been valid since Toccata on 30 June 2026. The papers are on [What is Kaspa](https://covex.studio/kaspa).

<p align="center">
  <picture>
    <source media="(max-width: 720px)" srcset="assets/readme/opcodes-narrow.png">
    <img src="assets/readme/opcodes.png" alt="The opcode bytes a spend uses, from 0x00 OpFalse through 0xb1 OpCheckSequenceVerify, and what each byte does." width="1050">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(max-width: 720px)" srcset="assets/readme/shapes-narrow.png">
    <img src="assets/readme/shapes.png" alt="Redeem script bytes. P2SH output aa 20 hash 87. Singlesig, hashlock, timelock, relative timelock, deadman, and a hash arm with a refund arm." width="1050">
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

The compiler pin is sha256 `1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f`. The check lives in [conformance/README.md](conformance/README.md).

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

## From a script to a coin

Four programs do this. None of them holds the key.

| Program | Where it runs | What it is allowed to do |
|---|---|---|
| The site | covex.studio, in the browser | Edit SilverScript, ask the API to compile it, draw the page, ask the wallet to sign. |
| The API | The Rust service behind `api.covex.studio` | Compile with the pinned `silverc`, store the page, index coins, build an unsigned funding transaction and its sighash. |
| The wallet | wallet.covex.studio, or the extension | Hold the vault. Rebuild the transaction. Sign, after a person approves that exact transaction. |
| A Kaspa node | Any node on mainnet | Run the redeem script. Accept or reject the transaction. |

The browser will not let the site read storage that belongs to the wallet. They are different origins. A message from the site carries the origin the browser sets, which the page cannot forge.

### Compile

Build is the editor. The source is SilverScript. The API writes it to a file and runs the pinned compiler.

The pin is sha256 `1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f`. On the host that is `/usr/local/bin/silverc`, or whatever `SILVERC_PATH` names. `backend/src/compiler.rs` refuses to fall through to some other `silverc` on `PATH`. A different binary would compile against a different language and the site would not say so.

The compiler returns the redeem script, the ABI, and the errors with a line and a column. `frontend/src/lib/compileErrors.js` turns that diagnostic into the line the editor marks. The API does not sign the result, and a compiled script is not yet a coin. Funding is a separate transaction the wallet builds.

The service accepts `mainnet` and refuses every other network value.

### The funding transaction

`POST /covenant/p2sh/prepare-deploy` in `backend/src/covenant_builder.rs` builds the unsigned transaction that pays the P2SH output, and the sighash the deployer must sign. The handler does not take a key. It returns the unsigned transaction, so the wallet can rebuild it rather than trust a digest.

The prepared session lasts 10 minutes. After that the server forgets it and the wallet must ask again.

Mainnet funding stays behind `COVEX_MAINNET_COVENANTS_ENABLED`. A kind with no tested spend on mainnet is refused, so a person cannot lock coins into a script the wallet cannot later satisfy. The deterministic kinds the builder emits are the ones in the shape table above.

Change below the node's dust floor is not left as its own output. `frontend/src/wallet/core/covenantDeploy.js` folds it. The dust floor in that file is 3,000,000 sompi.

### The page

Studio stores the page for that script: the text, the sections, the address of the coin once it exists. Publishing the page is one signature. The site asks the wallet for `covex.page.signMessage` over a challenge the server issued. That signature proves the key that deployed the coin is the key publishing the page. It does not spend the coin.

The spend is a second, later signature, over the transaction that moves the coin. The page can describe that transaction. The wallet rebuilds it before it signs.

### What the site may ask the wallet

The hosted wallet speaks `postMessage`. The marker is `covexHosted`, version 1, in `frontend/src/wallet/hosted/protocol.js`.

| Kind | Direction | Meaning |
|---|---|---|
| `hello` | Site to wallet | Polled until the wallet is listening. |
| `ready` | Wallet to site | Sent once, to the origin the browser put on that hello. |
| `request` | Site to wallet | One call. |
| `response` | Wallet to site | The result of that call. |
| `event` | Wallet to site | Accounts or network changed. |

No message in that protocol is sent with a wildcard target. The wallet answers the origin on the hello it actually received. An empty allowlist refuses every origin. A caller that forgets the list fails closed.

The extension uses a different envelope, the same version number, in `frontend/src/wallet/ext/messages.js`: `{ covex, type, id, payload }`. A page can send only the `covex.page.*` types. Unlock, import, and reveal stay on `covex.popup.*`, and the worker accepts those only from the extension's own origin.

| Page type | What it asks |
|---|---|
| `covex.page.requestAccounts` | Connect. Shown on the wallet. Nothing is shared before approval. |
| `covex.page.getAccounts` | The accounts already approved for this origin. |
| `covex.page.disconnect` | Revoke this origin. The payload is empty. The wallet uses the origin the browser reported. |
| `covex.page.getNetwork` | The network the wallet is on. |
| `covex.page.getBalance` | The balance of the connected account. |
| `covex.page.getPublicKey` | The x-only key. A version-0 Kaspa address is that key, encoded. |
| `covex.page.getReceiveAddress` | The next receive address. |
| `covex.page.signMessage` | Sign the challenge that publishes a page. |
| `covex.page.signPskt` | Sign a transaction. The wallet parses `txJsonString` and rebuilds the sighash. |
| `covex.page.sendKaspa` | Send KAS. |
| `covex.page.sendKaspaWithNote` | Send KAS and write a short note into the payload. A wallet that does not know this type refuses it, so a note is never dropped in silence. |
| `covex.page.cancelRequest` | Drop an in-flight approval. Cancellation is bound to the caller's real origin. |

`signPskt` does not accept a digest. The fields the wallet hashes are listed in the wallet repository, in the same order `frontend/src/lib/redeemer/spendSighash.js` writes them. For a P2SH coin, the previous script in that hash is the 35-byte lock, `aa 20 <blake2b256 of the redeem> 87`, not the redeem script.

Approval of a signature waits up to 120 seconds. A connect waits up to 10 minutes. The request itself times out at 130 seconds in `hostedProvider.js`.

### The index

Explore is the list of coins the indexer has read. `amount_kaspa` on a row is the value at the time the coin was first indexed. It is not the live balance. `current_balance_kas` is the later reading, and it stays null until something has checked. Anyone can check a covenant address at the public Kaspa API.

The indexer does not decide a spend. A Kaspa node already did, or has not.

### A spend

The signature script is the satisfier, then the redeem script. The satisfier pushes what the script will consume, in the order the script consumes it.

A Schnorr signature on the wire is 66 bytes: `41`, the 64-byte signature, `01`. `41` is OpData65. `01` is SIG_HASH_ALL. The 65 bytes that land on the stack are the signature plus that type byte. Covenant spends from this builder use Schnorr, `0xac`. `0xab` is OpCheckSigECDSA and is not what these spends push.

The sig-op count declared on the input has to equal the count over the whole redeem script, both arms of an If included. OpCheckMultiSig counts as one per listed key, in every arm. Low or high, the node rejects the spend.

`b0` and `b1` pop the lock they check. A drop after either one drops the signature instead, and the spend fails. The shapes in the table do not put a drop there.

The consensus element limit since Toccata is 1,000,000. `SCRIPT_ELEMENT_LIMIT` in `frontend/src/lib/genesisCovenant.js` is that number. Two older builders still refuse a redeem longer than 520 bytes. Those builders are not the consensus limit.

`0xca` is not named, and the engine rejects it. `0xff` is OpInvalidOpCode.

If covex.studio cannot be reached, the recovery file builds the same satisfier in the browser. It will not invent a signature the script demands from a key you do not hold.

### Where that code lives

| Step | File |
|---|---|
| Editor | `frontend/src/pages/Sandbox.jsx` |
| Compiler spawn and the pin | `backend/src/compiler.rs` |
| Redeem scripts the builder emits | `backend/src/covenant_builder.rs` |
| Opcode names | `backend/src/disassembler.rs` |
| The same bytes in the browser | `frontend/src/lib/redeemer/covenantRedeemer.js` |
| Sighash | `frontend/src/lib/redeemer/spendSighash.js` |
| Unsigned funding transaction | `prepare_deploy_handler` in `backend/src/covenant_builder.rs` |
| Deploy assembly in the wallet | `frontend/src/wallet/core/covenantDeploy.js` |
| Hosted message contract | `frontend/src/wallet/hosted/protocol.js` |
| Extension message contract | `frontend/src/wallet/ext/messages.js` |
| Vault | `frontend/src/wallet/core/keyring.js` |
| Checks you run by hand against a node | `covenant/` |

## Three repositories

| Repository | What it is | Open it |
|---|---|---|
| [Covex](https://github.com/CovexStudio/Covex) | Studio, indexer, compiler route, and the site. | [covex.studio](https://covex.studio) |
| [Covex-Wallet](https://github.com/CovexStudio/Covex-Wallet) | Hosted wallet, browser extension, and the library they sign with. | [wallet.covex.studio](https://wallet.covex.studio) |
| [covex-recovery](https://github.com/CovexStudio/covex-recovery) | The file you keep when the site cannot be reached. | Save the HTML |

This repository is the product. The wallet and the recovery file are also published on their own, so each can be read without the rest.

## How it runs

The path above is the product. Build compiles. Studio stores the page. Explore lists coins the indexer has read. The wallet signs on its own origin. A Kaspa node runs the script.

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
| `scripts/` | Generators and publish checks. |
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
