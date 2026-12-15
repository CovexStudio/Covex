# Backend

Rust service (`covex-backend`) behind covex.studio. Axum HTTP, a Postgres index of covenant coins, the SilverScript compile route, and the transaction builders the site reviews before a wallet signs.

The process refuses to boot if a signing key is present in the environment. Keys stay in the visitor's wallet.

Run notes are in [docs/HANDBOOK.md](../docs/HANDBOOK.md). The engine samples live under `toccata-engine/`.
