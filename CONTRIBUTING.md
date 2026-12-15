# Contributing to Covex

Thank you for your interest in contributing to Covex!

## Our Philosophy

Covex follows a strict "radical honesty + pragmatic progress" approach.

We will:
- Never claim enforcement or "trustless" features that do not yet exist.
- Clearly label what is real, what is aspirational, and what are current technical limitations.
- Use the best available tools today (script-enforced primitives plus transparent external-resolver attestation) to make useful covenants possible right now.
- Continuously push the ecosystem forward as silverc and Kaspa scripting capabilities improve.

If you are not comfortable with this level of honesty in documentation and communication, this may not be the right project for you.

## Non-negotiable: there is no server signing key

Covex is non-custodial by construction. The backend holds **no oracle key, no referee key, and no signing key of any kind**, and it exposes no endpoint that signs on a user's behalf. Server-side signing was removed outright, so there is no environment variable to set and no key material to protect.

This is enforced at boot: if `COVEX_ORACLE_KEY`, `REFEREE_KEY`, or `COVEX_REQUIRE_ORACLE_SIGNING` is present and non-empty in the environment, the backend prints a FATAL message naming the variable and exits 1 instead of starting. A stale deployment environment fails loudly rather than being silently ignored.

Do not send a PR that reintroduces a server-held signing key, a server co-sign endpoint, or a fallback to a Covex-held resolver key. An oracle-settled covenant must name an EXTERNAL resolver pubkey supplied by its creator; that resolver co-signs its own payouts, and Covex never can.

## How to Contribute

### 1. New Script-Enforced Covenant Primitives (Most Valued)

This section used to solicit new zero-knowledge circuits. The zero-knowledge tooling was
removed from the product on 2026-08-12 and the last proof-settled covenant kinds on
2026-09-07, so a circuit contributed today would have nothing to plug into. Asking for one
anyway would waste a contributor's time, which is why the section is rewritten rather than
quietly left standing.

What is genuinely most valued now is a new primitive Kaspa consensus enforces by itself:

- A redeem script the node verifies, with every branch reachable and no fund-stranding path
- An engine test against the real `kaspa-txscript` interpreter, valid-accept and tamper-reject
- A satisfier on both sides (Rust and the browser redeemer), byte-identical, with a golden test
- An honest entry in the covenant catalog, and a claim-matrix entry the cold-recovery tool builds from
- Clear honesty labeling of limitations
- Example + documentation

Please open an issue first to discuss the primitive before starting heavy implementation work.

### 2. Improvements to Existing Infrastructure

- External-resolver tooling robustness and performance (run off-platform, never on a Covex key)
- Production tooling (monitoring, deployment, migration scripts)
- Frontend experience in the Terminal (especially the resolver-resolution flow)
- Documentation and examples

### 3. Documentation & Examples

Clear, honest, well-written documentation and real-world examples are extremely valuable.

### 4. Bug Reports & Feedback

If you find issues (especially around external resolvers, proof verification, or mainnet migration), please open a detailed issue.

## Development Setup

See [section 9 "Run it" in the README](README.md#9-run-it) for how to run the stack locally, and
[.env.example](.env.example) for every variable with its default.

For backend development:
```bash
cd backend
cargo check
# Tests MUST run in release mode. A debug_assert tripwire in the vendored sighash fires in
# debug builds and produces around twenty failures that are not real bugs, so a plain
# `cargo test` here looks like a broken tree when nothing is wrong. CI runs --release.
cargo test --release
```

For frontend:
```bash
cd frontend
npm install
npm run dev
```

## Pull Request Process

1. Fork the repository and create a feature branch.
2. Make your changes.
3. Ensure `cargo check` (backend) and the frontend build pass.
4. Update documentation where relevant.
5. Open a Pull Request with a clear description of what was changed and why.
6. Be prepared to discuss honesty labeling if your contribution adds new claims about capabilities.

## Code of Conduct

Be respectful. We are building serious infrastructure. Treat the "radical honesty" principle seriously in all communication.

## Questions?

Open an issue or reach out in the project discussions.

Thank you for helping make real, honest covenants on Kaspa possible.
