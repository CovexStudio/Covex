# Generated, not written

Everything in this directory is produced by a script and committed. **Nothing here is edited by
hand, and a hand edit is exactly what the gate catches.**

| File | Source | Written by |
|---|---|---|
| `covenant-atlas.json` | `docs/covenant-lab/covenant-atlas.json`, byte for byte | [`../../scripts/generate-atlas-data.mjs`](../../scripts/generate-atlas-data.mjs) |
| `covenant-atlas.core.json` | the same document with exactly one key removed, `opcodes.table` | the same script |

`docs/covenant-lab/covenant-atlas.json` is the source of truth. It is itself generated, by
`scripts/generate-covenant-atlas.mjs`, out of eight backend and frontend sources, and
`scripts/check-covenant-atlas-drift.sh` regenerates it and byte-compares it on every gate run.

`scripts/check-atlas-frontend-copy.sh` holds this directory to the same standard:

1. `covenant-atlas.json` is compared with the source document directly, byte for byte. One
   character apart is a red gate.
2. both files are regenerated from the source into a scratch directory and byte-compared, so a
   stale copy after the Atlas moved, or a generator change without a regeneration, is red too.
3. no covenant kind, builder variant or opcode name may appear as a quoted literal in the page
   that renders this data. A page that types a name has stopped being generated from the
   document, whatever it happens to render.

`scripts/check-atlas-frontend-copy.selftest.sh` plants a one-character edit in each file and
watches the gate go red before the gate is trusted, per AGENTS.md rule 6.

To regenerate after the Atlas moves:

```bash
node frontend/scripts/generate-atlas-data.mjs
```

The frontend build runs that for you (`npm run build` triggers the `prebuild` script), so a build
on a stale tree fixes the copies and leaves them as a visible diff rather than shipping a stale
page.

## Why the split

The opcode table is a little over half of the document by size. `covenant-atlas.core.json` is
imported statically by `/atlas`, so it ships in that route's chunk; the byte-for-byte copy is
imported dynamically, and only when a reader opens the opcode table. A visitor who came to find
out which covenant kinds the live network accepts today never downloads it.
