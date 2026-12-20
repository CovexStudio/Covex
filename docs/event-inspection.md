# Inspect a published event

Select **Explore** to return to the homepage. Scroll down or use the [direct listings link](https://covex.studio/explore). Search by title, description, creator address or available event and covenant identifiers. Press Enter for an address or ID lookup. Card amounts are estimates. Check the current outputs before acting.

Choose an event and open **Details → Overview**. Look for **Inspect**. On narrow screens the tabs use short names such as **Source**, **Website** and **Verify**. You can read published files and check their hashes without connecting a wallet. Keep the event ID, revision and interface version together. An event title can be reused.

## Which evidence answers my question?

| Question | Where to look |
| --- | --- |
| What did the creator publish? | **Overview** lists the available versions. Choose a contract if the project links several. |
| What rule should I read? | **Covenant source** shows recorded source when available. **Compiled script** shows the redeem bytes. **Opcodes** disassembles those bytes. |
| What does the page do? | **Website / UI source** lets you select a file, inspect numbered lines, copy text or download the source. It displays code as text. |
| What controls my funds? | **Visual logic** or **Covenant X-Ray** shows recorded actions and conditions. An action label alone cannot establish who can spend. Unknown answers remain explicit. |
| Which coins changed? | **Transactions** shows known funding and tracked outputs. Choose an outpoint to inspect indexed inputs and outputs. Missing intermediate states, fees and executed branches may be unavailable. |
| What was checked? | **Verification** separates the creator's signature, file hashes, script commitment and address. Use **Check all website files** to fetch and verify the actual contents. |
| What should I save? | **Recovery** explains what else a spender needs. Keep your separate [recovery kit](https://github.com/CovexStudio/covex-recovery#which-file-do-you-have). |

A matching creator signature links a key to a publication message containing the record digest. It does not identify a person or assure the behavior of their code. Compare the compiler result with the redeem bytes, then compare the derived lock with the actual output. The current spend still needs a valid witness and transaction context. An indexed transaction alone cannot prove finality.

Older events can lack a Studio interface, source, compiler identity or a complete transaction history. The inspector does not generate substitutes for missing material.

## Remix a project

1. Choose **Remix → Create local draft**. Covex checks the signed publication, source digest, manifest and website files, then opens a separate draft in Build. No funds or approvals transfer.
2. Check permission to reuse the work. Inspect the read-only **Page source**, then review the SilverScript, constructor values, participants, recipients, amounts, deadlines and external calls. The code can still name the original creator.
3. Edit the covenant in Build and choose **Compile rules**. Compare the resulting address with your expected script. Test successful and rejected spends independently. The remix review alone cannot establish spendability.
4. Choose **Save and review funding** only after reviewing the copy. A remix requires a new output even if you intend to change only the website. Save recovery material before approving any funding.
5. Node acceptance opens the new Studio workspace. Edit the copied files there, preview the design and publish separately. Review all scripts before signing in to run them. The original coin and event remain independent.

The automatic importer accepts one contract and one matching root, no declared external attesters and a text interface with `index.html` at its root. The limits are 128 files and 1 MiB total. Recreate automated actions separately. For linked contracts or binary assets use **Download application** to keep the files together. Do not remove a dependency just to pass the importer.

## Check an application archive

Extract the ZIP into an empty directory. Review code as text before running anything. The archive is public source material. It cannot authorize a spend or replace a recovery kit.

| File | What to check |
| --- | --- |
| `project.json` | Exact canonical record. Compare its SHA-256 with the digest in the independently obtained signed publication. |
| `verification.json` | Revision, interface version, public creator information, message, signature and recorded compiler outputs. |
| `covenant.sil` and available `redeem-script.hex` | Contract source and recorded bytes. Linked contracts have numbered directories under `contracts/`. |
| `application/` | Original public interface files. Compare each file hash with its recorded manifest entry before reuse. |

From the extracted directory, run `sha256sum project.json` on Linux or `shasum -a 256 project.json` on macOS. On Windows use `Get-FileHash .\project.json -Algorithm SHA256`. Compare with a separately trusted publication digest. A matching pair of files from a single download only demonstrates internal consistency.

## Read the public record

Use a published project ID from the URL. Fetch the record before requesting files. Supply the current interface version and the exact manifest path, encoding each path segment. A revision change or unavailable file requires reloading the record. Never join files from different revisions.

- `GET /api/platform/projects/{id}` returns the project record and publication evidence.
- `GET /api/platform/projects/{id}/source/{version}/{path}` returns inspectable text.
- `GET /api/platform/projects/{id}/asset/{version}/{path}` returns downloadable asset bytes.
- `GET /api/platform/projects/{id}/embed` exposes the [public card](event-embed.md) for a listed event.

See the [verification and archive code](../frontend/src/lib/platform/publication.js), [independent draft importer](../frontend/src/lib/platform/remixDraft.js) and [publication handlers](../backend/src/platform.rs).

## Check a historical output

The **Verify** view identifies the transaction and its exact output index. A repeated script in another output is insufficient. For releases that put constructor values into the script, the inspector checks the published source bytes, rebuilds with the recorded values and pinned compiler, then compares the P2SH lock against the indexed funding output. A match for one instance does not validate any other configuration. A recorded value gives the amount of that output. Verify the current UTXO separately before preparing a spend.

An archived event can lack its compiler, constructor values, registration source or previous output index. In that case the inspector leaves the corresponding check unresolved. The transaction view follows references only while it can identify the relevant previous output. It does not infer a branch, a fee or the continued existence of an output from a matching script alone.

For a reproducible registry build, the optional `COVEX_CHESS_SOURCE_DIR` must point to a dedicated archive of the exact source files and constructors pinned by the registry. The standalone public checkout can inspect the available metadata without that archive. The build rejects substituted source, incomplete tables and failed compiler checks if an explicit archive was requested.
