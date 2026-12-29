# Bring an external Kaspa project to Covex

[Open Build](https://covex.studio/build)&emsp;[Spend an existing output](https://covex.studio/build?mode=spend)&emsp;[Spend guide](spend.md)&emsp;[Public record schema](spend.schema.json)&emsp;[Co-sign](cosign.md)

Use **Build → Import** for a new program. Compile the exact source and public constructor values. Test each intended path and at least one failure. Review the final script and outputs before approving any funding. Studio opens after the node accepts funding and the output is identified. Design and publication are separate steps.

For an existing lock, start with **Build → Spend**. Keep the original program, an independent record of the coin and its spending requirements. Importing public information alone cannot authorize spending or prove a coin is still available.

To inspect public outputs by address or covenant ID, use the [local Kaspa inventory guide](native-inventory.md). A lookup cannot establish ownership or spending rights.

## Choose a format

| Goal | Format and reader |
| --- | --- |
| Edit a program | [Source v1](source-projects.md) contains one buffer, its language, network and digest. [Schema](../frontend/public/examples/source-v1.schema.json)&emsp;[Example](../frontend/public/examples/arithmetic.source.json). Plain `.sil`, `.arg`, `.argent`, `.asm` and `.hex` work for individual files. |
| Inspect or reconstruct a funded script | [Spend v1](spend.schema.json) records the exact redeem bytes, optional compiled artifact, public ABI, arguments, state and coin reference. [Reader and writer](../frontend/src/lib/spendPackage.js) |
| Keep editable participant rules | [Public Logic project v1](logic-studio.md) retains the typed rules and a reproducible script commitment. Keep its original JSON for offline recovery. |
| Collect approvals for a transaction | [Co-sign v1](cosign.md) carries the exact unsigned transaction and signing slots. The [wallet signing request](wallet-signing.md) uses `signPskt`. Share requests and replies privately with the intended participants. |

A Co-sign file uses `covex_partial: 1`, the spend ID, the canonical `unsigned` string and a `sigs` map. [The codec](../frontend/src/lib/platform/partialSpend.js) checks the commitment. Preserve that original string. Do not copy slot data into a public spend record. A wallet request uses `txJsonString` and `options.signInputs`. Arbitrary standard PSKT file conversion is unsupported. The [Co-sign guide](cosign.md) explains the version 1 compute budget and binding limitations.

## Copyable specification for an external editor or assistant

Only share public requirements. Keep unpublished work, wallet information, credentials and actual spending inputs out of external services.

```text
Write a Kaspa covenant as one UTF-8 SilverScript, Argent or raw script file.
Identify the compiler and exact version, network and public constructor inputs.
List each branch, ordered argument types, required signers, time conditions,
output restrictions, state transitions, fees and external dependencies.
Provide one synthetic success and one rejecting case per branch.
Explain which conditions need off-chain evidence and how to recover.
Leave unsupported features and unknown values explicit. Do not invent IDs.
Do not request private keys, preimages, wallet access or live transactions.
Provide code for local review. Do not sign, submit, fund or publish.
For an existing mainnet output use covex.spend.v1 only with verified public
redeem bytes in lowercase hex. Include txid and the zero-based index together.
Quote integer sompi. Omit unknown fields. Keep witness values separate.
```

Check generated code in the pinned compiler. Inspect the script independently. Compiler success alone cannot establish that the node, relay policy or wallet supports a particular spend.

## Public spend record

This intentionally unrestricted example adds two and three and checks the result. **Never fund it.** Anyone can satisfy it. Save the JSON locally to test the parser without a wallet, chain lookup or invented outpoint.

```json
{
  "format": "covex.spend.v1",
  "network": "mainnet",
  "redeem_hex": "5253935587",
  "script_hex": "5253935587",
  "script_public_key": "aa206411b99b89fbb5e97d1d6319f86561bc55856d02545548962fff82c7384c3c9887",
  "language": "script",
  "source": "OP_2 OP_3 OP_ADD OP_5 OP_EQUAL",
  "conditions": ["Unrestricted arithmetic example. Anyone can spend. Never fund."],
  "dependencies": [],
  "software": { "reader": "covex.spend.v1" }
}
```

Use UTF-8 JSON up to 512 KiB. Only `format`, `network` and `redeem_hex` are required. The v1 reader accepts mainnet. For test fixtures use synthetic data with networking disabled. The network label selects a format and cannot establish acceptance.

| Optional fields | How to check them |
| --- | --- |
| `txid`, `index`, `sompi` | Use the current outpoint together, 64 lowercase hex characters and an integer from 0 to 4294967295. Record a positive decimal amount in sompi as a string. Compare every field with a trusted node. |
| `funding_txid`, `covenant_id` | Keep the original funding reference separate from the current outpoint. Omit an unknown binding. Use JSON `null` only for an independently verified unbound coin. Save each successor separately. |
| `script_public_key`, `script_hex` | The reader derives the 35-byte P2SH output lock without the script version. A supplied lock must match. The compiled script must equal the exact redeem bytes. Retain the original program separately if a transition changed the bytes. |
| `language`, `source`, `compiler_version` | Use `script`, `silverscript` or `argent`. Source requires the language. Raw source must assemble to the saved bytes. Recompile higher-level source separately with the saved version and inputs. |
| `abi`, `constructor_args`, `state` | Save the public ABI object or array, ordered public constructor values and public state object. Verify them against independently reproduced artifacts. The reader does not infer a signer or executed branch from these fields. |
| `conditions`, `dependencies`, `software` | List the spending paths and external dependencies as arrays of public descriptions. Record verified tool names and versions in a string-valued object. Document oracle assumptions, deadlines and any secondary signatures. Import never loads external resources. |

The schema checks structure. The reader also checks byte limits, instruction boundaries, duplicate JSON keys, exact integer spelling and supplied commitments. Use at most 10,000 redeem bytes and 100,000 UTF-8 source bytes. Quote integers beyond the safe JavaScript range. No witness, signature, private key or unlocking field belongs here. The reader rejects known private markers. It cannot distinguish an arbitrary secret from ordinary bytes in source, comments or public values. Review each field before saving or sharing it. A package has no creator authentication.

## Verify the lock without the site

Use Node.js 22 from `frontend/` with the dependencies installed by `npm ci`. This example runs the pinned Kaspa WebAssembly binding locally. For the arithmetic sample, version must be zero and the script must match the JSON above.

```js
import { readFileSync } from 'node:fs'
import { initSync, payToScriptHashScript } from './node_modules/@onekeyfe/kaspa-wasm/kaspa.js'

initSync({ module: readFileSync('./node_modules/@onekeyfe/kaspa-wasm/kaspa_bg.wasm.bin') })
const lock = payToScriptHashScript('5253935587')
console.log(lock.version, lock.script)
lock.free()
```

A second check uses the pinned hashing library with 32-byte BLAKE2b output.

```js
import { blake2b } from '@noble/hashes/blake2b'
import { bytesToHex, hexToBytes } from '@noble/hashes/utils'

const hash = blake2b(hexToBytes('5253935587'), { dkLen: 32 })
console.log('aa20' + bytesToHex(hash) + '87')
```

For your own record, compare the computed lock, version, current unspent outpoint, network, exact amount and binding with independent chain data. Check maturity and the actual successor outputs. A matching commitment alone cannot establish that a witness exists or that the transaction will relay. Confirm the recipient, change, fees and signing coverage in the wallet. Resolve an uncertain submission before retrying.

## Historical and offline recovery

A complete public Logic v1 project is verified and recompiled. Its original project file remains necessary for the offline Logic tool. Drafts and inspection-only projects cannot establish a supported spending path.

A mainnet v2 recovery kit can supply its public script, hash, address and transaction reference. A bare transaction ID gives no output index. A compatible flat public kit provides `kind`, `network`, `redeem_script_hex` and `funding` with `transactionId`, `index` and decimal-string `amount`. Only public identity fields are transferred. Retain all original files.

Keep secret-bearing kits, revealed answers and signed transactions offline. The public reader refuses private deployment records. Use the [original signer and companion](https://github.com/CovexStudio/covex-recovery#save-and-verify) only for their supported paths.

If the service is unavailable, use the [20261227-r2 offline tools](https://github.com/CovexStudio/covex-recovery/blob/c07c8905e038e575dabe00680ca666242cb6e269/docs/offline-kit.md) with the original Logic or [Co-sign](partial-recovery.md) file. Check the ZIP and both readers against the [dated checksums](https://github.com/CovexStudio/covex-recovery/blob/c07c8905e038e575dabe00680ca666242cb6e269/releases/20261227-r2/SHA256SUMS) from a source you trust independently. Earlier readers may reject transactions with a fee input between contract inputs or a public payload. These tools do not open Spend v1 directly. Keep separate access to the authorized signers, required preimages and oracle evidence. They cannot recreate missing approvals, bypass conditions, discover live outputs or broadcast.

The [offline regression](../frontend/src/lib/spendPackage.test.js) converts a public Logic vault, checks its commitment, rejects a missing approval and assembles the supported transaction with synthetic signers. To reproduce the local checks, run the following from `frontend/`. Set the native replay paths for engine tests as described in [Co-sign](cosign.md). Check any skips separately.

```sh
npm test -- --maxWorkers=2 spendPackage logicProject logicSpend partialRecovery
```
