# CSP track - phase 1 report (one header source, the parity gate, the two additive headers)

Phase: 1 of the CSP track. Session date: 2026-09-05. Oracle: the parity gate is green; its
selftest plants drifts (the generated file edited, the source edited without regenerating, the
generated file deleted, and two more) and goes red on each; a live-header test asserts the served
set equals the source exactly; the full local gate is green.

This phase changes what the site serves in two additive ways only: `Permissions-Policy` and
`X-Frame-Options` are now sent. The enforcing policy and the report-only policy are carried over
from the config as it stood, so nothing else on the wire moves. The script policy stays
report-only until the track's later phases.

## What landed

- `deploy/security-headers.mjs` - the one source of the managed header set: HSTS (no preload),
  X-Content-Type-Options, X-Frame-Options (SAMEORIGIN; omitted on the embed carve-out, which
  this header cannot express), Referrer-Policy, Permissions-Policy, the enforcing CSP and the
  report-only CSP, in two variants (`site`, `embed`).
- `deploy/render-security-headers.mjs` - writes the set into every managed block of
  `deploy/nginx-covex-site.conf` and `deploy/nginx-covex-staging.conf` (`--write`), proves the
  files match (no arguments), or probes a live origin (`--probe URL`) and demands the served
  set equal the source name for name and byte for byte. The deployer installs exactly one file,
  so the headers are written into that file, not into an include it would never see. A block
  that sets ANY header is a managed block: nginx footgun 1 means a location with its own
  `add_header` inherits none of the server's, so a block carrying only Cache-Control would
  otherwise serve no security header at all. The staging config's `robots.txt` location was
  exactly that case and now carries the set.
- `scripts/check-security-headers-parity.sh` and its selftest, wired into `scripts/ci-local.sh`
  beside the other edge gate.
- `frontend/e2e/smoke/production.spec.js` - the live-header test: the served set on `/` and on
  `/embed/covenant/...` must equal the source exactly, headers the variant omits included.

## The measurement behind Permissions-Policy

Every feature the header denies has zero uses in the shipped frontend, checked on 2026-09-05 by
searching the sources for the API each feature gates:

    getUserMedia 0  geolocation 0  navigator.credentials 0  navigator.usb 0  navigator.bluetooth 0
    navigator.serial 0  PaymentRequest 0 (one function named tierPaymentRequest builds a KAS URI; not the API)
    requestFullscreen 0  wakeLock 0  DeviceMotion 0  DeviceOrientation 0  navigator.xr 0  midi 0
    navigator.hid 0  IdleDetector 0  navigator.mediaDevices 0  getBattery 0  BarcodeDetector 0
    clipboard 16 files (writeText on copy buttons) - deliberately NOT denied; its default allowlist is the page's own origin

The header defends against injected or embedded code reaching those features, not against the
site's own code; it is additive and cannot break a page.

## The oracle seen red before trusted (verbatim)

    $ bash scripts/check-security-headers-parity.selftest.sh
    ok   [generated line edited in the config]: red, exit 1
    ok   [source edited, config not re-rendered]: red, exit 1
    ok   [config missing]: red, exit 2, cannot verify
    ok   [managed block stripped of its headers]: red, exit 1
    ok   [config with no managed block]: red, exit 2, cannot verify
    ok   [real tree]: green
    SELFTEST PASS: five refusal paths seen red, green run matches the header source.

    $ bash scripts/check-security-headers-parity.sh
    ok    site: 7 managed block(s) match the source
    ok    staging: 6 managed block(s) match the source
    HEADER PARITY: PASS (13 managed blocks across 2 configs)
    OK: every managed header block in both configs is exactly what deploy/security-headers.mjs renders.

The fourth red is the one the first version of this renderer did not have: a block stripped of
its managed headers but still setting Cache-Control was treated as unmanaged and passed. The
selftest caught it; the rule became "any header makes a managed block".

The parallel track's gates on the rendered configs:

    OK: 2 executable inline script(s) ... every hash pinned in the nginx config, no stale pins.
    OK: every enforcing Content-Security-Policy in the config carries a Report-Only twin in its own block.
    (www-api-no-redirect) exit 0

## The live-header test on production

Run after the box installed this commit (`node deploy/render-security-headers.mjs --probe`),
output archived under the harness root's `evidence/csp-phase-1/` directory beside the land
record. The e2e smoke suite carries the same assertion for every future run.

## Landed

Together with phase 2, in one land: the first attempt to land this phase alone was stopped by
its author before the gate finished, because adding two headers changes the edge inventory the
phase 0 measurement records and the measurement had not been regenerated on this tree. Phase 2
regenerates it. The oracle of each phase is reported separately above and in the phase 2
report; the land record for both is in the harness root's `evidence/csp-phase-2/` directory.

## What this phase deliberately did not do

- It did not touch the API host's config (`deploy/nginx-covex-api.conf`): a different server,
  its own choices (HSTS preload, X-Frame-Options DENY), not installed by the deployer that
  installs these two.
- It did not change either policy's substance. The report-only policy the parallel track landed
  is carried into the source as data; phase 2 replaces it with one derived from the phase 0
  measurement and adds the per-location variants the two static tool pages need.
- `upgrade-insecure-requests` and HSTS `preload` remain owner decisions (queued in phase 0).
