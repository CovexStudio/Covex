# Ops

Two PowerShell entry points. They do not hold keys.

`ci-full.ps1` runs the full local check: Postgres, a release build of the backend, `cargo test` against that database, a frontend install, and `scripts/ci-local.sh`. Exit 2 means the check could not be verified. It is not a pass.

`land.ps1` merges a reviewed branch only after that check passes, then pushes `main`, that branch, and the tag `gate-pass/` plus the first 12 hex characters of the merge commit, using `git push --atomic`. A dry run pushes nothing. The script refuses a git identity other than the Covex Studio publish identity.
