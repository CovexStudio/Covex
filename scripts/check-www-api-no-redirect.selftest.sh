#!/usr/bin/env bash
# VERIFY THE VERIFIER for scripts/check-www-api-no-redirect.sh.
#
# The gate it proves reads an nginx config with awk brace counting, and that is a technique with
# a specific way of rotting: the extraction stops matching, every location lookup returns empty,
# and the gate reports on nothing. That happened during this gate's own development - the first
# draft's `server_of` matched the port-80 listener as well as the TLS one (the port-80 block
# names BOTH hostnames on one server_name line), the two blocks came back concatenated, the
# brace depth went negative at the first closing brace, and no location was ever found again.
# The gate went red on a config that was already correct, which is the lucky direction. The same
# fault one shade different would have gone green on a config that was broken.
#
# A second one from the same afternoon, worth writing down because it is invisible on reading:
# `\b` in a gawk regex is a BACKSPACE, not a word boundary, so `listen[[:space:]]+443\b` matched
# nothing at all and every TLS block was skipped. Both faults produce the same symptom - an empty
# set, graded confidently.
#
# So this feeds the gate broken configs and demands each one goes red, feeds it a good one and
# demands green, and separately demands that the REAL repository config is still parseable
# (not merely that it passes): a reformat that defeats the extraction must surface as
# "could not verify", never as a pass.
#
# Hermetic: fixtures are throwaway files under a temporary directory. Nothing is compiled, no
# host is reached, nothing outside that directory is touched.
#
#   bash scripts/check-www-api-no-redirect.selftest.sh
#
# Exit 0 only if every case behaved exactly as demanded.
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
CHECKER="$HERE/check-www-api-no-redirect.sh"
[ -f "$CHECKER" ] || { echo "FAIL: cannot find $CHECKER"; exit 2; }
REAL_CONF="$(cd "$HERE/.." && pwd)/deploy/nginx-covex-site.conf"

WORK=$(mktemp -d 2>/dev/null) || { echo "FAIL: mktemp -d does not work here, so nothing can be tested"; exit 2; }
trap 'rm -rf "$WORK"' EXIT

CASES=0
FAILURES=0

# ---- fixture ------------------------------------------------------------------------------------
# Structurally faithful to deploy/nginx-covex-site.conf: the same three server blocks in the same
# order, the same /api/ and /api/ws bodies on both hosts, a one-line location, and comments that
# contain braces and the word `return` - because comment stripping and brace counting are the two
# things most likely to be got wrong, and a fixture without them proves neither.
good_conf() { # <path>
  cat > "$1" <<'EOF'
limit_req_zone $binary_remote_addr zone=covex_site_api:10m rate=10r/s;

# A comment with a brace { and the word return 301 in prose, to prove neither is counted.
server {
    listen 80;
    listen [::]:80;
    server_name covex.studio www.covex.studio;
    location /.well-known/acme-challenge/ { root /var/www/html; }
    location / { return 308 https://$host$request_uri; }
}

server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name www.covex.studio;

    ssl_certificate     /etc/nginx/tls/covex.studio/fullchain.pem;
    include /etc/nginx/conf.d/cloudflare-realip.conf;
    add_header X-Content-Type-Options "nosniff" always;

    location /api/ {
        limit_req zone=covex_site_api burst=20 nodelay;
        proxy_pass http://127.0.0.1:3006/;   # trailing slash strips /api - load-bearing
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 60s;
        proxy_connect_timeout 5s;
    }

    location /api/ws {
        proxy_pass http://127.0.0.1:3006/ws;
        proxy_http_version 1.1;
        proxy_set_header Upgrade           $http_upgrade;
        proxy_set_header Connection        "upgrade";
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $remote_addr;
        proxy_read_timeout 3600s;
    }

    location / {
        return 308 https://covex.studio$request_uri;
    }
}

server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name covex.studio;

    root /var/www/covex;
    include /etc/nginx/conf.d/cloudflare-realip.conf;
    add_header X-Content-Type-Options "nosniff" always;

    location /api/ {
        limit_req zone=covex_site_api burst=20 nodelay;
        proxy_pass http://127.0.0.1:3006/;   # trailing slash strips /api - load-bearing
        proxy_http_version 1.1;
        # REPLACED, never appended - a comment here proves comments are not compared.
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 60s;
        proxy_connect_timeout 5s;
    }

    location /api/ws {
        proxy_pass http://127.0.0.1:3006/ws;
        proxy_http_version 1.1;
        proxy_set_header Upgrade           $http_upgrade;
        proxy_set_header Connection        "upgrade";
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $remote_addr;
        proxy_read_timeout 3600s;
    }

    location = /healthz { default_type text/plain; return 200 "edge-ok"; }

    location / {
        try_files $uri $uri/index.html /index.html =404;
    }
}
EOF
}

new_conf() { # <name> -> echoes the path of a fresh good fixture
  local p="$WORK/$1.conf"
  good_conf "$p"
  printf '%s' "$p"
}

# ---- case runner ----------------------------------------------------------------------------------
run_case() { # <expected: red|green|verify> <name> <conf>
  local want="$1" name="$2" conf="$3" out rc
  CASES=$((CASES + 1))
  out=$(bash "$CHECKER" "$conf" 2>&1); rc=$?
  case "$want" in
    green)  [ "$rc" -eq 0 ] && { echo "ok   [$name]: green"; return; }
            echo "FAIL [$name]: the gate went RED (exit $rc) on a config that is correct. A check"
            echo "             that always fails is as useless as one that never does." ;;
    red)    [ "$rc" -eq 1 ] && { echo "ok   [$name]: red (exit 1)"; return; }
            if [ "$rc" -eq 0 ]; then
              echo "FAIL [$name]: the gate PASSED a config that drops POST bodies on www. This is the"
              echo "             defect it exists to catch."
            else
              echo "FAIL [$name]: expected a FAIL verdict (exit 1) but got exit $rc. A 'could not"
              echo "             verify' here means the mutation defeated the extraction rather than"
              echo "             being detected by it, which is the empty-set failure this file is about."
            fi ;;
    verify) [ "$rc" -eq 2 ] && { echo "ok   [$name]: could-not-verify (exit 2)"; return; }
            echo "FAIL [$name]: expected exit 2 (graded nothing) but got exit $rc. A config this gate"
            echo "             cannot parse must never be reported as a pass." ;;
  esac
  printf '%s\n' "$out" | sed 's/^/             | /'
  FAILURES=$((FAILURES + 1))
}

echo "== verifying that the www-API-redirect gate can actually FAIL =="

# The one case that must pass. Without it the gate could be `exit 1` and look thorough.
run_case green "the corrected config: /api/ proxied on both hosts, documents 308" "$(new_conf good)"

# THE REGRESSION ITSELF, byte for byte what production served until 2026-08-14: the www block is
# a bare server-level 301 with no /api/ location at all.
c=$(new_conf regression)
perl -0pi -e 's{    location /api/ \{.*?\n    \}\n\n    location /api/ws \{.*?\n    \}\n\n    location / \{\n        return 308 https://covex\.studio\$request_uri;\n    \}\n}{    return 301 https://covex.studio\$request_uri;\n}s' "$c"
run_case red "the 2026-08-14 defect: www is a bare server-level 301, no /api/ at all" "$c"

# The MINIMAL fix (301 -> 308) applied at server level. The body now survives, but a server-level
# return runs in the rewrite phase and overrides every location, so the API is still answered with
# a redirect rather than proxied. The gate holds the stronger invariant on purpose.
c=$(new_conf server_level_308)
perl -0pi -e 's{    location /api/ \{.*?\n    \}\n\n    location /api/ws \{.*?\n    \}\n\n    location / \{\n        return 308 https://covex\.studio\$request_uri;\n    \}\n}{    return 308 https://covex.studio\$request_uri;\n}s' "$c"
run_case red "a server-level return 308 still overrides the /api/ location" "$c"

# A server-level return left ABOVE an otherwise-correct set of locations. This is the shape that
# reads as harmless in review: the /api/ proxy is right there, and it is dead code.
c=$(new_conf server_level_above_locations)
perl -0pi -e 's{(    server_name www\.covex\.studio;\n)}{$1    return 308 https://covex.studio\$request_uri;\n}' "$c"
run_case red "a server-level return above a correct /api/ location makes it dead code" "$c"

# 301 restored on the documents-only catch-all: the landmine one route away.
c=$(new_conf doc_301)
perl -pi -e 's{return 308 https://covex\.studio}{return 301 https://covex.studio}' "$c"
run_case red "301 on the www document catch-all" "$c"

# 301 restored on the port-80 listener, which serves BOTH hostnames.
c=$(new_conf port80_301)
perl -pi -e 's{return 308 https://\$host}{return 301 https://\$host}' "$c"
run_case red "301 on the port-80 listener that serves both hostnames" "$c"

# The API location removed from www while the document redirect stays: every API call falls
# through to the catch-all and is redirected.
c=$(new_conf www_api_removed)
perl -0pi -e 's{    location /api/ \{.*?\n    \}\n\n    location /api/ws \{.*?\n    \}\n\n(    location / \{\n        return 308)}{$1}s' "$c"
run_case red "www lost its /api/ and /api/ws locations" "$c"

# The WebSocket location removed on its own. An upgrade cannot survive a redirect either.
c=$(new_conf www_ws_removed)
perl -0pi -e 's{    location /api/ws \{.*?\n    \}\n\n(    location / \{\n        return 308)}{$1}s' "$c"
run_case red "www lost only its /api/ws location" "$c"

# The trailing slash dropped from the www proxy_pass. nginx starts forwarding /api/status instead
# of /status, and every call 404s - a different outage, same file, and the gate names it.
c=$(new_conf www_no_trailing_slash)
perl -0pi -e 's{(server_name www\.covex\.studio;.*?)proxy_pass http://127\.0\.0\.1:3006/;}{$1proxy_pass http://127.0.0.1:3006;}s' "$c"
run_case red "www proxy_pass lost the prefix-stripping trailing slash" "$c"

# X-Forwarded-For APPENDED rather than replaced on www only: the caller picks their own
# rate-limit bucket on one hostname and not the other. Caught as drift from the apex.
c=$(new_conf www_xff_appended)
perl -0pi -e 's{(server_name www\.covex\.studio;.*?)proxy_set_header X-Forwarded-For   \$remote_addr;}{$1proxy_set_header X-Forwarded-For   \$proxy_add_x_forwarded_for;}s' "$c"
run_case red "www appends X-Forwarded-For while the apex replaces it" "$c"

# The www proxy pointed at a different backend. Drift the eye slides over.
c=$(new_conf www_wrong_port)
perl -0pi -e 's{(server_name www\.covex\.studio;.*?)proxy_pass http://127\.0\.0\.1:3006/;}{$1proxy_pass http://127.0.0.1:3001/;}s' "$c"
run_case red "www proxies to a different backend than the apex" "$c"

# A SECOND, complete TLS block naming www. nginx loads this (it only warns about the conflicting
# server name), serves the first block and ignores the second - so a fix applied to the wrong copy
# changes nothing while the diff looks entirely right. The appended block is deliberately a
# correct one: only the count check may fire, which is what makes this case prove that check
# rather than one of the others.
c=$(new_conf www_duplicated)
cat >> "$c" <<'EOF'

server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name www.covex.studio;

    location / {
        return 308 https://covex.studio$request_uri;
    }
}
EOF
run_case red "two TLS server blocks name www" "$c"

# ---- could-not-verify: the extraction stopped matching --------------------------------------------
# These are the cases that matter most. Each is a config the gate CANNOT read, and each must exit
# 2. A gate that answers "pass" here is the empty-set failure this whole file exists about.
c=$(new_conf www_block_gone)
perl -0pi -e 's{\nserver \{\n    listen 443 ssl http2;\n    listen \[::\]:443 ssl http2;\n    server_name www\.covex\.studio;.*?\n\}\n}{\n}s' "$c"
run_case verify "the www TLS block is missing entirely" "$c"

c=$(new_conf renamed_host)
perl -pi -e 's{    server_name covex\.studio;}{    server_name example.invalid;}' "$c"
run_case verify "the apex block was renamed, so the gate no longer knows what it graded" "$c"

printf 'not a config\n' > "$WORK/garbage.conf"
run_case verify "a file that is not an nginx config" "$WORK/garbage.conf"

run_case verify "a config path that does not exist" "$WORK/absent.conf"

# ---- the REAL config must remain parseable --------------------------------------------------------
# Deliberately NOT an assertion that it passes (the gate itself asserts that, in ci-local). This
# asserts only that the extraction still finds both TLS blocks in the file as it is actually
# written, so a reformat that defeats the awk shows up as a selftest failure rather than as a
# gate that quietly grades nothing. Exit 2 is the only forbidden outcome here.
CASES=$((CASES + 1))
if [ ! -f "$REAL_CONF" ]; then
  echo "FAIL [real config]: $REAL_CONF is missing, so the extraction was never proven against"
  echo "             the file that actually ships."
  FAILURES=$((FAILURES + 1))
else
  out=$(bash "$CHECKER" "$REAL_CONF" 2>&1); rc=$?
  if [ "$rc" -eq 2 ]; then
    echo "FAIL [real config]: the gate cannot parse deploy/nginx-covex-site.conf any more (exit 2)."
    echo "             The extraction has stopped matching the file it exists to read, which is"
    echo "             how this class of gate rots into decoration."
    printf '%s\n' "$out" | sed 's/^/             | /'
    FAILURES=$((FAILURES + 1))
  else
    echo "ok   [real config]: deploy/nginx-covex-site.conf is still parseable (exit $rc, not 2)"
  fi
fi

echo
# Non-vacuity: if the case list were ever emptied, this must not report a pass.
if [ "$CASES" -lt 15 ]; then
  echo "SELFTEST: only $CASES cases ran - this is not testing anything, refusing to pass."
  exit 2
fi
if [ "$FAILURES" -ne 0 ]; then
  echo "SELFTEST: FAIL - $FAILURES of $CASES cases missed. The www-API-redirect gate cannot be trusted."
  exit 1
fi
echo "SELFTEST: PASS ($CASES cases: green on a correct config, red for the 2026-08-14 defect and"
echo "          for every way it can come back - server-level return, a lost /api/ or /api/ws, a"
echo "          301 on either listener, a dropped trailing slash, an appended X-Forwarded-For, a"
echo "          duplicated block - and exit 2, never a pass, whenever it cannot parse what it read.)"
