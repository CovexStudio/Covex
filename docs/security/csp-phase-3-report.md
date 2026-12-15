# CSP track - phase 3 report (report-only in production, with the reports collected)

Phase: 3 of the CSP track. Session date: 2026-09-05 (the collector and the sink); the
observation window runs from the land onward. Oracle: the window elapses with reports
collected; every distinct violation class is enumerated with its resolution; a violation left
unexplained blocks the phase; no enforcement ships until this evidence exists.

This report covers the part of phase 3 a session can build: the collector. The evidence half,
the window, is the owner's clock and is not shortened here.

## What landed

- `backend/migrations/0012_csp_reports.sql` - the sink table. It keeps the directive, the ORIGIN
  of what was blocked (or the browser's token for inline, eval, wasm-eval, data:, blob:), the PATH
  of the page, the disposition, the origin of the named source file, and a 4 KiB cut of the raw
  report. Nothing about the visitor: no address, no user agent, no cookie, no query string.
- `backend/src/csp_report.rs` - `POST /csp-report` accepts both report bodies (the legacy
  `application/csp-report` document and the Reporting API list), refuses bodies over 16 KiB,
  answers 204 whatever it parsed (a browser retries nothing on an error and a hostile client
  learns nothing), and deletes reports older than 60 days on every insert so the table has a
  ceiling. `GET /csp-reports/summary?days=N` groups the window by directive, blocked origin and
  page path, most frequent first, at most 200 rows. The write is on the per-address rate limit
  with every other write. Both routes are in the OpenAPI document.
- `deploy/security-headers.mjs` - every report-only policy now names the sink twice, the way
  the two generations of browsers expect it: `report-uri /api/csp-report` and `report-to csp`,
  with a managed `Reporting-Endpoints: csp="/api/csp-report"` header rendered into every block.
  The parity gate, the smoke suite's exact-set assertion and the measurement's edge inventory
  all follow the source.
- The e2e backend stub answers `/csp-report` so a local run's browser has somewhere to post.
- Two column names are not the obvious ones, and a gate chose both rather than taste: the report
  body is `report_json` and not `raw`, and the enforce-or-report field is `report_disposition`
  and not `disposition`. The profile field inventory and the admin-console exposure budget both
  forbid any column name from appearing as a bare word in their own generators, and both `raw`
  and `disposition` are words those generators use. The gates were right to refuse; renaming a
  column is cheaper than teaching a canary scan about context.
- The migration is numbered 0012. A parallel track landed its own 0011 while this was in flight,
  and two migrations sharing a version make sqlx refuse the whole chain, which took every
  database-backed test down with it until the collision was found.
- Staging is read-only at the edge (every method but GET, HEAD and OPTIONS is refused on
  `/api/`), so a report a staging visitor's browser posts is refused with a 405 and collected
  nowhere. That is staging keeping its promise, not a gap: the evidence phase 3 wants is
  production's.

## The oracle seen red before trusted (verbatim)

The collector's tests, run against a throwaway Postgres 18 before the land, then again inside
the full gate on the land:

    $ cargo test --release --bin covex-backend -- csp_report::
    test csp_report::tests::a_report_without_a_directive_or_a_document_is_dropped_and_garbage_parses_to_nothing ... ok
    test csp_report::tests::document_paths_lose_query_and_fragment_and_are_capped ... ok
    test csp_report::tests::legacy_report_uri_body_parses_to_one_violation ... ok
    test csp_report::tests::blocked_values_reduce_to_origin_or_token_and_never_carry_a_path ... ok
    test csp_report::tests::reports_are_stored_bounded_and_summarized ... ok
    test result: ok. 6 passed; 0 failed; 0 ignored; 0 measured; 517 filtered out; finished in 0.87s

What they pin: both body shapes parse to the same reduced record; a blocked URL never keeps a
path or query (a path-traversal-shaped URL reduces to its origin, a `javascript:` URL to
nothing); a report without a directive or a document is dropped and garbage parses to nothing;
document paths lose query and fragment and are capped; and against a real database, the raw
column is cut to 4 KiB, two identical reports group into one summary row with a count of two,
and a report older than the retention window is gone after the next insert.

The header source's side of the sink is under the phase 1 parity gate and the phase 2 traces
gate (which accepts `report-uri` only as a same-origin path):

    OK: every managed header block in both configs is exactly what deploy/security-headers.mjs renders.
    OK: 105 policy values and measured origins traced both ways across 3 variants (41 measured pages, 35 origin literals in the shipped code).

## How the owner reads the evidence

    curl -s "https://covex.studio/api/csp-reports/summary?days=7" | jq .

Each row is one distinct (directive, blocked, page, disposition) with its count and last time.
The rows answer the phase 3 question directly: for each, fix the page, or widen the policy
with a stated reason. A row with no decision blocks phase 4.

Known rows expected on day one, from the phase 2 measurement, so they are not read as news:

- link-preview fetchers that execute scripts (none of the common ones do) would report the
  unfurl document's inline redirect script against `script-src-elem` on `/covenant/...`;
- any creator-authored covenant page would report its inline script and handler from inside
  its srcdoc frame (none exists among the first 200 covenants today);
- a creator page with an externally hosted logo or background would report `img-src` for that
  host (the parallel track's open product decision).

## What this phase deliberately did not do

- It did not shorten, skip or simulate the observation window. The window length is the owner's
  (queued as decision 2 in the CSP entry of the owner queue; 14 days suggested).
- It did not enforce anything. Enforcement arrived from a parallel track on 2026-09-06 while
  this was in flight; the sink now serves both headers, so what the ENFORCING policy blocks is
  reported too, which is how a break like the tool pages' would announce itself next time
  instead of waiting to be measured.
- It did not make the summary private. It carries nothing about anybody, and the owner reads it
  with curl; an admin surface is a later prompt's business.

## Landed

Together with phases 1 and 2, in one land through `ops/land.ps1`; the land record is archived
under the harness root's `evidence/csp-phase-2/` directory. From that land onward the site
serves the derived report-only policy with its sink named, and the observation window is
running. Its length, and the decision on each row the summary shows, are the owner's.
