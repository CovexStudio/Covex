# Nine Studio exercises with no funds

**Never fund these examples.** Keep every participant key blank. Each JSON file imports as a public rule project in [Logic Studio](https://covex.studio/design?view=test). These are simulation exercises. They do not open a website designer. The scripts use sample data, disposable signers or intentionally public witnesses. Some allow anyone to spend. No example needs a wallet, identity, node or oracle connection.

## First exercise

1. Save [01-savings.json](01-savings.json) as a file. Open the rule editor at `/design?view=test` in a fresh tab. The files specify `mainnet` so the project importer can check the network. A different network should reject the file. Stay in simulation.
2. Select **Import** and choose the file. On a narrow screen, open **File** first. Check the project name **Time-locked savings**.
3. In **Test → Compare cases**, keep the sample signer Alice. Select **Run 1 case**. The report should show **Accepted** at lock time `700000000`. Check **Script and witness order** for the exact redeem script and P2SH lock of this session.
4. Select **Duplicate**. Set **Lock time** to `699999999` in the copy, then set **Expected result** to **Reject**. Run both cases. The earlier spend should be rejected. A rejected input remains locked in this attempt.
5. In **Logic**, change the withdrawal threshold and return to **Test**. Try **Add boundaries**. Changes to the program reset previous verdicts. For a raw project use **Code** and the **Encoded test bytes** fields in the order shown below. Authorize sending only these public samples to the reference engine. Never enter private data.
6. Rename your project, choose **Export**, then import the downloaded file in another tab. Compare the rules or raw bytes and repeat the exercise. Exports omit the test signers and witness values. Signer-dependent locks change when you start a fresh test session. Record your test inputs separately.

The website sends simulation bytes to its configured engine. The local browser test below intercepts every request and uses the CLI instead. A successful verdict means the program accepted this populated input. Chain time, UTXO availability, relay fees, storage mass, network admission and settlement are outside these tests.

## Choose a condition

The comparison uses a synthetic input of `100000000` sompi (1 KAS). Amounts in the table are sompi. Lock time and sequence are transaction fields. The absolute examples use DAA scores. The reference replay checks the field inequalities without advancing a chain clock. **Reset case** restores sample inputs. For several paths, use **Spending path** or **Add all paths**.

| Project | Try an accepted case | Change one thing for rejection | Risk and recovery |
|---|---|---|---|
| [01 · Savings](01-savings.json) | Alice at lock time `700000000` | Set lock time to `699999999` | Alice must still authorize after the threshold. No alternate signer or destination restriction. |
| [02 · Vault](02-vault.json) | Alice and Casey, or any two of Alice, Bob and Casey | Select only Casey | Dana alone can take the recovery path at `700000000`. Losing the quorum and Dana would remove both routes. |
| [03 · Escrow](03-escrow.json) | Alice and the built-in public sample preimage | Choose **Supply wrong preimage** | Dana can recover at `700000000`. The sample is public. The claim path remains possible after the threshold. |
| [04 · Restricted payment](04-restricted.json) | Alice authorizes exactly one output to Bob of `99000000` | Choose **Change destination** or lower the value by one | The script fixes the destination and amount. No alternate recipient or recovery path. |
| [05 · Successor](05-successor.json) | Alice sends `99000000` to the committed next lock | Redirect the output | Preserve [05b](05b-next-state.json) with 05. A lock hash alone cannot recover the next script. See the linked replay below. |
| [06 · Message or fallback](06-fallback.json) | Leave both witness slots empty, set lock time `700000000` | Lower lock time by one | The empty selector takes the fallback. Anyone can use it after the threshold. The evidence branch is a signature exercise only. |
| [07 · Combined release](07-combination.json) | Alice and Casey, sequence `36000`, Bob receives `99000000` | Set sequence `35999` or remove a signer | Dana can recover at `700000000`. Bob and the amount are enforced only on the release path. |
| [08 · External bytes](08-raw.json) | Enter hex `16`, `14` in that order. The integers add to 42 | Change the second to `13` | No signer or fallback. Any valid pair suffices. Preserve the exact raw bytes and order. |
| [09 · Offline recovery](09-offline.json) | Enter the public hex preimage `c0ffee` | Change it to `c0ffef` | No signer or alternate path. Anyone with this public value can spend. See the independent replay below. |

### Two successive spends

In **05**, the sole output must match the P2SH lock of the exact **05b** bytes. To inspect the second condition separately, import 05b and use **Test → Transaction**. Set **Amount in sompi** to `99000000` and the single **Value in sompi** to `98000000`. Run the transaction with public samples only. Reducing either value by one fails its equality check. This script checks input zero and the only output's value. It leaves the recipient and signer unrestricted.

The linked CLI case executes the signed first spend, computes its ID with Kaspa WASM, then uses that ID, output index zero, amount and matching P2SH lock in a second native replay. It checks wrong amounts and rejects substituted script bytes before replay. Separate rule imports do not carry the previous transaction into a new project. This is a fixed two-state exercise without mempool, confirmation or reorganization handling.

### What the message exercise proves

In **06**, the stack order is signature then selector. With a true selector, `OpCheckSigFromStack` checks a Schnorr signature over SHA-256 of the UTF-8 phrase `Covex local message exercise v1`. The exported script embeds a disposable public identity with no saved signing key. The CLI uses a separate in-memory copy with a fresh test identity to exercise a valid signature. It checks rejection under the original identity and after a digest change. The exact distributed script accepts the delayed fallback and rejects missing evidence on the signature branch.

The phrase has no event ID, observation, outcome, finality or oracle identity. This exercise cannot settle an event. No attestation is created, requested or trusted. A generic verified-event block remains outside this pack.

## Reproduce the results locally

From the repository root, use Python 3, Node 22.22.0, npm and the Rust toolchain for the pinned engine. Installation may download build dependencies. Run the following with the standard Cargo target directory or point `COVEX_TOCCATA_EXEC` to the absolute path of your own build.

```sh
(cd frontend && npm ci)
cargo build --locked --manifest-path backend/toccata-engine/Cargo.toml --bin toccata-exec
export COVEX_TOCCATA_EXEC="$PWD/backend/toccata-engine/target/debug/toccata-exec"
node scripts/scenarios/run.mjs
python3 scripts/scenarios/offline.py
```

For the optional browser run, install the Playwright browsers and their operating system prerequisites. Use `--browser` alone for Chromium, or select the three engines explicitly.

```sh
(cd frontend && npx --no-install playwright install chromium firefox webkit)
STUDIO_BROWSERS=chromium,firefox,webkit node scripts/scenarios/run.mjs --browser
```

The exercise uses [the locked reference engine](../../backend/toccata-engine/Cargo.lock) with Rusty Kaspa v2.0.1 (`cfafeb4c093f`), covenants enabled, synthetic v0 P2SH inputs and `@onekeyfe/kaspa-wasm` 1.0.2. The CLI checks 57 native decisions across nine cases, including all generated paths. The optional local browser run checks each primary file through import, an accepted and a rejected replay, export, re-import validation and horizontal overflow at 390 and 1440 CSS pixels. That gives 108 browser decisions across three engines. The test uses a loopback development server and an intercepted simulation endpoint. It does not exercise production routing, physical devices or a deployed node.

## Recover and check without Studio

Keep these ten JSON files and [offline.py](../../scripts/scenarios/offline.py) in their repository-relative locations. Run `python3 scripts/scenarios/offline.py` with Python alone to verify the ten v1 checksums, successor link, raw 09 program and correct and incorrect public inputs. Set `COVEX_TOCCATA_EXEC` as above for native witness execution too. The script prints which checks ran. A checksum detects accidental edits. Verify your source independently before trusting a project.

For 09, assemble `OpSHA256`, a 32-byte push of the SHA-256 digest of the three preimage bytes, then `OpEqual`. The version-zero P2SH locking script is `OpBlake2b`, a 32-byte push of BLAKE2b-256 of the redeem bytes, then `OpEqual`. Push the preimage first and the full redeem script last. The independent Python check prints both scripts for comparison. No wallet or browser is needed.

For the other examples, keep each JSON file and the matching row above. The full runner passes its temporary **public** identities to the Python assembler, which independently reconstructs all ten scripts and locks for comparison. Replaying a blank-key draft later uses different signer identities. A draft cannot recover a previously funded lock or replace a cold signer. No production recovery, real funds or live signatures are tested.
