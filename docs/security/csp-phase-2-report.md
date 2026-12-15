# CSP track - phase 2 report (the policy derived from the measurement, and the tools variant that unbroke production)

Phase: 2 of the CSP track. Session date: 2026-09-05. Oracle: a test asserts EVERY directive
value appears in the phase 0 measurement and every measured origin appears in some directive,
both directions; report-only violations collected in the browser across all routes number
ZERO; watched red by removing one measured origin and seeing violations appear; the full local
gate green.

ENFORCEMENT OVERTOOK THIS PHASE, AND FOUND WHAT IT WAS FOR. While this work was in flight a
parallel track promoted the policy to enforcing on 2026-09-06 (main, `70e32df`), with its own
evidence, and it is kept here byte for byte for the site and embed variants. It shipped without
a variant for the two static pages under `/tools/`, and served the app shell's policy there.
Measured against the live site the same morning, read-only, with the policy enforcing:

    /tools/cold-recovery/covex-cold-recovery.html -> HTTP 200
      enforced refusals: script-src-elem inline (x2)
      page state: window.__KASPA_WASM__ undefined, window.initWasm undefined
    /tools/daa/index.html -> HTTP 200
      enforced refusals: script-src-elem inline
      page state: output EMPTY, 0 preset buttons
    / -> HTTP 200
      enforced refusals: none

The offline cold-recovery signer could not initialize at all: that is the
recover-without-Covex path, and it was broken in production. The `tools` variant below is the
fix. The app itself was unaffected, which is why nothing else caught it.

What this phase enforces is therefore exactly what the parallel track proved, plus the tool
pages' own hashes and `blob:` where their policy applies. The REPORT-ONLY twin is the
tightening the measurement supports (split style directives) and now names a sink, so it
reports the next step rather than repeating today.

## What landed

- `deploy/security-headers.mjs` - the report-only policy is now DERIVED: every value traces to
  a line of `docs/security/asset-graph.local.json`. A third variant, `tools`, serves the two
  static tool pages under `/tools/` with their own hashes, `blob:` for the signer's glue import
  and `'wasm-unsafe-eval'`, so neither the app's policy nor the tools' carries the other's
  needs. Script has no 'unsafe-inline' and no 'unsafe-eval' anywhere. Style is split:
  `style-src-elem` hashed plus the font provider, `style-src-attr` a narrow 'unsafe-inline'
  (markup-written style attributes exist only on the tool pages and inside creator content;
  styles React sets through the CSSOM are not governed by any policy), and a legacy `style-src`
  fallback with 'unsafe-inline' and no hash, because a hash beside 'unsafe-inline' silently
  disables it.
- `deploy/nginx-covex-site.conf` and `-staging.conf` - a new `location ^~ /tools/` block per
  config carrying the `tools` variant, rendered by the phase 1 renderer.
- Two page fixes, the only unhashable inline handlers the measurement found: the DAA tool's
  copy button (an inline handler embedding a runtime number) and the app shell's error banner
  (an inline handler written from a string) now attach listeners instead. The shell's second
  inline script hash moved with it.
- `scripts/check-csp-traces-measurement.mjs` and its selftest - the both-directions test.
- `scripts/check-csp-candidate-e2e.sh` and its selftest - the measurement's new `--candidate`
  mode attaches the candidate (per variant) to every page in a real browser and the gate demands
  zero enforceable violations; the selftest removes the DAG frame origin and demands the browser
  report it on every app page.
- `scripts/check-csp-inline-hashes.mjs` (the parallel track's gate) - grades every served page
  for stale pins, not the shell alone, so the tool pages' pins are not read as stale.
- The phase 0 measurement regenerated on this tree (new hashes, the new location in the edge
  inventory, no handler attributes anywhere) and its rendered view.

## Every directive value, traced

Read `deploy/security-headers.mjs` beside `docs/security/ASSET-GRAPH.md`. In short, for the
`site` variant:

| Directive | Value | Measured line |
|---|---|---|
| script-src | 'self', 'wasm-unsafe-eval', two shell hashes | every page loads same-origin scripts; the entry chunk compiles WebAssembly (static API count); the two executable inline scripts of the shell (hash cross-check clean on 40 pages) |
| style-src-elem | 'self', fonts.googleapis.com, one shell hash | the font stylesheet on 38 pages; the shell's one inline style element |
| style-src-attr | 'unsafe-inline' | markup-written style attributes on the tool pages and inside creator content |
| img-src | 'self', data: | the creator-page fixture's data: image inside its srcdoc frame |
| font-src | 'self', fonts.gstatic.com | font files on 37 production pages |
| connect-src | 'self', api.kaspa.org, wss://api.kaspa.org, wss://kas.fyi | the chain API on the explorer and covenant pages; the two sockets as literals of the fallback broadcast path in the shipped code |
| frame-src | 'self', kgi.kaspad.net, youtube-nocookie.com, player.vimeo.com | the DAG frame on 37 pages; the two video hosts as literals in the page designer's block catalogue |
| worker-src | 'self', blob: | the signer chunk spawns a worker from a blob URL; the service worker registers from the entry chunk |
| manifest-src | 'self' | the manifest link in the shell |
| report-uri, report-to | /api/csp-report, the `csp` group | not a source: the sink phase 3 collects into (the traces gate checks only that the path is same-origin) |

And for `tools`, the same policy plus what those two pages need and nothing else: the signer's
module and classic script hashes and the DAA page's script hash, and `blob:` in script-src for
the glue the signer imports from a blob URL it creates itself (observed as a blob script URL in
the measurement, and refused in production before this variant existed).

Three values in the enforced body are kept from the promoted policy although no page load
reaches them, because that policy is proven and this phase does not relitigate it:
`https://api.covex.studio` in connect-src (production serves the API same-origin), and `blob:`
in img-src and frame-src. The report-only twin is where the tightening is proposed; the sink is
what will say whether anything needs them.

## The oracle seen red before trusted (verbatim)

    $ bash scripts/check-csp-traces-measurement.selftest.sh
    ok   [origin nobody measured planted in connect-src]: red, exit 1
    ok   [measured origin removed from frame-src]: red, exit 1
    ok   ['unsafe-inline' planted in script-src]: red, exit 1
    ok   [hash nobody measured planted in script-src]: red, exit 1
    ok   [measurement missing]: red, exit 2, cannot verify
    ok   [real tree]: green
    SELFTEST PASS: five refusal paths seen red, the policy and the measurement trace both ways.

    $ node scripts/check-csp-traces-measurement.mjs
    OK: 105 policy values and measured origins traced both ways across 3 variants (41 measured pages, 35 origin literals in the shipped code).

The traces gate went red for real twice before it went green, and both were the gate being
right: the first candidate carried the embed variant's `img-src data:` with its evidence
measured on a site page (fixed: the site and embed variants serve one application and now share
evidence), and an SVG namespace identifier in the sources was read as an image load (fixed: the
origins ledger's navigation-only declarations cover a host under either scheme).

    $ bash scripts/check-csp-candidate-e2e.selftest.sh
    ok   [DAG frame origin removed from the candidate]: red, exit 1, 38 pages reported the frame
    ok   [real candidate]: green
    SELFTEST PASS: the browser reported the removed origin on every page, and zero enforceable violations under the real candidate.

The browser leg also went red for real before it went green, and found what the static leg
could not: a second inline style element on the covenant page (a constant rule a component emits
to hide the build-steps rail; now hashed), creator content's inline style inside the srcdoc
frame (a known shape the exception list had missed), and the DAA page's absolute production URL
reading as cross-origin on a local preview (now recognized as the site's own origin). The
measurement's two-run stability check held throughout:

    ok   [two measurements of the same pages]: identical canonical sections
    OK: asset graph matches its measurement (REGENERATION SUPPLIED, NOT PERFORMED: ...): 35 route(s), 3 static page(s), 3 variant(s), 5 distinct governed origin(s); every router route and every served page measured; generator carries none of the 99 canaries.

## What the candidate reports in the browser, page by page

    $ bash scripts/check-csp-candidate-e2e.sh --out evidence/csp-phase-2/candidate-e2e.json
      known exception (creator srcdoc content, owner-queued): /covenant/:id#creator-page: script-src-elem inline
      known exception (creator srcdoc content, owner-queued): /covenant/:id#creator-page: style-src-elem inline
      self, written absolute (the origin of the site itself, cross-origin only on a local preview): /tools/daa/index.html: connect-src https://covex.studio
    OK: the candidate reports zero enforceable violations across 41 pages (2 known creator-content exception(s) inside the fixture srcdoc frame, 1 absolute self reference(s)).

Forty-one pages, every route the router registers, every static page and the three variants,
each loaded in Chromium with the candidate attached for its variant. The measurement itself is
archived beside this line's log under the harness root's `evidence/csp-phase-2/` directory.

## Still open, and said plainly

- Creator-authored covenant pages: their srcdoc frames inherit the policy; an inline script and
  an inline handler inside one are blocked by any hash-pinned script-src. No live covenant in the
  first 200 the API lists carries creator HTML today. The fixture's violations are printed by
  the e2e gate as a named exception, not hidden. The decision (a separate origin or a sandbox
  with its own policy) is queued for the owner and is a phase 4 blocker.
- Loads behind a user action (wallet connection, signing, the fallback broadcast socket) are
  named by the static rows and permitted by the policy, and are not exercised by a page load.
  Phase 4's browser journeys must exercise them under enforcement.
- The unfurl document's inline redirect script is served only to link-preview fetchers, which
  do not execute it; under report-only it will report once per fetch. A backend change to a
  meta refresh would silence it; not made here.
- The report-only policy still names no report sink, so production collects nothing until
  phase 3 lands the collector. The browser-side evidence in this report is the substitute
  until then.

## Landed

Together with phases 1 and 3, in one land through `ops/land.ps1` (current `main` merged into
the branch first, the frontend rebuilt, the measurement regenerated on the merged tree, every
gate above rerun green). The land record with the merge commit and its `gate-pass` tag, the
full gate log, and the candidate run's measurement are archived outside the repository under the
harness root's `evidence/csp-phase-2/` directory.
