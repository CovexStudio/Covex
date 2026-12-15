# conformance/scratch (research, R1)

Test-only covenant programs for the R1 capability audit. Never shown on the site, never deployed, never funded.
`python3 run.py` checks the pinned silverc sha256, compiles every `.sil` with `/usr/local/bin/silverc` and with `POST 127.0.0.1:3006/compile` (read-only, 4 s apart because of the rate limit), and writes `results.json`.
`run.log` is the first run (constructor-args format and syntax errors), `run2.log` the final run used in CAPABILITY_MATRIX.md.
`f37_state_array_field.ctor.manual.json` is a hand-written array constructor used for the f37 check.
