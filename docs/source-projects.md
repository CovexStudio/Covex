# Open a source file in Build

[Build](https://covex.studio/build)&emsp;[Example source project](../frontend/public/examples/arithmetic.source.json)&emsp;[JSON Schema](../frontend/public/examples/source-v1.schema.json)&emsp;[Logic and application files](studio-projects.md)

Choose **Import** to open a local file in a new draft. You can also start a source project from **File → New source project**. Keep the work public. A source comment or a page link can contain private information even when it looks harmless.

| File | Editor | What to expect |
| --- | --- | --- |
| `.sil` | SilverScript | Review the source and supply any public constructor arguments before compiling. |
| `.arg`, `.argent` | Argent | Inspect the generated SilverScript. The Argent compiler remains experimental. |
| `.asm` | Raw script | Use Kaspa assembly or redeem bytes. Complete every data push. |
| `.bin` | Raw script | Import exact binary redeem bytes up to 10,000 bytes. Use Disassembly for the instruction offsets. |
| `.hex` | Raw script | Supply whole hexadecimal bytes, with an optional leading `0x`. |
| `.source.json` | Declared language | Open one file with any preserved legacy page data and public witness types. |

In **File**, edit the project name and press Enter to keep it. Escape cancels the edit. Use the arrow keys to reach an action. With focus in the workspace, Ctrl+O opens a file and Ctrl+S downloads the active source. Use Command on macOS. Find the copyable instructions for external tools under **Developer tools**.

Build retains three separate editor buffers in the current tab. **File → Download active file** saves the current source text. **Export** packages only that buffer, any preserved legacy page data and any public witness types. Export each language you want to keep. A recent project link needs the original tab and selected network. Closing the tab or clearing its storage can remove your draft.

The file name and size appear above the editor on desktop. Before compilation the SilverScript meter counts UTF-8 source bytes. Once a current compiled script is available it counts script bytes. In raw mode it measures assembled bytes. The gutter and the line and column indicator track the moving end of a selection. Long lines scroll horizontally within the editor.

Choose **Opcodes** to toggle the reference or open it on a phone. Use **All**, **Favorites** and **Recent** to narrow the results. Select a name to inspect an instruction or configure a supported condition. In **Raw script**, use the plus control to append a supported fragment. The information button explains which bytes are available only for inspection. Use the arrow keys on the desktop divider to resize the reference.

## Configure an instruction

In SilverScript, open **Opcodes** and search for `0xac` to configure a signature check. Enter a public x-only key or choose a constructor key. Name the signature parameter or reuse a compatible one in the selected entry. A spender-supplied key cannot establish a fixed owner. Choose an entry if the contract has several. Review the whole file, including any new parameters. **Insert into terminal** applies one undoable edit. Cancel leaves the source alone. If you edit the file while the preview is open, close it and start from the revised source.

Use an empty buffer for a minimal example. In an existing contract, place the cursor between statements in the intended entry or review the proposed end-of-entry insertion. Complex scopes can require a manual edit. Supply any new public constructor arguments, compile again and test both acceptance and rejection. An additional condition can make an existing branch impossible to spend.

**Time conditions.** For `0xb0`, choose the appropriate transaction lock time. An absolute DAA score and a Unix timestamp in milliseconds use different ranges. For `0xb1`, relative DAA age measures an interval from funding. Calendar projections are estimates. Check the network and refresh an expired reading explicitly. Use the [standalone converter](https://covex.studio/tools/daa/) for independent calculations.

**Signed outcomes.** Choose **Opcodes → Add Oracle** or select **OpCheckSigFromStack**. A new contract also requires a spending public key. Inspect the exact message and digest before insertion. Supply up to three distinct provider public keys. The default requires all of them. For a smaller threshold, inspect the eligible groups and supply the group selector and signatures in the exact parameter order. Each selected key must sign the same digest for the stated network, event and outcome. It does not expire, prevent reuse, validate the real-world result or constrain the payout. Keep separate authorization and output checks. A declaration in a preview comment alone enforces nothing.

**Message binding.** The default message is `covex-observation/v1|network|event|outcome`. Adding a unique contract reference changes it to `covex-observation/v2|network|reference|event|outcome`. Providers sign the SHA-256 digest of exactly those UTF-8 bytes with no newline. Use the values in the preview. The reference is supplied by the author. A different contract can reuse it. Check the actual transaction separately.

**Recovery key.** On new source only, you can explicitly allow a separate signer to spend at or after a DAA score. This key can spend without the original owner or providers. The original signed path stays active. The recovery path sets no payment destination. Review the lock time and use a nonfinal input sequence.

**Argent.** Start empty or select an entry that emits none in a single actor. Generated rules use inline public keys. Review the lowered code because the compiler also requires zero authorized successor outputs for that input. Edit actors with other output shapes manually. Preserve any required bindings.

**Raw script.** Select a data push and enter complete hex bytes. For example, `OpData2:1234` assembles as `021234`. Length-prefixed forms keep the selected opcode, even when a shorter encoding exists. The editor checks the byte representation. Test execution and relay separately. A signed outcome guard runs before the existing program. Push the original arguments first, then provider signatures in group order and the group number when applicable. In a new script with recovery enabled, add a final true for the signed path. For recovery supply the recovery signature and false.

### Reproduce the coverage

The [opcode table](opcode-capabilities.json) covers all 256 bytes. The contextual generator offers [89 choices across 60 target bytes](opcode-authoring.json). Some operations need surrounding code or stack state. Seeing a byte in compiler output doesn't establish that a standalone expression exists. Raw assembly, inspection and Argent compilation have separate coverage.

From `frontend`, with Node 22.22.0, installed dependencies and absolute paths in `SILVERC_PATH` and `COVEX_TOCCATA_REPLAY2` for the supported compiler and native replay executable and `ARGENTC_PATH` for the Argent compiler, run

```sh
node scripts/author-matrix.mjs
node scripts/check-author-execution.mjs
node scripts/check-author-execution.mjs --argent
node scripts/check-observer-execution.mjs
```

The execution checks compile isolated examples, decode instruction boundaries and exercise valid and invalid spends in the native engine. They do not measure relay policy, wallet compatibility or live settlement.

## Try a script without funds

1. Download the [arithmetic example](../frontend/public/examples/arithmetic.source.json). It declares the main network but does not require a wallet. For a different network, import the assembly below in a plain `.asm` file.
2. Open **Code** and compile it. The five bytes are `52 53 93 55 87`. The program adds two and three, then compares the result with five. It places no ownership condition on spending. **Never fund this example.**
3. Open **Logic** to inspect the five instructions. Select an instruction to see its stack effect. Choose **Show in Code** to return to the selected instruction.
4. Open **Simulate**. With zero witness items and only sample data, review what will be sent to the reference engine. Explicitly enable the sample check and run a case. Change `OP_5` to `OP_4`, compile again and compare the rejecting result. An unavailable engine must leave the result unverified.

```text
OP_2 OP_3 OP_ADD OP_5 OP_EQUAL
```

A successful compilation alone establishes neither ownership nor spendability. Raw instructions do not create an inferred wallet action. Search **Opcodes** by name or hexadecimal value to inspect the available entries. A byte appearing in the reference does not imply the current compiler or network accepts it.

For a separate project you intend to fund, check the exact compiled script, constructor values, recovery paths, amounts and fees in **Review & Fund**. Keep the public source and recovery files separately. When funding is accepted and the transaction is identified, Covex opens [Studio](design-editor.md) for that output. Design and publication happen there. Imported legacy page data survives source export, without enabling a pre-funding site editor.

## Public source format

`covex.source.v1` is a UTF-8 JSON object. The [schema](../frontend/public/examples/source-v1.schema.json) checks its structure. The [decoder](../frontend/src/lib/sourceProject.js) additionally checks the active network, file sizes, supported values, layout normalization and checksum. It rejects extra fields or values that would silently disappear during normalization.

| Field | Meaning |
| --- | --- |
| `format`, `network`, `language` | Exact format ID, normalized network identifier and `silverscript`, `argent` or `script`. |
| `name`, `source` | Single-line public title and original source text. Keep the title within 80 characters and source within 100,000 UTF-8 bytes. |
| `page` | Optional [version 1 page](../frontend/src/lib/siteDesign.js). It contains plain copy, links, presentation settings and a section list. |
| `states` | Optional map of [state identifiers](../frontend/src/lib/pageVariants.js) to complete custom pages. Requires a default `page`. No `base` override. Combined designs are limited to 160,000 UTF-8 bytes. |
| `witness` | Raw scripts only. Up to 32 ordered labels from `bytes`, `integer`, `signature`, `selector` and `preimage`. Omit for an empty list. |
| `sha256` | Lowercase SHA-256 of compact JSON emitted by the encoder before appending this field. Use the encoder to reproduce the field order and normalization. |

The full project is limited to 280,000 UTF-8 bytes. Witness labels describe push order, first item at the bottom. They do not prove the script will accept those witnesses. Actual test values remain transient. A project does not carry a compiled verdict, funding outpoint, account, deployment permission, transaction signature or recovery authority. Keep independent recovery information separately.

**Review source before importing and exporting.** The text checks reject some obvious private-material markers. They cannot recognize every credential, private comment, embedded secret or sensitive URL. Never supply those. Compilation and explicit sample execution may send your program and test context to the configured Covex service. The copy-instructions action uses the local clipboard and sends no request to a generation service.

## Package and verify locally

Use Node.js 22 with the frontend dependencies installed. From the repository root, check that the sample filenames are unused. The packaging tool refuses to overwrite an existing output.

```sh
cd frontend
node tools/source-schema.mjs
node tools/source-file.mjs check mainnet public/examples/arithmetic.source.json
set -C
printf 'OP_2 OP_3 OP_ADD OP_5 OP_EQUAL\n' > math.asm
node tools/source-file.mjs pack mainnet math.asm project.json
node tools/source-file.mjs check mainnet project.json
```

`check` prints the format, network, language and verified content digest. To save your own edits as a separate revision, edit a copy named `revised.json` and run

```sh
node tools/source-file.mjs repack mainnet revised.json copy.json
node tools/source-file.mjs check mainnet copy.json
```

Never use `repack` to dismiss a mismatch in someone else's file. A digest only checks consistency. Compare it with a trusted original to verify provenance. After changing schema inputs, run `node tools/source-schema.mjs --write`, review the diff and run the [file tests](../frontend/src/lib/__tests__/sourceProject.test.js) and [browser checks](../frontend/scripts/check-source-projects.mjs).
