#!/usr/bin/env bash
# Covex edge gate: the API is never answered with a redirect, on any hostname this config serves.
#
# WHAT WENT WRONG, 2026-08-14
# deploy/nginx-covex-site.conf's www.covex.studio block was a bare server-level
# `return 301 https://covex.studio$request_uri;` - the textbook www-to-apex redirect, correct for
# a document and catastrophic for an API. RFC 9110 permits a client to rewrite the method on a
# 301/302, and every client takes it: curl -L and every browser reissue the redirected POST as a
# bodiless GET. The backend received an empty body and answered
#   400 Failed to parse the request body as JSON: EOF while parsing a value at line 1 column 0
# in text/plain, so the SPA's `fetch(...).then(r => r.json())` rejected on top of that.
#
# EVERY POST endpoint was broken for every visitor who arrived on www, the money path included
# (/covenant/p2sh/prepare-deploy, /covenant/p2sh/submit-deploy, /broadcast, /marketplace/publish,
# /covenant-metadata). It survived because frontend/src/lib/apiBase.js defaults to the
# same-origin '/api' prefix: the bundle is byte-identical on both hostnames and only the Host
# header decides whether it works, so nothing in the repo, on the box or at the edge was red.
# GET traffic has no body to lose and was fine everywhere, which is most of what anyone probes.
#
# WHAT THIS GRADES
# The config file, not a live host - so it goes red in the inner loop, before a deploy, which is
# the only place this class of defect is cheap. deploy/postdeploy-check.sh asserts the same
# property against the running edge with a real POST, and the two are deliberately different
# kinds of evidence: this one cannot be fooled by a box whose config drifted from the repo, and
# that one cannot be fooled by a config that parses differently than it reads.
#
#   1. Every server block that serves /api/ proxies it, and proxies it to the backend.
#   2. No block that serves /api/ carries a SERVER-LEVEL `return`. nginx runs a server-level
#      return in the rewrite phase, before location selection, so one there silently overrides
#      every location below it - which is precisely the shape of the original defect.
#   3. Nowhere in the file is there a method-rewriting redirect: no `return 301`, no `return 302`,
#      no `rewrite ... permanent|redirect`. Permanent redirects must be 308 (or 307), which
#      RFC 9110 forbids a client from rewriting, so method and body both survive.
#   4. The www /api/ and /api/ws proxy bodies are directive-for-directive identical to the apex
#      ones. Two hand-maintained copies of a proxy block drift, and a drifted copy is how one
#      hostname quietly stops stripping the /api prefix or stops replacing X-Forwarded-For.
#
# Usage: scripts/check-www-api-no-redirect.sh [path/to/nginx-covex-site.conf]
# Exit 0 pass, 1 fail, 2 could not verify (rule 7: a check that graded nothing is not a pass).
set -uo pipefail

CONF="${1:-}"
if [ -z "$CONF" ]; then
  ROOT=$(git rev-parse --show-toplevel 2>/dev/null) || {
    echo "VERIFY: not inside a git checkout and no config path given, so this graded nothing."; exit 2; }
  CONF="$ROOT/deploy/nginx-covex-site.conf"
fi
[ -f "$CONF" ] || { echo "VERIFY: no such config: $CONF - graded nothing."; exit 2; }

BACKEND='http://127.0.0.1:3006'
fail=0
note() { echo "FAIL: $*"; fail=1; }

# ---- block extraction ---------------------------------------------------------------------------
# Braces are counted on a comment-stripped copy of each line (a `#` comment can contain one; this
# file's prose does), while the line kept in the buffer is the original. Values in this config
# never contain a `#`, and if one is ever added the depth accounting is what breaks, loudly, not
# the verdict silently.
#
# `server_of <server_name>` prints the body of the top-level TLS `server { }` block whose
# server_name names that host exactly. Empty output means no such block, which every caller
# treats as could-not-verify rather than pass.
#
# THE `listen 443` FILTER IS NOT COSMETIC. The port-80 listener names BOTH hostnames on one
# server_name line, so a name match alone returns two blocks concatenated - and two blocks
# glued together make the brace depth go negative at the first block's closing brace, after
# which nothing is ever again seen at depth 0 and every location extraction silently returns
# empty. That is a check reporting on an empty set, which is failure shape (a) in AGENTS.md
# rule 6; it was caught here only because the gate went red on a config that was already fixed.
# Only ONE block is printed even if several match, so a duplicated server block cannot smuggle
# its second copy into the comparison; `server_count_of` below is what notices there was one.
server_of() {
  awk -v want="$1" '
    function stripped(l) { sub(/#.*/, "", l); return l }
    function names(b) {
      return (b ~ ("(^|\n)[[:space:]]*server_name[^;]*[[:space:]]" want "[[:space:];]") ||
              b ~ ("(^|\n)[[:space:]]*server_name[[:space:]]+" want "[[:space:];]"))
    }
    {
      s = stripped($0)
      opens = gsub(/\{/, "{", s); closes = gsub(/\}/, "}", s)
      if (depth == 0 && opens > 0 && $0 ~ /^[[:space:]]*server[[:space:]]*\{/) { inblock = 1; buf = "" }
      else if (inblock) { buf = buf $0 "\n" }
      depth += opens - closes
      if (depth < 0) depth = 0
      if (inblock && depth == 0) {
        if (!done && names(buf) && buf ~ /(^|\n)[[:space:]]*listen[[:space:]]+443([[:space:];]|$)/) { printf "%s", buf; done = 1 }
        inblock = 0; buf = ""
      }
    }
  ' "$CONF"
}

# How many TLS server blocks name that host. More than one is a config nginx accepts and a
# reader does not: the second is dead, and a fix applied to the dead one changes nothing.
server_count_of() {
  awk -v want="$1" '
    function stripped(l) { sub(/#.*/, "", l); return l }
    {
      s = stripped($0)
      opens = gsub(/\{/, "{", s); closes = gsub(/\}/, "}", s)
      if (depth == 0 && opens > 0 && $0 ~ /^[[:space:]]*server[[:space:]]*\{/) { inblock = 1; buf = "" }
      else if (inblock) { buf = buf $0 "\n" }
      depth += opens - closes
      if (depth < 0) depth = 0
      if (inblock && depth == 0) {
        if ((buf ~ ("(^|\n)[[:space:]]*server_name[^;]*[[:space:]]" want "[[:space:];]") ||
             buf ~ ("(^|\n)[[:space:]]*server_name[[:space:]]+" want "[[:space:];]")) &&
            buf ~ /(^|\n)[[:space:]]*listen[[:space:]]+443([[:space:];]|$)/) n++
        inblock = 0; buf = ""
      }
    }
    END { print n + 0 }
  ' "$CONF"
}

# `location_of <block-text> <location prefix>` prints the body of that location, directives only.
# Comments and blank lines are dropped and whitespace collapsed, so the comparison in check 4 is
# semantic: re-wrapping a comment is not a drift, and re-ordering a proxy_set_header is.
location_of() {
  printf '%s\n' "$1" | awk -v want="$2" '
    function stripped(l) { sub(/#.*/, "", l); return l }
    {
      s = stripped($0)
      opens = gsub(/\{/, "{", s); closes = gsub(/\}/, "}", s)
      if (depth == 0 && opens > 0 && s ~ ("^[[:space:]]*location[[:space:]]+" want "[[:space:]]*\\{")) { inloc = 1 }
      else if (inloc) {
        t = stripped($0)
        gsub(/^[[:space:]]+|[[:space:]]+$/, "", t)
        gsub(/[[:space:]]+/, " ", t)
        if (t != "" && t != "}") print t
      }
      depth += opens - closes
      if (inloc && depth == 0) inloc = 0
    }
  '
}

# Directives at the block's own level, with every location body removed, so a server-level
# `return` is distinguishable from one inside a location.
server_level_of() {
  printf '%s\n' "$1" | awk '
    function stripped(l) { sub(/#.*/, "", l); return l }
    {
      s = stripped($0)
      opens = gsub(/\{/, "{", s); closes = gsub(/\}/, "}", s)
      if (depth == 0 && opens == 0 && closes == 0) print $0
      depth += opens - closes
      if (depth < 0) depth = 0
    }
  '
}

# ---- 3. no method-rewriting redirect anywhere in the file ---------------------------------------
# Checked over the whole file rather than per block, because the port-80 listener serves both
# hostnames and is the same landmine: an API POST that arrives on plain HTTP hits it first.
BAD_REDIRECTS=$(grep -nE '^[^#]*\breturn[[:space:]]+30[12]\b|^[^#]*\brewrite\b[^;#]*\b(permanent|redirect)\b' "$CONF" || true)
if [ -n "$BAD_REDIRECTS" ]; then
  note "a method-rewriting redirect (301/302) is present in $(basename "$CONF")."
  echo "      A client may reissue a redirected POST as a bodiless GET on a 301/302, and every"
  echo "      client does. Use 308 (permanent) or 307 (temporary): RFC 9110 forbids rewriting"
  echo "      the method on those, so the body survives."
  printf '%s\n' "$BAD_REDIRECTS" | sed 's/^/      | /'
fi

# ---- per-host checks ----------------------------------------------------------------------------
GRADED=0
APEX_API=""; APEX_WS=""

for host in covex.studio www.covex.studio; do
  BLOCK=$(server_of "$host")
  if [ -z "$BLOCK" ]; then
    echo "VERIFY: no TLS server block for $host in $CONF, so this gate graded nothing for it."
    exit 2
  fi
  COUNT=$(server_count_of "$host")
  if [ "${COUNT:-0}" -ne 1 ]; then
    note "$host is named by $COUNT TLS server blocks. nginx serves the first and ignores the rest,"
    echo "      so a fix applied to the wrong copy changes nothing. Keep exactly one."
  fi
  GRADED=$((GRADED + 1))

  API=$(location_of "$BLOCK" '/api/')
  WS=$(location_of "$BLOCK" '/api/ws')

  # 1. the API is proxied, and to the backend, with the prefix-stripping trailing slash.
  if [ -z "$API" ]; then
    note "$host has no 'location /api/' block, so an API call there is answered by whatever the"
    echo "      catch-all does - a redirect, in the defect this gate exists to prevent."
  elif ! printf '%s\n' "$API" | grep -qF "proxy_pass ${BACKEND}/;"; then
    note "$host's 'location /api/' does not proxy_pass to ${BACKEND}/ (with the trailing slash"
    echo "      that strips the /api prefix the backend does not register)."
    printf '%s\n' "$API" | sed 's/^/      | /'
  fi
  if [ -z "$WS" ]; then
    note "$host has no 'location /api/ws' block. A WebSocket upgrade cannot survive a redirect"
    echo "      either: the client follows it as a plain GET and the handshake is simply lost."
  fi

  # 2. no server-level return: it runs before location selection and overrides every location.
  SL_RETURN=$(server_level_of "$BLOCK" | grep -nE '^[^#]*\breturn[[:space:]]' || true)
  if [ -n "$SL_RETURN" ]; then
    note "$host carries a SERVER-LEVEL return. nginx runs it in the rewrite phase, before it"
    echo "      picks a location, so it overrides the /api/ proxy above and every request to this"
    echo "      host is answered by it. This is the exact shape of the 2026-08-14 defect."
    printf '%s\n' "$SL_RETURN" | sed 's/^/      | /'
  fi

  if [ "$host" = "covex.studio" ]; then APEX_API="$API"; APEX_WS="$WS"; fi

  # 4. the www copies must not drift from the apex ones.
  if [ "$host" = "www.covex.studio" ]; then
    if [ -z "$APEX_API" ]; then
      echo "VERIFY: the apex /api/ block was not captured, so the drift comparison graded nothing."
      exit 2
    fi
    if [ "$API" != "$APEX_API" ]; then
      note "www.covex.studio's /api/ proxy has drifted from the apex's. Two hand-maintained copies"
      echo "      of a proxy block drift, and a drifted copy is how one hostname quietly stops"
      echo "      stripping the /api prefix or stops REPLACING the client-supplied X-Forwarded-For"
      echo "      (which would let a caller pick their own rate-limit bucket)."
      diff <(printf '%s\n' "$APEX_API") <(printf '%s\n' "$API") | sed 's/^/      | /'
    fi
    if [ "$WS" != "$APEX_WS" ]; then
      note "www.covex.studio's /api/ws proxy has drifted from the apex's."
      diff <(printf '%s\n' "$APEX_WS") <(printf '%s\n' "$WS") | sed 's/^/      | /'
    fi
  fi
done

# Non-vacuity. If the extraction ever stops matching (a reformat, a renamed host), this must not
# report a pass having inspected nothing - that is failure shape (b) in AGENTS.md rule 6.
if [ "$GRADED" -lt 2 ]; then
  echo "VERIFY: only $GRADED TLS server block(s) were parsed out of $CONF; expected the apex and"
  echo "        www. The extraction has stopped matching, so this gate graded nothing."
  exit 2
fi

[ "$fail" -eq 0 ] || exit 1
echo "OK: /api/ is proxied to the backend on both covex.studio and www.covex.studio, neither"
echo "    carries a server-level return, the www proxy blocks match the apex ones, and no"
echo "    301/302 redirect exists in $(basename "$CONF") to drop a POST body ($GRADED blocks graded)."
