# Compare compiler output offline

[Compiler replay](../scripts/check-compiler-compatibility.py) compares two fixed toolchains on identical input bytes. Use this check before considering a compiler change. It never replaces a compiler or rewrites a fixture. A matching result establishes artifact equality for those inputs only. Execution, signing, recovery and network acceptance need separate tests.

## Run locally

Use Linux with Python 3.10 or later, util-linux and an executable private temporary filesystem. Set absolute paths in the shell for these variables. The script checks the full SHA-256 digests in `PINS` before running private copies of the binaries.

| Variable | Required for | Binary |
| --- | --- | --- |
| `SILVERC_PATH` | All runs | Historical local SilverScript 1.0.0 build (distinct from the upstream release binary) |
| `CANDIDATE_SILVERC_PATH` | All runs | Candidate [SilverScript 1.0.3](https://github.com/kaspanet/silverscript/releases/tag/v1.0.3) |
| `ARGENTC_PATH` | Argent inputs | Historical Argent lowering |
| `CANDIDATE_ARGENTC_PATH` | Argent inputs | Pinned local release-mode build of [Argent revision 0c688a1](https://github.com/argent-lang/argent/tree/0c688a1fe1f05f26bfb6048f76dbc774fe02e660) |

A different local build can have another digest even at the same revision. Review the build provenance and pin changes independently. The version string in SilverScript's artifact describes the language and cannot identify the executable.

From the repository root, isolate the run in a private network namespace or equivalent offline environment.

```sh
umask 077
python3 -IB scripts/check-compiler-compatibility.selftest.py
unshare -Urn python3 -IB scripts/check-compiler-compatibility.py
```

Every run starts with [eight historical fixtures](../backend/toccata-engine/samples/phase1) in the order listed by `KINDS`. It validates original source hashes and compares historical output to each recorded redeem script. Append trusted local fixture paths in the desired order. Pass a standalone `.sil` or `.ag` file for a contract with no constructor arguments. For constructor arguments or a recorded lock, pass a directory containing exactly one `source.sil` or `source.ag`, an optional `ctor.json` array and an optional `redeem.hex`. The latter contains the entire redeem script in hex.

The following optional example uses the existing public test vault and a synthetic constructor from the single-signature fixture. It leaves the temporary input and report in a private directory for inspection.

```sh
umask 077
fixture=$(mktemp -d)
node --input-type=module - "$fixture" <<'JS'
import { writeFileSync, copyFileSync } from 'node:fs'
import { FIXTURE_ARGENT } from './frontend/src/lib/__tests__/fixtures/argentExamples.fixture.js'
const dir = process.argv[2]
writeFileSync(dir + '/source.ag', FIXTURE_ARGENT.find(x => x.id === 'argent-vault').source)
copyFileSync('backend/toccata-engine/samples/phase1/singlesig/ctor.json', dir + '/ctor.json')
JS
unshare -Urn python3 -IB scripts/check-compiler-compatibility.py "$fixture" > "$fixture/report.json"
```

With the listed pins, the vault example returns 1 for changed lowering. The eight historical fixtures alone return 0.

## Read the gate

A differing redeem script has a zero-based byte position under `first_difference_offsets`. For unequal lengths with a common prefix, the position is the length of the shorter script. The report distinguishes changes between compilers from a mismatch with the historical fixture. It omits script contents and source paths.

| Exit | Meaning |
| --- | --- |
| 0 | All inputs match the recorded locks where supplied and every compared field matches across toolchains. |
| 1 | At least one difference needs review. `review_lowering` isolates a generated SilverScript text change. `mismatch` identifies other differences, including any historical lock mismatch. |
| 2 | Evidence is incomplete. Check the stage and error category. Missing or unexpected compiler binaries stop the run. |

Each numbered case reports exact source and constructor digests and, for Argent, the generated SilverScript digest and a canonical manifest digest. Comparison covers the contract name, entries including dispatch tags and parameter order, structs, runtime state, state span, template hash, redeem length and bytes, and the derived P2SH locking script. Binary fields use SHA-256 of their exact bytes. JSON structures use SHA-256 of compact UTF-8 JSON with sorted object keys and preserved array order. Compiler version metadata is reported separately. Temporary source paths are excluded.

The runner accepts single-file, import-free inputs up to 64 KiB, a single Argent actor and a single schema-1 portable contract per artifact. Duplicate JSON keys, ambiguous contracts, malformed bytes and out-of-range state spans stop that case. Child processes run serially with a 20-second timeout, 256 MiB address-space limit and 8 MiB per-file limit. Use trusted local fixtures only. The runner omits source, names, paths, argument values and raw compiler diagnostics from the report. Keep even the digests private because they can identify a known input.

## Observed comparison

An isolated replay covered the eight historical contracts, 89 SilverScript operation fixtures, 89 corresponding Argent actors and two public Argent examples with constructor arguments. All 188 produced matching ABI, state, template, redeem and P2SH results across the pinned pairs. The 91 Argent cases all had different generated text and matching manifests. Preserve historical compiler identities and original lowering records. This result leaves the compiler transition open for review.

## Protocol changes

Use the [versioned review procedure](protocol-readiness.md) to compare both interpreters, exercise the disabled operations and bind the results to the frozen candidate before promotion.
