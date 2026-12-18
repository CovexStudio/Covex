# Contributing to Covex

Start with the [local setup](README.md#run-the-site-locally), [developer guide](docs/index.md) and [test instructions](docs/testing.md). Use a clean, disposable environment. Keep real funds, production database connections and wallet credentials out of tests.

## Report a problem

Include the affected route, browser, viewport, build revision, steps to reproduce and expected behavior. Use a minimal synthetic example. Remove secrets, account identifiers, signed transactions, private recovery kits and identifying screenshots from public reports.

## Propose a change

For a new covenant primitive, discuss the intended rule and its failure cases before substantial implementation. Explain which checks the script enforces, which checks the UI performs and which outcomes depend on a third party. Provide the redeem script, a satisfier, a working example and a failing example.

- **Consensus and compilation** — Exercise the reference engine. Check every reachable branch, including altered outputs, signatures, lock values and any relevant size limit. Update the [capability matrix](docs/kaspa-capability-matrix.md) and [covenant support guide](docs/covenant-support.md) when applicable.
- **Transactions** — Test amount precision, witness assembly, fee and change, explicit approval, cancellation, stale replies and submission uncertainty. Preserve the separation between publishing a page and authorizing a spend.
- **Wallet** — Check both shared source trees with the [parity script](frontend/scripts/check-wallet-parity.mjs). No server-side signing, fallback key or approval bypass. External resolver signatures must come from the configured identity.
- **Recovery** — Keep the catalog, claimability matrix and supported builder paths consistent. Add byte-for-byte satisfier checks for the relevant branches.
- **Interface** — Include desktop and narrow-screen evidence. Test keyboard operation, touch, loading, errors and recovery. Use the [design system](docs/design-system.md) and [documentation artwork guide](docs/guide-artwork.md).

## Submit for review

Use focused changes and include the reason, affected components, tests executed, known limitations and any migration or rollback considerations. Open a pull request from your fork. Be direct and respectful when reviewing a script, its tests and the explanation that a user will see.
