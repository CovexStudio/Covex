# Logic Studio

[Open Logic Studio](https://covex.studio/design) from **Build → Visual builder**. No account is needed. It constructs a redeem script, its P2SH locking script and a synthetic spend. It has no fund, broadcast or publish action. Use [Build](https://covex.studio/sandbox) for existing SilverScript and supported deployment workflows.

## Try a spending rule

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
