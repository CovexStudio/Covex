# Reconcile browser and service evidence

Use a fresh, trusted checkout paired with the exact packaged frontend. Run each collector serially in a loopback-only network namespace with Chromium, the frontend dependencies and the locked Rust dependencies available offline. Keep all measurements outside source and build directories. Use a new private directory for each run. None of these commands should point at a server.

```bash
set -euo pipefail
s=scripts/feature-evidence
build=frontend/dist
: "${PRIVATE:?choose a new private evidence directory}"
mkdir -m 700 "$PRIVATE"
python3 -B "$s/studio.py" "$build" "$PRIVATE/studio"
python3 -B "$s/routes.py" "$build" "$PRIVATE/bookmarks"
python3 -B "$s/public_routes.py" "$build" "$PRIVATE/public"
python3 -B "$s/reading.py" "$build" "$PRIVATE/reading"
python3 -B "$s/console_checks.py" "$build" "$PRIVATE/console"
python3 -B "$s/author.py" "$build" "$PRIVATE/author"
python3 -B "$s/event_routes.py" "$build" "$PRIVATE/events"
python3 -B "$s/adapters.py" "$build" "$PRIVATE/adapters"
python3 -B "$s/providers.py" "$build" "$PRIVATE/providers"
CARGO_BUILD_JOBS=1 python3 -B "$s/surfaces.py" "$build" "$PRIVATE/surfaces"
CARGO_BUILD_JOBS=1 python3 -B "$s/api_outcomes.py" "$build" "$PRIVATE/api"
CARGO_BUILD_JOBS=1 python3 -B "$s/api_more.py" "$build" "$PRIVATE/published"
CARGO_BUILD_JOBS=1 python3 -B "$s/api_more_indexed.py" "$build" "$PRIVATE/indexed"
CARGO_BUILD_JOBS=1 python3 -B "$s/api_creator.py" "$build" "$PRIVATE/creator"
CARGO_BUILD_JOBS=1 python3 -B "$s/api_additional.py" "$build" "$PRIVATE/additional"
python3 -B "$s/bridge_more.py" "$build" "$PRIVATE/bridge_more"
```

Record each printed scope SHA-256 separately in the trusted execution log. Supply those original digests in the following commands. Recomputing a pin from a packet under review loses the protection against replacement.

```bash
inputs=(
  --packet "$PRIVATE/studio" "${STUDIO_SHA256:?}"
  --packet "$PRIVATE/bookmarks" "${BOOKMARKS_SHA256:?}"
  --packet "$PRIVATE/public" "${PUBLIC_SHA256:?}"
  --packet "$PRIVATE/reading" "${READING_SHA256:?}"
  --packet "$PRIVATE/console" "${CONSOLE_SHA256:?}"
  --packet "$PRIVATE/author" "${AUTHOR_SHA256:?}"
  --packet "$PRIVATE/events" "${EVENTS_SHA256:?}"
  --packet "$PRIVATE/adapters" "${ADAPTERS_SHA256:?}"
  --packet "$PRIVATE/providers" "${PROVIDERS_SHA256:?}"
  --packet "$PRIVATE/surfaces" "${SURFACES_SHA256:?}"
  --packet "$PRIVATE/api" "${API_SHA256:?}"
  --packet "$PRIVATE/published" "${PUBLISHED_SHA256:?}"
  --packet "$PRIVATE/indexed" "${INDEXED_SHA256:?}"
  --packet "$PRIVATE/creator" "${CREATOR_SHA256:?}"
  --packet "$PRIVATE/additional" "${ADDITIONAL_SHA256:?}"
  --packet "$PRIVATE/bridge_more" "${BRIDGE_MORE_SHA256:?}"
)
python3 -B "$s/api_outcomes_test.py" --packet "$PRIVATE/api" "$API_SHA256"
python3 -B "$s/api_more_test.py" --packet "$PRIVATE/published" "$PUBLISHED_SHA256"
python3 -B "$s/api_more_indexed_test.py" --packet "$PRIVATE/indexed" "$INDEXED_SHA256"
python3 -B "$s/api_creator_test.py" --packet "$PRIVATE/creator" "$CREATOR_SHA256"
python3 -B "$s/api_additional_test.py" --packet "$PRIVATE/additional" "$ADDITIONAL_SHA256"
python3 -B "$s/bridge_more_test.py" --packet "$PRIVATE/bridge_more" "$BRIDGE_MORE_SHA256" --bundle "$build"
python3 -B "$s/audit.py" "$build" "$PRIVATE/audit" "${inputs[@]}"
python3 -B "$s/audit_test.py" "$build" "${inputs[@]}"
```

The indexed, creator and additional API checks use temporary PostgreSQL clusters on private Unix sockets. Run the collectors one at a time as an unprivileged user with only loopback available, PostgreSQL tools on the path and no inherited database settings. The collectors explicitly invoke the dedicated Rust tests and reject missing results. The additional collector checks 22 handlers, database outages, concurrent Chess saves and failed approval storage. It uses existing test signatures. Keep the fixture files and raw outputs private.

The publication checks run the service router against local records. The additional bridge checks run the packaged SDK and source handlers with synthetic dependencies. They do not establish that a real provider was used or that a public page served the candidate.

The audit checks the build manifest, declarations, approved contract sets and every source, test, observation and receipt binding. It validates each packet before removing duplicate evidence. A repeated action requires identical contract and receipt pins. Keep all original packets, including the independent Studio storage control. The combined directory contains the unique catalog, receipt index, receipts, build manifest and `audit.json`. This last file lists every unchecked declaration, totals by kind and all duplicate actions.

The API collector exercises the service in a separate process with disposable fixtures and a closed database pool. It never opens a listening port. Its local receipts cannot stand in for deployment evidence. During live checks, only the explicitly allowed public documents are read. Private operations stop at the public entry page.

## Wallet interfaces

The extension probe calls the shipped page interface with an in-memory recorder. The six historical inventory keys stay stable while the reference shows only callable JavaScript names. Each method must deliver the expected arguments exactly once and propagate a refusal. The adapter probe checks the type and value of nonzero sompi amounts for five provider formats. It exercises withdrawal before dispatch, a conflicting amount in the reply and the largest safe integer. These are isolated compatibility checks. They use no connected wallet and provide no evidence of real wallet approval or settlement.

## Trusted event controls

The event packet opens direct and shared links on a 390px viewport. A creator document advertises its own rules action through the site kit. Every opened event must have one trusted Covex control in the same position, including after scrolling. The chess cases compare the populated two-clock board with an absent game on the same table. Each inspection opens the correct sheet and restores focus on Escape. Missing games and missing creator records must have zero triggers before and after scrolling. New wallet requests, writes or extra dialogs fail the observation.

Use the complete site directory, including the verified contract archive staged for the replica. A raw frontend build without the published files cannot supply contract rules for a game missing from the index. The visual suite separately interrupts and restores that lookup.

The same packet checks nine page methods through the real sandbox. It compares bridge replies with the host address, the rendered layout, the number of reachable Details controls, the open sheet and a simulated clipboard. An invalid request cannot replace the trusted button, open a wallet section or change a route value. Card reads leave the clipboard alone. An explicit copy must distinguish success from denial.

Seven more checks cover navigation data, QR markup, the host confirmation dialog and data subscriptions. A page list must exclude invalid entries and duplicates. Escape must decline the attributed prompt. A missing score must stay distinct from zero. The test clock advances through one refresh interval with an active subscription and another after cancellation. The first interval must fetch the fixture again and the second must make no further request. All traffic stays inside the isolated browser fixture.

## Editor and service checks

The authoring packet verifies persisted project contents after reopening and checks that rejected edits leave the saved project intact. The service packet runs the compiled Rust routers in memory, with a closed database and no listening port. It checks which public documents load on shared paths and whether the public router excludes operator and unmounted endpoints. These results cover the local router only. They do not establish the behavior of a deployed reverse proxy.

## Public interactions

The browser opens each case in a fresh wallet-free mobile profile. Only local fixture reads and packaged files are available. The probe checks for unexpected writes, wallet requests and dialogs. Contract expectations are reviewed separately in `public_routes.py`.

| Route | Positive measurement | Negative measurement |
| --- | --- | --- |
| Home | Keyboard shortcut focus, Explore navigation and return | Malformed import error, dismissal and focus recovery |
| Studio | Empty claim lookup with funding unavailable, return to picker | Incomplete ID rejected before lookup |
| Explore | Saved listing after reload, unknown holdings, exact refund in KAS and sompi, spent listing removed | Simulated quota failure leaves both browser storage and reopened state unsaved |
| Pricing | Exact quote, renewal and validity window, one-byte storage boundaries | Conflicting plan status suppresses payment actions, invalid size offers no action |
| Opcode directory | Search and expand a released byte, distinguish research from usable instructions | Build example filter excludes the proposed instruction and clear restores the results |
| Roadmap | Instruction selection, released byte, backlink, reload and section preservation | Conflicting parameters and stale preferences cannot activate a feature |

## Reading and recovery

The reading packet exercises a fresh desktop profile per case. Document checks follow the internal link on the page, use browser Back and inspect the restored page. The second visit deliberately interrupts that page's JavaScript module with HTTP 503. It requires the public recovery panel, a working reload after service returns and restoration of the original path, section and heading. Reading any of these pages must leave legal acceptance untouched.

| Reading path | Required outcome |
| --- | --- |
| About, How Covex works and Whitepaper | The wallet, independent recovery and limits sections receive focus. Each leads to its intended internal destination. |
| Kaspa | The diagram is labelled as a model. Its guide link suppresses referrer information. The Docs menu opens Whitepaper. |
| Terms, Privacy and Risk | Follow links to Pricing, Risk and Terms respectively, without accepting or signing anything. |
| Developer API | A fresh GET replaces the first reply. Selecting broadcast refuses the keyboard shortcut. A subsequent GET remains usable. |
| Activity and My covenants | Reveal only synthetic records. Preserve exact amounts and browser data. Corrupt storage must remain recoverable and visibly distinct from an empty collection. |
| Recovery | A readable incomplete kit explains its missing address with signing unavailable. Invalid JSON stays editable. |
| Studio management and legacy navigation | Check the disconnected disclosure, untrusted URL parameters, claim validation, inactive funding and safe redirects from the retired game picker and publish entry. |
| Address portfolio | Keep the subtotal unchanged by filtering. A failed refresh must label the retained balance as stale. Retry must display the new exact reading. |
| Treasury | Check the mainnet address balance, confirmed inflow, receipt amount, UTC time and explorer destination. Unavailable history must never appear empty. |
| Embedded covenant | Inspect the actual frame. Unknown funding remains unverified, the destination opens separately, and a failed lookup is distinct from a missing covenant. |

The console collector measures the documentation UI separately from service handlers. It checks request paths and parameters, the compiler input, exact numeric response text and a second failed response. Signed writes and broadcast must refuse keyboard submission. Report endpoints stay outside the interactive list. Challenge generation is exercised only against isolated synthetic replies. Live inspection stops at the documentation index.

Run the separate Treasury challenge against the same artifact.

```bash
python3 -B "$s/treasury_test.py" "$build"
```

This checks large numeric tokens, address and network identity, fractional sompi, failed statistics responses and exact payment history when the legacy amount is rounded. It emits no route receipt. A failure keeps Treasury open even if the scoped packet audit succeeds. Keep the challenge output with the audit and the build manifest.

See [Studio outcomes](README.md) and [bookmark outcomes](routes.md) for additional examples. Captures apply to the observed artifact and scenarios only. The inventory is a lower bound. The audit emits only `OFFLINE` evidence. It cannot certify provenance by itself, perform live checks, make a release decision or grant credit for untested behavior. Keep the full release gate and separate independent review in place.
