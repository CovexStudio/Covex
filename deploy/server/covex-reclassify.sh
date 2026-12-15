#!/bin/bash
# covex-reclassify.sh - the timer-run entry point for the archival covenant
# reclassification. Thin ON PURPOSE: the mapping, the guards, the retraction cap and
# the single-run lock all live in deploy/reclassify-covenants.sh inside the repo, so
# the timer and a hand run execute byte-identical logic. This wrapper only answers
# one question the repo script cannot: WHERE is the verified checkout on this box.
#
# The checkout is the autodeploy's build tree, which covex-autodeploy.sh only ever
# leaves at a gate-pass-tagged commit. Running from it means a timer fire always
# executes the exact script the gate graded, never a stale copy in /usr/local/sbin -
# the drift between an installed copy and the repo is precisely the rot this avoids.
#
# Exit: the repo script's own exit code (0 done, 6 retraction cap refused, 7 lock
# held, ...), or 2 when there is no checkout to run from. Every non-zero exit fails
# covex-reclassify.service, and OnFailure= raises a tracked issue with the journal.
set -euo pipefail

REPO="${COVEX_RECLASSIFY_REPO:-/var/lib/covex-autodeploy/build/repo}"
SCRIPT="$REPO/deploy/reclassify-covenants.sh"

if [ ! -f "$SCRIPT" ]; then
  echo "CANNOT RUN: $SCRIPT does not exist. Either the autodeploy has never built on this"
  echo "  box (see /var/lib/covex-autodeploy/last-run.txt) or the checkout predates the"
  echo "  reclassification work. Nothing was classified. (exit 2)"
  exit 2
fi

cd "$REPO"
exec bash "$SCRIPT"
