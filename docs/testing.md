# Phase 1 release checks

Use sibling main checkouts, Node 22, locked dependencies and isolated identities. The wallet repository uses the Covex frontend harness. Verify the shared tree before testing. Avoid production wallets, fund-bearing keys and production database URLs.

```sh
cd frontend
npm ci
node scripts/check-wallet-parity.mjs
npm test -- --maxWorkers=6
npm run build:webwallet
npm run build:extension
npm run build
node scripts/route-meta-shells.mjs dist --with-root
node scripts/check-shell-budget.mjs dist
node scripts/check-build-workspace.mjs
node ../scripts/check-csp-inline-hashes.mjs
bash ../scripts/check-security-headers-parity.sh
ENGINES="chromium firefox webkit" node scripts/check-project-recovery.mjs
node scripts/check-no-undef.mjs
node scripts/check-render-routes.mjs dist
node scripts/check-phase1-mobile.mjs
node scripts/check-wallet-review.mjs chromium firefox webkit
node scripts/check-spend-recovery.mjs chromium firefox webkit
node scripts/check-phase1-pages.mjs
```

The build produces release metadata. Keep it out of source commits. Playwright needs all three browsers and their system libraries. The layout runner simulates unavailable services locally, checks twelve widths and two landscape sizes and saves reports outside the repository. Use `--public` only for low-volume GET checks. A successful layout run establishes page rendering and width constraints. Review the screenshots separately.

Run the backend in an isolated environment with a disposable migrated PostgreSQL instance and the reference fixtures mounted. Set `SILVERC_PATH` to the verified compiler. Serialize tests that share database state. Review the repository's ignored tests separately.

```sh
cd backend
cargo test --locked -- --test-threads=1
cargo build --locked --release
cd toccata-engine
cargo test --locked
cargo build --locked
cd ../..
python3 scripts/check-phase1-opcodes.py "$RUSTY_KASPA_210/crypto/txscript/src/opcodes/mod.rs" --check --engine backend/toccata-engine/target/debug/toccata-exec
```

See [the matrix](kaspa-capability-matrix.md) for native reference checks. An isolated wallet test uses a mock relay and test keys. It cannot certify mainnet acceptance, physical mobile handoff, installed PWA recovery or extension-store distribution. Public verification should only read health, metadata, assets, public contracts, provider data and node information.
