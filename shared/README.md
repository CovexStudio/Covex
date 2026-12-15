# Shared

Files more than one program reads. The site, the backend, and the wallet still keep their own trees.

| Path | What it is |
|---|---|
| `covenant-config/` | JSON Schema, the TypeScript, the React hook, and a button that hands a config to Studio. Version 1.0. See that folder's README. |
| `covenant-actions/descriptor.schema.json` | The shape of one action a page may offer. |
| `covenant-actions/registry.json` | One entry per script shape the decompiler knows. Each entry names the witness the page has to collect. The script still decides whether the spend is valid. |
| `covenant-packs/pack.schema.json` | A data-only pack. Recognition is a set of 64-hex script commitments. Strings are size-capped. `scripts/check-covenant-packs.mjs` recomputes every commitment. |

Two JSON files sit beside those folders. One is the catalog of page shapes the site and the backend both read. The other maps a published page to one identity. Neither file is a spend authority.
