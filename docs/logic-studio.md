# Logic Studio

[Logic Studio](https://covex.studio/design) is the rule editor at the historical `/design` route. It covers code, spending logic and tests. Website design begins in Studio after funding. No account is needed. It constructs a redeem script, its P2SH locking script and a synthetic spend. With public keys, you can also [fund and spend a supported project](#funding-and-spending-with-public-keys). Use [Build](https://covex.studio/build) for existing SilverScript and supported deployment workflows.

## Try a spending rule

1. Open [Family vault](https://covex.studio/design?start=vault&view=logic). The first path needs two of the three named participants. The alternative requires Dana after a specific DAA score. Check the names and open **Participants and public keys**. Leave the keys blank for this demonstration.
2. Select **Approve** and **Run scenarios**. Check that the selected path succeeds and a missing witness fails. Select **Recover** and run again. A spend one score too early must fail. A passing lock-time check does not establish that the real chain has reached the score.
3. Switch to **Visual**. Select **Approve**, add **Pay only this participant**, then choose the recipient. This rule fixes the single output script. To also constrain its value, add **Exact output amount** using integer sompi. A path without an amount check can permit a large fee. The constraints on one path do not apply to the others.
4. Use **Move up** or **Move down** to reorder conditions. Each must succeed. Open **Script and P2SH lock** to see the selected condition's bytes, instruction order and witness order. Moving a block can change the bytes and the order of required arguments. Rerun the scenarios after every change.
5. Save a tab-local draft or export a public project file. Keep any real recovery kit separately. Do not send coins to a demonstration script.

An alternative path opens another way to spend. Adding a deadline to a refund path leaves the original claim path open. If both become eligible, either could spend the same input first. An empty path cannot compile.

## Make your own combination

Start with a [blank project](https://covex.studio/design?start=custom&view=logic). Add **Multiple signatures**, **Relative delay** and **Pay only this participant**. Run the tests. The sample signers satisfy the threshold. Removing one signature, reducing the delay or changing the output script should each fail. Add another path with a different signature requirement to explore an alternative. An independent path can be weaker than the others.

The editor supports up to four participant slots, twelve alternative paths and 32 ordered conditions per path. Use the same buttons with a keyboard or touch. Undo and redo retain up to 60 edits. This is a branch editor. It cannot represent arbitrary recursion or infer every possible path through an imported program.

## Renew or release

Open [Renew or release](https://covex.studio/design?start=guarded&view=test) and leave all four public keys blank. These test identities have no real funds. The Release path requires a preimage, so the project planner cannot fund this example.

1. **Renew** spends one 1 KAS sample input back to the same locking script. Alice must sign. The fee cap is 1,000,000 sompi. Run the default case with 99,000,000 sompi going back into the lock, then lower the output by one. The second fee exceeds the cap. Change the destination as a separate test. The payment must retain the original script and version.
2. **Release** pays Bob at least 99,000,000 and at most 99,999,000 sompi. The default SHA-256 commitment uses the public sample text `Covex public simulation example` encoded as UTF-8. Two of Alice, Bob and Casey must sign. Try **Supply wrong preimage**, then **Add boundaries**. The output limits include both endpoints. A secret from someone else cannot be tested here.
3. **Recover** allows Dana to spend after the transaction lock time reaches DAA score 700000000. Earlier paths remain available. This path has no recipient or fee restriction. Verify the effect of this broader authority before adapting the example.

To combine the rules differently, edit a condition in **Logic** or change the ordered array in **Code → paths.json**. Keep the public participant references. Removing a condition can remove a safeguard. For example, renewing a script alone does not preserve the balance. A fee limit alone does not restrict the recipient.

### Conditions and spending limits

The table describes one selected path. Every condition in that path must hold. The compiler emits the listed checks directly and appends `OpTrue` after all checks. The keys, values and hashes are pushed as data. See the [Kaspa capability matrix](kaspa-capability-matrix.md) for instruction-level behavior and execution limits.

| JSON rule | Check emitted | What a successful check leaves open |
|---|---|---|
| `approve` | Participant key and `OpCheckSigVerify` | One signature grants only the selected authorization. No output constraint is added. |
| `quorum` | Threshold, ordered keys, key count and `OpCheckMultiSigVerify` | Choose two to four distinct keys and a threshold from one to the group size. The key order controls witness order. |
| `time` | Unsigned DAA score and `OpCheckLockTimeVerify` | A transaction field can be tested locally. Actual chain maturity needs a node. |
| `delay` | Relative DAA units and `OpCheckSequenceVerify` | Input age is unverified in a standalone simulation. |
| `secret` or `sha256` | `OpBlake2b` or `OpSHA256`, 32-byte commitment and `OpEqualVerify` | Anyone who knows a matching preimage can supply it. Spending reveals it. Only public sample preimages are simulated. |
| `pay` or `next` | One output. Compare the versioned `OpTxOutputSpk` with a participant script or a successor lock. | The amount is unrestricted. A successor needs its own redeem script and spending evidence. |
| `amount` | One output. Compare `OpTxOutputAmount` with the exact sompi value. | Extra inputs are possible unless another rule limits them. |
| `minOutput` or `maxOutput` | One output. Compare its amount with `OpGreaterThanOrEqual` or `OpLessThanOrEqual` and require true. | These are inclusive amount bounds. An upper bound alone can allow a very large fee. |
| `feeCap` | Exactly one input and one output. Require `0 ≤ input[0] − output[0] ≤ cap` using sompi. | Rejects an added fee input or change output. A valid fee may still fail relay policy. |
| `renew` | One output. Compare `OpTxInputIndex OpTxInputSpk` with the versioned script of output zero. | The lock persists. The input count, output amount and covenant ID are separate concerns. |

The project planner can prepare a signed withdrawal with `minOutput`, `maxOutput`, `feeCap` or `renew`. A preimage on **any** path, including `sha256`, blocks new funding and agreements. Existing locks with these rules require a recovery tool that understands the same rules. Check that the exact tool you downloaded can open your saved project, derive the expected lock and prepare the intended exit before funding. Older readers reject unknown rules. Existing v1 archives retain their original format.

Amount and fee fields use positive whole sompi as decimal strings. The editor intersects repeated limits and rejects contradictory output amounts. **Compare cases** proposes an output against its fixed 1 KAS input. **Transaction** lets you change that input, include more coins or split the output. A new program, fee, recipient or selector requires new results.

### Read the witness

Use **Review → Script and P2SH lock**. Arguments for the last checking condition are pushed first. A threshold consumes the required number of signatures in the order of the listed keys. Branch selectors follow the arguments in reverse nesting order. The redeem script goes last. For the second path of **Renew or release**, push the two ordered signatures, the SHA-256 preimage, a true selector, an empty false selector and finally the full redeem script. The outer `OpIf` consumes false first. The nested `OpIf` then consumes true. These labels describe the intended route. A script verdict covers the supplied inputs only.

## Inspect raw bytes

In **Advanced**, paste `5253935587`. This pushes two and three, adds them and compares the sum to five. Change the comparison constant to four with `5253935487` and rerun. The first example should execute successfully and the second should fail. You can also enter the assembly `Op2 Op3 OpAdd Op5 OpEqual`.

Open an opcode to see its stack effects. Entries that always fail when reached and unavailable instructions appear for reference. Push examples contain sample bytes. Review those bytes yourself. **Add witness** describes a push in serialization order. Supply encoded public test bytes, including any numeric encoding. The labels document intent. They do not prove the bytes have the right meaning. All scenario inputs are sent to the server for execution. Never use real secrets, recovery material or live signatures.

Advanced input takes precedence over the retained visual rules. Switching back asks before clearing the separate raw representation. Export it first. Switching modes does not reconstruct SilverScript or graphical rules from opaque instructions. The separate [SilverScript editor](https://covex.studio/build) has its own source and compiler.

Open **Logic** on a raw script to inspect executable instruction boundaries. **Exact rule match** appears only for complete canonical Studio programs whose recompiled bytes and P2SH lock are identical. Select a path and an offset to inspect its instruction. The names are placeholders. A structural match cannot prove ownership, intent or safety.

**Export rule copy** asks for confirmation before downloading a separate public file. It keeps embedded public keys and hash commitments exactly. It adds `analysisOnly: true` to the project. This marker is covered by the checksum, and older strict readers reject the extra field. The copy has no funding, signing or spending actions. Open it separately to edit the rules. Real participant keys cannot be used for simulation. A new blank-key demonstration would produce a different script and lock. Preserve the original raw file for its source text and witness labels.

Unknown conditions, extra operations, noncanonical encodings and unsupported branch structures remain raw. Matching a prefix is insufficient. No automatic conversion occurs.

Use the instruction list to insert or move a push, duplicate a row or delete it. Check the disassembly after every edit. A byte inside pushed data is part of the argument. Its numeric value alone cannot turn it into an instruction.

## Test and agree on a version

Use the test bench to compare a permitted spend with one missing a required condition. Try the wrong signer and a premature refund. Check which path was exercised and the specific reason for rejection. A set of passing examples covers only those inputs.

For eligible projects with public keys, expand **Propose an agreement**. Set the intended amount and create a proposal. Exchange the agreement file privately. Each reviewer should inspect the network, version digest, rules, participants and amount in their own session. Import a reply and combine matching approvals. A counterproposal starts a new round. Prior signatures cannot approve an edit.

The agreement is a local review step held in the current tab. Save the file before leaving. Approval signs a message. Funding requires separate transaction approval. A voluntary review cannot add a signature requirement to a funded script.

## Design the page for each state

After funding, open the saved workspace in [Studio](https://covex.studio/studio). See [page editing and publication limits](design-editor.md). In the design preview, switch between draft, waiting, active, settling, completed, expired and refund screens. Edit a heading, message and accent to preview that state on different screen sizes. Saved screens are inert templates in `index.html`. The application must check the actual state before displaying one. Selecting a preview never moves a coin.

For a community project, [review its files and make a separate draft](event-inspection.md#remix-a-project). To return to your wallet-related work, open [My activity](https://covex.studio/activity). Local drafts are counted separately from events associated with the selected address.

## Public package version 1

The [project implementation](../frontend/src/lib/logicProject.js) validates a schema number, network, fixed participant slots, ordered branches and conditions, optional raw source and ordered witness labels. Amounts and clocks are decimal strings. The compiler emits conditions directly and uses nested IF and ELSE branches, ending each successful branch with true. Push the arguments in reverse condition order, then branch selectors, then the redeem script. Check the displayed ordering for multisignature groups.

An export contains public project fields and an artifact. Unbound sample signers leave a draft. A compiled artifact includes redeem bytes, locking script, branch requirements and selectors. Raw artifacts preserve opaque bytes. The checksum is BLAKE2b-256 over UTF-8 JSON with recursively sorted object keys and preserved array order. Import checks both the checksum and the reconstructed artifact. This detects accidental edits. Someone who changes the file can also recalculate the checksum. Establish authorship separately.

Witness values and generated signing keys stay out of the file. All typed project text and raw scripts are public. Keep them free of sensitive data. Fresh sessions create new temporary identities and may produce different demonstration locks. A package naming real public keys cannot sign on their behalf. Unknown schema versions are refused. Keep the original file.

## What the simulator checks

In **Compare cases**, the [scenario handler](../backend/src/scenario.rs) uses a synthetic version 0 transaction with one invented outpoint worth one KAS and one output. [Transaction replay](scenario-transactions.md) supports additional inputs and outputs. It replays the input through a native Kaspa execution helper. Missing helpers or full queues return an unavailable result. The builder uses isolated keys, an all-zero previous transaction ID, a demonstration preimage where applicable, and a fresh digest per scenario. The simulator never submits a transaction.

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

Run `npm test -- src/lib/logicProject.test.js src/lib/logicRecognition.test.js` in the frontend. With the local engine and Playwright installed, run `node scripts/scenarios/run.mjs --rules` from the repository root to test fee and hash failures, confirmation, unchanged raw bytes and copy export at desktop and mobile widths. See the [fixture installation guide](studio-examples/README.md). The native cases require a compatible toccata-exec executable. Inspect skipped counts. For a full browser check, build both the release backend and frontend and install the [Linux lab prerequisites](capacity.md). Configure `COVEX_TOCCATA_EXEC` with that local executable and install the selected Playwright engines. From the repository root run

```sh
ENGINES="chromium firefox webkit" python3 scripts/capacity-benchmark.py --studio
```

This creates a temporary PostgreSQL cluster on a private socket and runs the API and browsers inside a loopback-only network namespace. The [browser test](../frontend/scripts/check-logic-studio.mjs) exercises script execution, invalid witnesses, changed destinations, mode switches, reorder, undo, draft restore and portable import. It needs no production connection.

## Funding and spending with public keys

Enter the real **public** keys or addresses for every participant used by the rules. Check each payment and alternative path with the people involved. The app can only test a sample key when its public key field is empty. Saving a project records the script and public rules. It does not publish an application or transfer funds.

Open **Fund or spend this project**. Before funding, check the project address, save the project file and download the [offline reconstruction tool](https://github.com/CovexStudio/covex-recovery/blob/main/docs/project-recovery.md). The original cold kit is separate. Loss of a required key can still make a payment impossible.

| Action | Required input | What is checked |
| --- | --- | --- |
| Preview funding | Connected signer, amount in KAS, wallet coins | Each path needs a signature. At the proposed amount, the synthetic version 1 spend must succeed and the spend missing a required signature must fail on every path. |
| Lock funds | Approved wallet transaction and a separate send action | Transaction version 1, one unbound P2SH output, optional change to the same account. The engine first checks the signed funding inputs. |
| Spend | Matching indexed coin, selected path and recipient when unrestricted | One input and one output. Signatures use Schnorr and SIGHASH_ALL. Approval slots follow the script's key order. |
| Combine approvals | Signatures over the identical transaction | The app verifies each signature against its participant and digest. A changed input, destination or fee requires new signatures. |
| Check and send | Complete witness | The service checks signed inputs against node data. Sending requires another explicit action. Node acceptance precedes confirmation. |

On node acceptance, Covex opens the funded output in Studio. Keep the transaction ID, output index and original project file. A plain project output has no covenant ID. A raw script workspace supports design and ZIP export. Public event publication requires compatible source and a verified output. Opening Studio does not prove confirmation or publication eligibility.

**Funding limits.** This path supports signatures, quorums, absolute and relative score constraints, and fixed key destinations. Each project must fit the limit of 15 possible signature checks across the entire script. It needs a withdrawal separate from any renewal. External successor locks and preimages are unavailable for new funding. [Exact payments](scenario-exact-payments.md) need a fixed participant destination, the calculated deposit and a separate flexible withdrawal with independent signers. Every path must require approval. The funding account must be included on a path. A single signer in a group may still need other people. The minimum lock is 0.2 KAS. Both funding and spending cap fees at 0.05 KAS and one tenth of the input or lock. The estimated exit fee can change with node policy. Scripts can permit spends that the current interface cannot construct.

**Spending limits.** Existing single-output projects may also specify a successor P2SH lock or exact amount. The exact amount must leave between the estimate and 1,000 sompi above it for fees. Save the successor redeem script separately. Enter preimages only in the detached tool. Each password field identifies the algorithm and commitment. One transaction can require both SHA-256 and BLAKE2b-256. A completed witness publishes the supplied bytes. It cannot provide evidence, keys or missing approvals. Do not use the example hash as a private secret. Raw bytecode, bound outputs and arbitrary witness programs fall outside this planner. See [combining project outputs](scenario-batch.md) for supported multi-input Co-sign files.

A signature commits to the transaction digest. It does not approve user-visible names or uniquely commit to a particular witness branch. Share it only with trusted participants. A check sends the complete signed transaction to the service. Treat payloads as spendable even before the separate broadcast action. A lost response means you must check the transaction ID before taking another action.

## Check a proposed exit

1. Start a blank project. Require Alice’s signature, a return to the same lock and a fee ceiling. Add an independent path requiring Dana’s signature and a minimum output. Keep every lock, participant and amount under review.
2. The planner chooses the largest amount left after its estimated fee, subject to the maximum output. It refuses to spend the difference as an excessive fee. If the fee cap or minimum would fail, change the proposed deposit or revise the **unfunded** design. An existing coin remains tied to its original rules.
3. Check both the initial deposit and the amount left after renewal. For example, with 1 KAS deposited, a 0.995 KAS minimum and fees of 0.003 KAS for each action, a direct withdrawal would fit. A renewal followed by that withdrawal would leave only 0.994 KAS. Without a separate viable exit the planner refuses the renewal. These are illustrative amounts. A renewal starts any relative delay again.
4. Funding uses [native v1 replay](../backend/src/scenario/planned.rs) with the proposed amount, actual branch order, transaction timing and witness budget. It substitutes fresh participant keys, a zero outpoint, and an unbound synthetic previous output. A second replay removes one required signature. Each renewal also needs a tested withdrawal from the remaining amount. The app compares both replay digests and checks the resulting values, budgets and fees against the actual funding preview.
5. The rehearsal tests script feasibility with a server-side engine. It cannot confirm key ownership, current maturity, future fees, mempool acceptance or availability of other signers. A queue timeout, unavailable engine, unexpected result or mismatched response stops the review. The synthetic request still reveals the proposed amount and script structure.

## Confirm previous outputs offline

The Logic reader in the **20261227-r2** archive requires a current independent coin record for both a single project and a combined payment. The original project file still works. Readers released before December 27 relied on manual checks and could show a preview for an output that had already been spent. Use the [verification guide](https://github.com/CovexStudio/covex-recovery/blob/c07c8905e038e575dabe00680ca666242cb6e269/docs/offline-kit.md) to check the ZIP and both readers against independently trusted checksums. Keep historical copies unchanged.

On a separate device, use your own synchronized mainnet node with a UTXO index and a client that exposes covenant bindings. Follow the [independent record instructions](../frontend/tools/offline-guide.txt). The reader shows the JSON format under **Prepare an independent coin record**. Use one row for every input and the same tip for the whole record. Do not use the project, a signer request or an old transaction as evidence that an output remains unspent.

After 15 minutes, or if the clock moves backwards, the reader closes the review and clears the selected coin file. Obtain a new observation. Keep your original approval files and compare the entire review again before importing approvals. A new observation for the same payment preserves the approval identity. A changed input, amount or destination needs its own review. If the coin is spent, stop and verify any successor independently. The offline checks cannot authenticate the record or detect a later spend. Confirm current inputs, maturity, fee and execution again with your node before any signature or submission.

## Verify funding and offline recovery

After a frontend build, run these from `frontend`. Set `COVEX_TOCCATA_REPLAY2` to a compatible native version 1 replay executable and `COVEX_TOCCATA_EXEC` to the version 0 helper. Inspect skips when either binary is unavailable. For the last check, set `COVEX_PROJECT_TOOL` to the verified folder extracted from the current ZIP.

```sh
npm test -- src/lib/logicProject.test.js src/lib/logicSpend.test.js src/lib/logicRecognition.test.js
(cd ../backend && cargo test --locked --bin covex-backend scenario:: -- --test-threads=1)
ENGINES="chromium firefox webkit" node scripts/check-project-actions.mjs
ENGINES="chromium firefox webkit" node scripts/check-project-recovery.mjs
ENGINES="chromium firefox webkit" node scripts/check-project-evidence.mjs
```

The [funding planner](../frontend/src/lib/logicFunding.js), [spend assembler](../frontend/src/lib/logicSpend.js) and [native tests](../frontend/src/lib/logicSpend.test.js) show the complete input and output encodings. The browser checks use temporary identities, a mock relay or a local HTML file. No production transaction is needed.
