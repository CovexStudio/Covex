#!/usr/bin/env bash
# publish-wallet.sh - put the built hosted wallet where the wallet host actually serves from.
#
# WHY THIS EXISTS
# The site and the wallet are two origins speaking ONE postMessage protocol. The autodeploy builds
# both from the same commit so they cannot skew. But the wallet host's nginx server block and TLS
# certificate were created ON THE BOX by hand, before any of this automation, and nothing in the
# repository knows which document root that block serves.
#
# The first version guessed a path and skipped quietly when it guessed wrong. It guessed wrong: the
# SITE deployed offering "Covex Wallet, no install needed" while the wallet host kept serving a
# build with no connect surface. Connect was broken in production and every gate was green.
#
# So this ASKS NGINX (`nginx -T` prints the full effective config, including files this repository
# does not manage) and, crucially, REPORTS WHICH ANSWER IT GOT. That distinction matters more than
# the answer itself: an operator reading the log has to be able to tell "nginx named this root"
# from "I could not tell, so I guessed", because those two need different actions.
#
# EXIT CODES, and they are the contract:
#   0  published to a root nginx named, or one the caller/operator configured explicitly
#   3  published to a GUESSED root: it worked, but nothing verified it is the right place
#   1  not published, with the reason on stdout
# The caller treats every non-zero as "the wallet may be stale" and must never fail the SITE
# deploy over any of them.
#
# Test seam: COVEX_NGINX_DUMP names a file to read instead of running `nginx -T`.

set -u

PRINT_ONLY=0
CHECK_ONLY=0
if [ "${1:-}" = "--print-target" ]; then PRINT_ONLY=1; shift; fi
if [ "${1:-}" = "--check-only" ]; then CHECK_ONLY=1; shift; fi

ARGC=$#
SRC="${1:-}"
TARGET_ARG="${2:-}"
WALLET_HOST_PREFIX="${COVEX_WALLET_HOST_PREFIX:-wallet.}"
# The site's own document root. Publishing the wallet there would serve a second wallet on the
# site origin, whose vault would then live in the site's storage - the exact isolation the wallet
# exists to keep. It is refused by name.
SITE_ROOT_DENY="${COVEX_SITE_ROOT:-/var/www/covex}"

say() { printf '[publish-wallet] %s\n' "$*"; }

# An explicitly supplied but EMPTY target is a typo, not "no target given". Without this the empty
# string falls through to resolution and publishes to whatever nginx reports, which is how a
# refusal test ended up writing its fixture into a live document root.
if [ "$ARGC" -ge 2 ] && [ -z "$TARGET_ARG" ]; then
  say "REFUSING: an empty target root was given explicitly."
  exit 1
fi

[ -n "$SRC" ] || { say "usage: publish-wallet.sh [--print-target] <source-dir> [target-root]"; exit 1; }
[ -d "$SRC" ] || { say "source $SRC is not a directory; nothing to publish"; exit 1; }

# ABSOLUTE, ALWAYS. A symlink's target resolves against the LINK's directory, not the working
# directory of whoever made it, so a relative source silently produces a link pointing nowhere and
# nginx serves 404s for a deploy that reported success.
SRC=$(cd "$SRC" 2>/dev/null && pwd) || { say "could not resolve the source directory"; exit 1; }

# ---- ask nginx which root serves the wallet host -------------------------------------------------
# ONE awk program over the whole config, walking it character by character.
#
# Character-wise rather than line-wise because nginx config is free-form: `server { server_name
# wallet.x; root /p; }` on a single line is as valid as the spread-out form, and a line-oriented
# parser skipped it silently. Quotes AND backslash escapes are tracked, so a `;` or a brace inside
# a quoted value (the CSP header carries a `;`) cannot end a statement or shift the nesting depth.
#
# It emits EVERY candidate as "<rank>\t<root>", because the first matching block is not necessarily
# the right one: a wallet host usually also has a port-80 block that serves ACME challenges and
# redirects, whose root is /var/www/html. Ranking is left to the shell so the choice is explicable.
nginx_wallet_candidates() {
  local dump
  if [ -n "${COVEX_NGINX_DUMP:-}" ]; then
    [ -r "$COVEX_NGINX_DUMP" ] || return 1
    dump=$(cat "$COVEX_NGINX_DUMP" 2>/dev/null) || return 1
  else
    command -v nginx >/dev/null 2>&1 || return 1
    dump=$(nginx -T 2>/dev/null) || return 1
  fi
  [ -n "$dump" ] || return 1

  printf '%s' "$dump" | awk -v prefix="$WALLET_HOST_PREFIX" '
    function flush_stmt(   n, tok, i, t) {
      gsub(/^[ \t\r\n]+/, "", stmt); gsub(/[ \t\r\n]+$/, "", stmt)
      if (stmt == "") { stmt = ""; return }
      if (in_server == 1) {
        if (depth == server_depth && stmt ~ /^server_name[ \t\r\n]/) {
          n = split(stmt, tok, /[ \t\r\n]+/)
          for (i = 2; i <= n; i++) if (index(tok[i], prefix) == 1) is_wallet = 1
        } else if (depth == server_depth && stmt ~ /^root[ \t\r\n]/) {
          t = stmt; sub(/^root[ \t\r\n]+/, "", t)
          gsub(/^[ \t\r\n]+/, "", t); gsub(/[ \t\r\n]+$/, "", t)
          if (t != "") root_path = t
        } else if (depth > server_depth && stmt ~ /^root[ \t\r\n]/ && loc_root == "") {
          # A root inside a location. A LAST resort: some hand-written blocks put the document
          # root there and nowhere else, and returning nothing for those sends this script off to
          # a guess when the answer was present the whole time.
          t = stmt; sub(/^root[ \t\r\n]+/, "", t)
          gsub(/^[ \t\r\n]+/, "", t); gsub(/[ \t\r\n]+$/, "", t)
          if (t != "") loc_root = t
        } else if (depth == server_depth && stmt ~ /^listen[ \t\r\n]/) {
          if (stmt ~ /ssl/ || stmt ~ /443/) tls = 1
        } else if (depth == server_depth && stmt ~ /^return[ \t\r\n]/) {
          redirect = 1
        }
      }
      stmt = ""
    }
    {
      line = $0; out = ""; q = ""; esc = 0
      for (i = 1; i <= length(line); i++) {
        c = substr(line, i, 1)
        if (esc == 1) { out = out c; esc = 0; continue }
        if (c == "\\") { out = out c; esc = 1; continue }
        if (q != "") { out = out c; if (c == q) q = ""; continue }
        if (c == "\"" || c == "'"'"'") { q = c; out = out c; continue }
        if (c == "#") break
        out = out c
      }
      buf = buf out "\n"
    }
    END {
      depth = 0; in_server = 0; server_depth = 0
      is_wallet = 0; root_path = ""; loc_root = ""; tls = 0; redirect = 0
      stmt = ""; quote = ""; esc = 0
      for (i = 1; i <= length(buf); i++) {
        c = substr(buf, i, 1)

        if (esc == 1) { stmt = stmt c; esc = 0; continue }
        if (c == "\\") { stmt = stmt c; esc = 1; continue }
        if (quote != "") { stmt = stmt c; if (c == quote) quote = ""; continue }
        if (c == "\"" || c == "'"'"'") { quote = c; stmt = stmt c; continue }

        if (c == ";") { flush_stmt(); continue }

        if (c == "{") {
          gsub(/^[ \t\r\n]+/, "", stmt); gsub(/[ \t\r\n]+$/, "", stmt)
          opener = stmt; stmt = ""
          depth++
          if (in_server == 0 && opener == "server") {
            in_server = 1; server_depth = depth
            is_wallet = 0; root_path = ""; loc_root = ""; tls = 0; redirect = 0
          }
          continue
        }

        if (c == "}") {
          flush_stmt()
          if (in_server == 1 && depth == server_depth) {
            chosen = (root_path != "") ? root_path : loc_root
            if (is_wallet == 1 && chosen != "") {
              rank = (tls == 1 && redirect == 0) ? 2 : ((redirect == 1) ? 0 : 1)
              print rank "\t" chosen
            }
            in_server = 0
          }
          depth--
          continue
        }

        stmt = stmt c
      }
    }
  '
}

# Best candidate = highest rank; ties keep config order, which is what nginx itself does.
nginx_wallet_root() {
  nginx_wallet_candidates | sort -k1,1nr -s | head -1 | cut -f2-
}

TARGET=""
TARGET_SOURCE=""
if [ -n "$TARGET_ARG" ]; then
  TARGET="$TARGET_ARG"; TARGET_SOURCE="explicit argument"
elif [ -n "${COVEX_WALLET_ROOT:-}" ]; then
  TARGET="$COVEX_WALLET_ROOT"; TARGET_SOURCE="COVEX_WALLET_ROOT"
else
  TARGET=$(nginx_wallet_root 2>/dev/null) || TARGET=""
  if [ -n "$TARGET" ]; then
    TARGET_SOURCE="nginx"
  elif [ -d /srv/covex-wallet ]; then
    TARGET=/srv/covex-wallet; TARGET_SOURCE="guess"
  else
    TARGET=/var/www/covex-wallet; TARGET_SOURCE="guess"
  fi
fi

# Normalize trailing slashes so the denylist below cannot be defeated by spelling, and so a
# symlink path never gains an empty component.
while [ "$TARGET" != "/" ] && [ "${TARGET%/}" != "$TARGET" ]; do TARGET="${TARGET%/}"; done

if [ "$PRINT_ONLY" -eq 1 ]; then printf '%s\n' "$TARGET"; exit 0; fi

case "$TARGET_SOURCE" in
  nginx) say "target root: $TARGET (nginx names this root for ${WALLET_HOST_PREFIX}*)" ;;
  guess) say "target root: $TARGET (A GUESS: nginx named no root for ${WALLET_HOST_PREFIX}*)" ;;
  *)     say "target root: $TARGET (from the $TARGET_SOURCE)" ;;
esac

# ---- validate the write target ------------------------------------------------------------------
# Everything below runs as root and writes to this path, so it is checked rather than trusted.
if [ "${TARGET#/}" = "$TARGET" ]; then
  say "REFUSING: $TARGET is not an absolute path."
  exit 1
fi
case "$TARGET" in
  *'$'*)
    say "REFUSING: $TARGET contains an nginx variable this script cannot expand."
    exit 1 ;;
  *'"'*|*"'"*)
    say "REFUSING: $TARGET carries quote characters, so the root could not be read cleanly."
    exit 1 ;;
  *' '*|*'	'*)
    say "REFUSING: $TARGET contains whitespace; refusing rather than guessing where it ends."
    exit 1 ;;
esac
case "$TARGET" in
  "/"|"/usr"|"/etc"|"/var"|"/srv"|"/home"|"/root"|"/boot"|"/opt"|"/tmp"|"/var/www"|"/var/www/html")
    say "REFUSING: $TARGET is not a plausible wallet document root."
    exit 1 ;;
esac
SITE_ROOT_NORM="$SITE_ROOT_DENY"
while [ "$SITE_ROOT_NORM" != "/" ] && [ "${SITE_ROOT_NORM%/}" != "$SITE_ROOT_NORM" ]; do
  SITE_ROOT_NORM="${SITE_ROOT_NORM%/}"
done
if [ "$TARGET" = "$SITE_ROOT_NORM" ]; then
  say "REFUSING: $TARGET is the SITE's document root. Publishing the wallet there would serve it"
  say "REFUSING: on the site origin, which is the isolation the wallet exists to keep."
  exit 1
fi
if [ -e "$TARGET" ] && [ ! -L "$TARGET" ]; then
  say "REFUSING: $TARGET is a real filesystem object. The wallet root must be an atomic symlink."
  exit 1
fi
# A guessed root that does not already exist is not a root, it is an invention. Creating it would
# put the wallet somewhere nothing serves and report success.
if [ "$TARGET_SOURCE" = "guess" ] && [ ! -e "$TARGET" ]; then
  say "REFUSING: $TARGET was a guess and does not exist, so nothing serves it."
  say "REFUSING: set COVEX_WALLET_ROOT to the root the wallet host actually serves."
  exit 1
fi

RC_OK=0
[ "$TARGET_SOURCE" = "guess" ] && RC_OK=3

if [ "$CHECK_ONLY" -eq 1 ]; then
  [ "$TARGET_SOURCE" != "guess" ] || {
    say "REFUSING: check-only cannot prove a guessed wallet root."
    exit 3
  }
  [ -L "$TARGET" ] || {
    say "REFUSING: $TARGET is not an existing atomic symlink."
    exit 1
  }
  say "CHECK-ONLY: target and source are safe to publish ($TARGET_SOURCE -> $TARGET)."
  exit "$RC_OK"
fi

# ---- publish -------------------------------------------------------------------------------------
if [ ! -e "$TARGET" ] || [ -L "$TARGET" ]; then
  mkdir -p "$(dirname "$TARGET")" 2>/dev/null || true
  if ln -sfn "$SRC" "${TARGET}.new" 2>/dev/null && mv -Tf "${TARGET}.new" "$TARGET" 2>/dev/null; then
    say "published (symlink): $TARGET -> $SRC"
    exit "$RC_OK"
  fi
  rm -f "${TARGET}.new" 2>/dev/null || true
  say "could not point $TARGET at $SRC. If the path looks right, it is probably not writable:"
  say "the deploy unit runs under ProtectSystem=strict, so anything outside its ReadWritePaths"
  say "is read-only even for root."
  exit 1
fi

say "REFUSING: $TARGET is not an atomic wallet symlink."
exit 1
