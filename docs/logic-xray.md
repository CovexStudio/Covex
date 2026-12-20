# Reading a covenant in Code and Logic

Start in [Logic Studio](./logic-studio.md) with a sample project. All labels, script text, actor references and commitments are public project material. Use disposable fixtures. Never paste recovery words, private keys, live signatures or a secret preimage.

## Review a spending path

1. Open **Code → paths.json**. Each path is an alternative. All conditions on the selected path must hold for that path to succeed. Put the caret inside a condition and look for the byte offset in the status bar.
2. Select **View in Logic**. The graph selects the corresponding condition. Open **Review path** on a phone if the review panel is below the editor.
3. Expand **Covenant X-Ray** in the review. Read who must sign, required proofs, DAA constraints, destination and amount rules together. The selector list follows witness push order. An empty selector means a push of zero bytes. A literal zero byte has a different encoding.
4. Use **Show in Code** to select the corresponding JSON object. If a separate draft is paused, review or discard that draft before using the applied selection.

A fixed recipient alone gives no minimum payout. A time gate does not expire the other paths. Returning to the same locking script alone does not preserve the deposit. If every path renews that script, no path can release the funds to a different lock. The amount and fee rules still matter.

The typed review checks byte-for-byte correspondence with the complete emitted program, including branch selectors and closing instructions. It explains the encoded conditions. It cannot prove who owns a key, whether a preimage exists, whether a transaction is mature or whether a node will relay it. Use **Test** to exercise specific inputs.

## Inspect unfamiliar code

In the raw editor, place the caret inside one instruction or select one token and choose **Inspect in Logic**. The matching instruction opens at its byte offset. **Show in Code** returns to the token. Multi-instruction selections and comments cannot identify a single instruction. A source location is available only when the exact script and its instruction boundaries match the editor text. Compiled languages without an exact token map show instruction offsets only.

**Exact rule match** requires the existing whole-program reconstruction check and the original P2SH lock. Its public rule copy is for analysis only. Names are placeholders. An exact match does not establish spendability or enable funding.

For other scripts, **Covenant X-Ray** groups instructions by their enclosing IF, NOTIF or ELSE arm. Instructions outside branches share a separate group. Nested groups link to their parent. Select an observation to inspect its exact opcode, stack effect and encoded bytes. The view omits bytes inside pushed data from executable checks. It lists selected guards, signature checks, timing operations, output reads and covenant references. It does not derive all possible execution paths or infer obligations from a value that the script might discard.

For example, the following assembly deliberately reads an output amount and discards it on the alternate arm.

    OpIf
      OpTrue
    OpElse
      0 OpTxOutputAmount OpDrop OpTrue
    OpEndIf

Reading that amount does not require any particular payment. In **Test**, try both selectors, request recorded steps and run with public samples only. A recorded visit applies to that simulation and its exact inputs. The last visit can precede a failure. The optional recorder can be unavailable independently of the VM verdict.

## Editing and recovery

**Apply rules** and Ctrl+Enter or Cmd+Enter apply the current document after validation. The editor keeps invalid changes separate from project review, tests and agreement actions. Use the line and column diagnostic to return to the failing field. A failed application keeps the editor open.

**Pause edits** is available for an eligible public checkpoint. Other views use the applied rules until you resume and apply. During the same project session, the editor can retain exact formatting and the paused selection. It checks the current project and the public checkpoint before restoring. Session storage still holds only the existing eligible structured data. It does not gain a copy of the complete editor text or undo history. After a reload, the editor can reconstruct canonical formatting from an eligible checkpoint. Private-looking labels, changed opaque data and incomplete edits remain outside that checkpoint. Leaving the editor can lose those edits.

## Local verification

From the frontend directory with dependencies installed, run the focused checks.

    node_modules/.bin/vitest run --maxWorkers=1 src/lib/logicXray.test.js src/lib/logicRecognition.test.js src/lib/pathsSource.test.js src/lib/pathRecovery.test.js src/lib/logicProject.test.js src/lib/logicChecks.test.js src/pages/RawEditor.test.js

The optional replay tests require the configured local synthetic replay executable. Exercise mobile and desktop with an isolated wallet context. Check exact selection in both directions, invalid fields, pause and resume, an application callback that rejects a revision, and a switch to an unrelated project. For a production build also run the existing application view and path recovery browser checks in the isolated test environment.
