# Historical backend test inputs

The regular release tests read a private reference snapshot. The public checkout contains the reviewed spend, funding and tier vectors. The other inputs are historical observations for local comparisons. Obtain the reviewed snapshot from the project maintainer. Keep it outside Git and outside every deployment directory.

The snapshot has 65 regular files. Its top level contains the three tracked JSON files and two historical table registries. The event template directory contains its registry and ten SilverScript files. The legacy directory contains its registry, two event records and 46 SilverScript files. Omit backup copies and transaction files. Preserve byte encoding and line endings. Only the aggregate digests appear in the checker. A digest check detects drift. The origin of the snapshot and the compiler must be reviewed separately.

## Check the inputs

Run these commands from the site repository in the isolated Linux lab. Use absolute paths to real files. The checker refuses links, renames, unreviewed content and unexpected directories. It reads the compiler without launching it.

```bash
python3 -B scripts/check-reference-fixtures.py --selftest
python3 -B scripts/check-reference-fixtures.py \
    --fixtures "$COVEX_REFERENCE_FIXTURES" --silverc "$SILVERC_PATH"
```

## Run the release tests

Use a fresh user and network namespace, an isolated writable build directory and a temporary PostgreSQL database on loopback. Keep the environment free of provider settings and operational credentials. Linux requires permission to create a nested mount namespace inside the lab. Only loopback and an optional isolated dummy interface named `testonly` belong there.

```bash
export COVEX_REFERENCE_FIXTURES SILVERC_PATH
export CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_RUNNER="$PWD/scripts/run-reference-test.sh"
export RUST_TEST_THREADS=1
node scripts/critical-execution.mjs backend
```

The example targets Linux x86-64. The runner mounts and checks the snapshot read-only for each executable. Its mount disappears with that process. The source checkout stays clean for the [four-suite verification](testing.md). Retain stderr with the Cargo results. Missing reference data is an incomplete verification. A separate private-source configuration needs its own modules and vectors. This snapshot covers the regular build only.

A fixture revision needs independent review of its source, affected outputs and corresponding test changes. Never regenerate expected hashes merely because the current inputs differ.
