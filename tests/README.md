# Tests

Checks that do not live inside `frontend/` or `backend/`. Frontend tests run with Vitest from `frontend/`. Backend tests run with `cargo test` from `backend/`.

The fixtures under `fixtures/` are the bytes those other suites grade against.

| File | What it pins |
|---|---|
| `sighash_vector.json` | The 16-field Schnorr message. |
| `redeem_golden.json` | Redeem script bytes. |
| `satisfier_golden.json` | The pushes that satisfy those scripts. |
| `wallet-core-send.json` | A plain send. |
| `wallet-covenant-deploy.json` | The unsigned funding transaction. |
| `wallet-covenant-hashlock.json` | A hashlock spend. |
| `wallet-covenant-hashlock-2in.json` | The same kind of spend, with two inputs. |

`wallet/w2-setup-flow.mjs` walks the setup flow against `w2-history-fixture.json`.
