# Logic Studio

[Open Logic Studio](https://covex.studio/design) from **Build → Project → Visual builder**. No account is needed. It constructs a redeem script, its P2SH locking script and a synthetic spend. With public keys, you can also [fund and spend a supported project](#funding-and-spending-with-public-keys). Use [Build](https://covex.studio/sandbox) for existing SilverScript and supported deployment workflows.

## Try a spending rule

[![A family vault with two routes to a spend](../assets/guide/visual.jpg)](https://covex.studio/design?start=vault&mode=Visual)

1. In **Guided**, choose **Family vault**. The first path needs two of the three named participants. The alternative requires Dana after a specific DAA score. Check the names and open **Participants and public keys**. Leave the keys blank for this demonstration.
2. Select **Approve** and **Run scenarios**. Check that the selected path succeeds and a missing witness fails. Select **Recover** and run again. A spend one score too early must fail. A passing lock-time check does not establish that the real chain has reached the score.
3. Switch to **Visual**. Select **Approve**, add **Pay only this participant**, then choose the recipient. This rule fixes the single output script. To also constrain its value, add **Exact output amount** using integer sompi. A path without an amount check can permit a large fee. The constraints on one path do not apply to the others.
4. Use **Move up** or **Move down** to reorder conditions. Each must succeed. Open **Script and P2SH lock** to see the selected condition's bytes, instruction order and witness order. Moving a block can change the bytes and the order of required arguments. Rerun the scenarios after every change.
5. Save a tab-local draft or export a public project file. Keep any real recovery kit separately. Do not send coins to a demonstration script.

An alternative path opens another way to spend. Adding a deadline to a refund path leaves the original claim path open. If both become eligible, either could spend the same input first. An empty path cannot compile.

## Make your own combination

Start with **Blank project**. Add **Multiple signatures**, **Relative delay** and **Pay only this participant**. Run the tests. The sample signers satisfy the threshold. Removing one signature, reducing the delay or changing the output script should each fail. Add another path with a different signature requirement to explore an alternative. An independent path can be weaker than the others.

The editor supports up to four participant slots, twelve alternative paths and 32 ordered conditions per path. Use the same buttons with a keyboard or touch. Undo and redo retain up to 60 edits. This is a branch editor. It cannot represent arbitrary recursion or infer every possible path through an imported program.

## Inspect raw bytes

In **Advanced**, paste `5253935587`. This pushes two and three, adds them and compares the sum to five. Change the comparison constant to four with `5253935487` and rerun. The first example should execute successfully and the second should fail. You can also enter the assembly `Op2 Op3 OpAdd Op5 OpEqual`.

Open an opcode to see its stack effects. Entries that always fail when reached and unavailable instructions appear for reference. Push examples contain sample bytes. Review those bytes yourself. **Add witness** describes a push in serialization order. Supply encoded public test bytes, including any numeric encoding. The labels document intent. They do not prove the bytes have the right meaning. All scenario inputs are sent to the server for execution. Never use real secrets, recovery material or live signatures.

Advanced input takes precedence over the retained visual rules. Switching back asks before clearing the separate raw representation. Export it first. Switching modes does not reconstruct SilverScript or graphical rules from opaque instructions. The separate [SilverScript editor](https://covex.studio/sandbox) has its own source and compiler.

Use the instruction list to insert or move a push, duplicate a row or delete it. Check the disassembly after every edit. A byte inside pushed data is part of the argument. Its numeric value alone cannot turn it into an instruction.

## Test and agree on a version

Use the test bench to compare a permitted spend with one missing a required condition. Try the wrong signer and a premature refund. Check which path was exercised and the specific reason for rejection. A set of passing examples covers only those inputs.

For eligible projects with public keys, expand **Propose an agreement**. Set the intended amount and create a proposal. Exchange the agreement file privately. Each reviewer should inspect the network, version digest, rules, participants and amount in their own session. Import a reply and combine matching approvals. A counterproposal starts a new round. Prior signatures cannot approve an edit.

The agreement is a local review step held in the current tab. Save the file before leaving. Approval signs a message. Funding requires separate transaction approval. A voluntary review cannot add a signature requirement to a funded script.

## Design the page for each state

Open [Studio](https://covex.studio/studio) to edit the application. In the design preview, switch between draft, waiting, active, settling, completed, expired and refund screens. Edit a heading, message and accent to preview that state on different screen sizes. Saved screens are inert templates in `index.html`. The application must check the actual state before displaying one. Selecting a preview never moves a coin.

For a community project, [review its files and make a separate draft](event-inspection.md#remix-a-project). To return to your wallet-related work, open [My activity](https://covex.studio/activity). Local drafts are counted separately from events associated with the selected address.

## Public package version 1

The [project implementation](../frontend/src/lib/logicProject.js) validates a schema number, network, fixed participant slots, ordered branches and conditions, optional raw source and ordered witness labels. Amounts and clocks are decimal strings. The compiler emits conditions directly and uses nested IF and ELSE branches, ending each successful branch with true. Push the arguments in reverse condition order, then branch selectors, then the redeem script. Check the displayed ordering for multisignature groups.

An export contains public project fields and an artifact. Unbound sample signers leave a draft. A compiled artifact includes redeem bytes, locking script, branch requirements and selectors. Raw artifacts preserve opaque bytes. The checksum is BLAKE2b-256 over UTF-8 JSON with recursively sorted object keys and preserved array order. Import checks both the checksum and the reconstructed artifact. This detects accidental edits. Someone who changes the file can also recalculate the checksum. Establish authorship separately.

Witness values and generated signing keys stay out of the file. All typed project text and raw scripts are public. Keep them free of sensitive data. Fresh sessions create new temporary identities and may produce different demonstration locks. A package naming real public keys cannot sign on their behalf. Unknown schema versions are refused. Keep the original file.

## What the simulator checks

The [scenario handler](../backend/src/scenario.rs) accepts only a synthetic version 0 transaction with one invented outpoint worth one KAS and one output. It replays the input through a native Kaspa execution helper. Missing helpers or full queues return an unavailable result. The builder uses isolated keys, an all-zero previous transaction ID, a demonstration preimage where applicable, and a fresh digest per scenario. The simulator never submits a transaction.

| Example | Check | Limit |
| --- | --- | --- |
| Savings | Signature and minimum DAA score | No calendar guarantee |
| Family vault | Quorum or delayed recovery | No real cosigner session |
| Conditional escrow | Matching public example preimage and signature or delayed refund | Neither path revokes the other |
| Restricted payment | One recipient script and exact amount | Extra outputs are disallowed |
| Next contract | A specific successor P2SH lock | Does not prove the successor can be spent |
| External event | Requires an independently verified attestation and agreed rules | No generic event block |
| New combinations | Alternative paths of ordered conditions | No automatic funding |
| Raw program | Complete bytes and explicit push order | No automatic interpretation or proof programs |
| Independent recovery | [Check a supported recovery kit](https://github.com/CovexStudio/covex-recovery) | A design file alone is insufficient |

These checks cover script execution in one context. Actual outpoint availability, network time, fee policy, mass, mempool admission and finality require separate checks. See [capabilities](kaspa-capability-matrix.md) and [spending boundaries](covenant-support.md).

## Reproduce the checks

Run `npm test -- src/lib/logicProject.test.js` in the frontend. The native cases require a compatible toccata-exec executable. Inspect skipped counts. For a full browser check, build both the release backend and frontend and install the [Linux lab prerequisites](capacity.md). Configure `COVEX_TOCCATA_EXEC` with that local executable and install the selected Playwright engines. From the repository root run

```sh
ENGINES="chromium firefox webkit" python3 scripts/capacity-benchmark.py --studio
```

This creates a temporary PostgreSQL cluster on a private socket and runs the API and browsers inside a loopback-only network namespace. The [browser test](../frontend/scripts/check-logic-studio.mjs) exercises script execution, invalid witnesses, changed destinations, mode switches, reorder, undo, draft restore and portable import. It needs no production connection.

## Funding and spending with public keys

Enter the real **public** keys or addresses for every participant used by the rules. Check each payment and alternative path with the people involved. The app can only test a sample key when its public key field is empty. Saving a project records the script and public rules. It does not publish an application or transfer funds.

Open **Fund or spend this project**. Before funding, check the project address, save the project file and download the [offline reconstruction tool](https://github.com/CovexStudio/covex-recovery/blob/main/docs/project-recovery.md). The original cold kit is separate. Loss of a required key can still make a payment impossible.

| Action | Required input | What is checked |
| --- | --- | --- |
| Preview funding | Connected signer, amount in KAS, wallet coins | Each path needs a signature. A synthetic rehearsal checks success and a missing witness per path. The app constructs each exit at the proposed amount. |
| Lock funds | Approved wallet transaction and a separate send action | Transaction version 1, one unbound P2SH output, optional change to the same account. The engine first checks the signed funding inputs. |
| Spend | Matching indexed coin, selected path and recipient when unrestricted | One input and one output. Signatures use Schnorr and SIGHASH_ALL. Approval slots follow the script's key order. |
| Combine approvals | Signatures over the identical transaction | The app verifies each signature against its participant and digest. A changed input, destination or fee requires new signatures. |
| Check and send | Complete witness | The service checks signed inputs against node data. Sending requires another explicit action. Node acceptance precedes confirmation. |

**Funding limits.** This path supports signatures, quorums, absolute and relative score constraints, and fixed key destinations. Every path must require approval. The funding account must be included on a path. A single signer in a group may still need other people. The minimum lock is 0.2 KAS. Both funding and spending cap fees at 0.05 KAS and 10% of the input or lock. The estimated exit fee can change with node policy. Scripts can permit spends that the current interface cannot construct.

**Spending limits.** Existing single-output projects may also specify a successor P2SH lock or exact amount. The exact amount must leave between the estimate and 1,000 sompi above it for fees. Save the successor redeem script separately. Use the offline tool for preimages. It cannot provide evidence, keys or missing approvals. Do not use the example hash as a private secret. Raw bytecode, bound outputs, arbitrary witness programs and multi-input project spends require independent handling.

A signature commits to the transaction digest. It does not approve user-visible names or uniquely commit to a particular witness branch. Share it only with trusted participants. A check sends the complete signed transaction to the service. Treat payloads as spendable even before the separate broadcast action. A lost response means you must check the transaction ID before taking another action.

## Reproduce the checks

After a frontend build, run these from `frontend`. Set `COVEX_TOCCATA_REPLAY2` to a compatible native version 1 replay executable and `COVEX_TOCCATA_EXEC` to the version 0 helper. Inspect skips when either binary is unavailable.

```sh
npm test -- src/lib/logicProject.test.js src/lib/logicSpend.test.js
ENGINES="chromium firefox webkit" node scripts/check-project-actions.mjs
ENGINES="chromium firefox webkit" node scripts/check-project-recovery.mjs
```

The [funding planner](../frontend/src/lib/logicFunding.js), [spend assembler](../frontend/src/lib/logicSpend.js) and [native tests](../frontend/src/lib/logicSpend.test.js) show the complete input and output encodings. The browser checks use temporary identities, a mock relay or a local HTML file. No production transaction is needed.
