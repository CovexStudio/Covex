#!/usr/bin/env bash
#   deploy/postdeploy-check.sh <public-ip> [api-origin] [site-origin] [www-origin]
# Run from somewhere that is NOT the box.
#
# Both origins default to production, so the no-argument invocation in the runbook keeps
# checking exactly what it checked before. Pass them to point the same checks at a staging
# edge without editing this file.
set -uo pipefail
IP="${1:?}"; ORIGIN="${2:-https://api.covex.studio}"; SITE="${3:-https://covex.studio}"
# The www hostname, checked by 6) below. Derived only for the production apex, because staging
# has no www variant; an explicit 4th argument overrides that for any edge that does.
WWW="${4:-}"
if [ -z "$WWW" ]; then
  case "$SITE" in "https://covex.studio") WWW="https://www.covex.studio" ;; esac
fi
fails=0; ok(){ echo "  PASS  $1"; }; bad(){ echo "  FAIL  $1"; fails=$((fails+1)); }

# 1) Private ports must be refused publicly.
for port in 3006 5432 16110 17110; do
  if timeout 5 bash -c "</dev/tcp/${IP}/${port}" 2>/dev/null; then bad "port ${port} REACHABLE"; else ok "port ${port} refused"; fi
done
# 2) 16111 (kaspad P2P) SHOULD be reachable - it is the one deliberately public app port.
if timeout 5 bash -c "</dev/tcp/${IP}/16111" 2>/dev/null; then ok "port 16111 (P2P) reachable as intended"; else bad "port 16111 not reachable - kaspad has no inbound peers"; fi
# 3) Direct-to-origin on 443 must NOT answer (the Cloudflare origin lock).
if timeout 8 bash -c "</dev/tcp/${IP}/443" 2>/dev/null; then bad "443 answers DIRECTLY - the Cloudflare origin lock is off"; else ok "443 refused direct-to-origin"; fi
# 4) Through Cloudflare it must work, with HSTS, and the API must actually answer.
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "${ORIGIN}/status")
[ "$code" = "200" ] && ok "/status 200 through CF" || bad "/status returned ${code}"
curl -sI --max-time 10 "${ORIGIN}/status" | tr -d '\r' | grep -qi '^strict-transport-security:' \
  && ok "HSTS present on the API" || bad "HSTS missing on ${ORIGIN}"
# 5) The SPA edge headers (the nginx add_header block).
curl -sI --max-time 10 "${SITE}/" | tr -d '\r' | grep -qi "frame-ancestors 'self'" \
  && ok "SPA sets frame-ancestors 'self'" || bad "SPA has no frame-ancestors"
curl -sI --max-time 10 "${SITE}/embed/x" | tr -d '\r' | grep -qi 'frame-ancestors \*' \
  && ok "/embed/ carve-out intact" || bad "/embed/ lost its frame-ancestors * carve-out"

# 6) A POST to the www hostname must reach the backend WITH ITS BODY.
#
# Until 2026-08-14 the www vhost was a bare `return 301` to the apex. A client is allowed to
# reissue a redirected POST as a bodiless GET on a 301, and every client does, so every POST
# endpoint - the money path included - answered
#   400 Failed to parse the request body as JSON: EOF while parsing a value at line 1 column 0
# for every visitor who arrived on www, while the apex was perfectly healthy. Nothing here
# noticed, because every check above this line is a GET, and a GET has no body to lose.
#
# NOTE THE ABSENT -L. Following the redirect is exactly what a browser does and exactly what
# hid this: with -L curl reproduces the bug (400) instead of reporting it (301), and without
# -L a redirect shows up as the non-200 it is. Do not "fix" this by adding -L.
if [ -n "$WWW" ]; then
  BODY=$(mktemp) || { echo "  FAIL  cannot mktemp, so the www POST check graded nothing"; fails=$((fails+1)); BODY=""; }
fi
if [ -n "$WWW" ] && [ -n "$BODY" ]; then
  PROBE='{"source":"Covenant T { Outcome::X => { VerifyPayout(a,b,c) } }"}'
  code=$(curl -s -o "$BODY" -w '%{http_code}' --max-time 20 \
           -X POST "${WWW}/api/compile" -H 'Content-Type: application/json' -d "$PROBE")
  case "$code" in
    30[0-9])
      bad "POST ${WWW}/api/compile returned ${code} - the API is REDIRECTED on www, so every
        POST body is dropped on the hop and the backend answers 400 on an empty body.
        The www vhost must proxy /api/ to the backend, not redirect it." ;;
    200)
      if grep -q '"success"[[:space:]]*:[[:space:]]*true' "$BODY"; then
        ok "POST to ${WWW}/api/compile reached the backend with its body intact"
      else
        bad "POST ${WWW}/api/compile returned 200 but not a compile result: $(head -c 200 "$BODY")"
      fi ;;
    *)
      bad "POST ${WWW}/api/compile returned ${code}: $(head -c 200 "$BODY")" ;;
  esac

  # NON-VACUITY. The assertion above is only worth something if this endpoint actually reads
  # the body: were it ever to answer 200 for an empty one, a dropped body would look identical
  # to a delivered one and this check would pass through the very outage it exists to catch.
  # So send no body and demand it is refused.
  empty=$(curl -s -o "$BODY" -w '%{http_code}' --max-time 20 \
            -X POST "${WWW}/api/compile" -H 'Content-Type: application/json' -d '')
  case "$empty" in
    200) bad "POST ${WWW}/api/compile answered 200 for an EMPTY body, so the check above proves
        nothing about the body arriving. Point the probe at an endpoint that requires one." ;;
    30[0-9]) bad "POST ${WWW}/api/compile returned ${empty} - the API is redirected on www" ;;
    *) ok "the probe is non-vacuous: an empty body to the same endpoint is refused (${empty})" ;;
  esac
  rm -f "$BODY"
elif [ -z "$WWW" ]; then
  echo "  SKIP  no www hostname for ${SITE}; pass one as the 4th argument to check it"
fi

echo; [ "$fails" -gt 0 ] && { echo "POST-DEPLOY CHECK FAILED: ${fails} problem(s)."; exit 1; }
echo "POST-DEPLOY CHECK PASSED."
