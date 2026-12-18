# Covex Phase 1 audit

The release target is the paired Covex and Covex-Wallet main trees. Historical pre-audit snapshots remain immutable. The intake deployment for this pass reported Covex `28b534ee8dc2` and wallet `63072d2d0e25`. An earlier unversioned API and divergent wallet mirror made comparisons unreliable. Release verification now uses separate commit IDs and a shared runtime parity check.

## Product map

Run `python3 scripts/inventory-phase1.py` with both checkouts. The static inventory includes 83 route declarations, including redirects, parameters, development paths and a catch-all. It identifies 41 template entries, 42 SilverScript source paths and 216 route literals across backend modules. These are source counts. Several declarations can refer to the same workflow. Generated routes, nesting and availability depend on runtime configuration.

| Product area | Review and changes | Verification boundary |
| --- | --- | --- |
| Home, discover, navigation, pricing, documentation | Network context, action hierarchy, diagram, responsive chrome, stale search result handling | Render checks, responsive samples and screenshots. No production billing. |
| Studio, composer, Sandbox, Opcode Atlas, editor | Independent compiler work directories, deadlines, diagnostics, exact constructors, stack and opcode checks | Native reference probes and sample compilation. Successful assembly cannot establish arbitrary spendability. |
| Manage, co-sign, creator, deploy, IDE | Bounded review, precise fees, signature binding, explicit consent and receipt verification | Mocked relay and wallet failures, fixture signatures, route rendering. No real deployment transaction. |
| Wallet, extension, account and hosted handoff | Identity invalidation, review acknowledgment, scoped request recovery, output reservations | Wallet shell and extension build, isolated keyring and browser engines. No live key use. |
| Chess, tic-tac-toe, raffle and game actions | Funding, replay, signing interruption, exact fees and duplicate prevention | Existing rules and transaction fixtures. Indexed version 1 spends require authoritative previous outputs. No funded match or settlement. |
| Backend and operations | Compiler isolation and exact stake parsing. Candidate binaries, paired manifests and release validation. | Isolated database suite, release checks and read-only node checks. No schema or financial worker changes. |

## Principal failures

1. An approval promise could outlive the requesting page or account. Lifecycle changes and detached wallet windows could leave an indefinite wait. Correlate requests and suspend or expire them on return. A fresh request needs a new gesture.
2. HTTP success could be interpreted as a successful spend after a failed engine check or uncertain relay. Require explicit receipt flags and the matching local ID. Preserve an unknown outcome and block automatic retries.
3. Funding paths used inconsistent mass units and could select duplicate or already reserved outpoints. Reprice the final witness, account for change and exclude pending inputs.
4. Concurrent compiles could share temporary paths. Isolate work per request, bound execution and clean up its known files.

## Coverage limits

See [testing](testing.md), [transaction lifecycle](transaction-lifecycle.md), [wallet signing](wallet-signing.md), [covenant support](covenant-support.md) and [production health](production-health.md). The route inventory is broader than the browser scenarios. A route rendering test cannot certify all forms, keyboard combinations, historical contracts or private account states. Physical Safari and Android, installed PWA lock and return, funded settlement, sustained load and real-user performance require separate evidence.
