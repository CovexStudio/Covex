#!/usr/bin/env bash
# covex-reclassify.selftest.sh - proves the timer entry point's two promises before a
# timer is ever allowed to trust it (rule 6):
#   1. NO CHECKOUT IS A LOUD REFUSAL: with no autodeploy build tree it exits 2 and says
#      so, never a silent zero (a timer firing into a void must alert, not tick green).
#   2. THE INNER VERDICT SURVIVES: the wrapper execs the repo script, so the repo
#      script's exit code (0 done, 6 retraction cap, 7 lock held) IS the unit's exit
#      code. A wrapper that swallowed exit 6 would mute the one alarm that asks a
#      human to look before trusting the labels again.
# No box, no database: the wrapper is pointed at throwaway fixture checkouts.
#
# Exit: 0 proven, 1 a demand failed, 2 could not observe.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WRAPPER="$HERE/covex-reclassify.sh"
[ -f "$WRAPPER" ] || { echo "SELFTEST CANNOT OBSERVE: $WRAPPER missing"; exit 2; }

WORK=$(mktemp -d "${TMPDIR:-/tmp}/covex-reclassify-wrapper-selftest.XXXXXX")
trap 'rm -rf "$WORK"' EXIT

# 1. No checkout -> exit 2, loudly.
set +e
OUT=$(COVEX_RECLASSIFY_REPO="$WORK/does-not-exist" bash "$WRAPPER" 2>&1)
CODE=$?
set -e
if [ "$CODE" != "2" ]; then
  echo "SELFTEST FAILED: missing checkout exited $CODE, demanded 2"; exit 1
fi
case "$OUT" in *"CANNOT RUN"*) : ;; *)
  echo "SELFTEST FAILED: missing checkout refused without saying why:"; echo "$OUT"; exit 1 ;;
esac

# 2. The inner script's exit code is the wrapper's exit code, for 0, 6 and 7.
for code in 0 6 7; do
  mkdir -p "$WORK/repo$code/deploy"
  printf '#!/usr/bin/env bash\nexit %s\n' "$code" > "$WORK/repo$code/deploy/reclassify-covenants.sh"
  set +e
  COVEX_RECLASSIFY_REPO="$WORK/repo$code" bash "$WRAPPER" >/dev/null 2>&1
  GOT=$?
  set -e
  if [ "$GOT" != "$code" ]; then
    echo "SELFTEST FAILED: inner exit $code surfaced as $GOT; the wrapper mutes verdicts"; exit 1
  fi
done

echo "covex-reclassify wrapper selftest: missing checkout refuses loudly; inner exits 0/6/7 all survive"
