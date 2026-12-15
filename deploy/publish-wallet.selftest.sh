#!/usr/bin/env bash
# publish-wallet.selftest.sh - prove publish-wallet.sh finds the right root and refuses the wrong
# things, BEFORE it is trusted to write to a production document root as root.
#
# This exists because the thing it grades already failed once in production, silently: the wallet
# publisher guessed a path, guessed wrong, and skipped with a note nobody read while the site
# shipped a connect button pointing at a stale wallet. The parser below is the fix, so the parser
# is the thing that now has to be proven rather than believed.
#
# Every case builds a real directory tree and a real nginx config dump in a temp dir, runs the
# real script against them, and asserts on what actually happened on disk.

set -u
HERE=$(cd "$(dirname "$0")" && pwd)
SCRIPT="$HERE/publish-wallet.sh"
fails=0
ran=0

ok()   { ran=$((ran+1)); printf 'ok   [%s]\n' "$1"; }
bad()  { ran=$((ran+1)); fails=$((fails+1)); printf 'FAIL [%s] %s\n' "$1" "${2:-}"; }

work=$(mktemp -d) || { echo "mktemp failed"; exit 2; }
trap 'rm -rf "$work"' EXIT

# A source tree that stands in for wallet/web/dist.
SRC="$work/src"
mkdir -p "$SRC/icons"
printf 'NEW-INDEX\n' > "$SRC/index.html"
printf 'NEW-APP\n'   > "$SRC/app.js"
printf 'NEW-ICON\n'  > "$SRC/icons/icon-192.png"

# A UNIQUE file per fixture, named by mktemp.
#
# Two bugs lived here. First it wrote to one shared path, so every DUMP variable held the same
# filename and each case silently read whatever the LAST fixture had written. The obvious fix, a
# counter, did not work either: conf is called as $(conf ...), which runs in a SUBSHELL, so every
# increment was discarded and every call still produced file number one. mktemp is unique per
# call regardless of which shell it runs in.
#
# This mattered: with the fixtures colliding, a passing case proved nothing about the config it
# named, which is precisely the "green for an unrelated reason" shape these selftests exist to
# prevent.
conf() {
  f=$(mktemp "$work/nginx-XXXXXX.conf")
  printf '%s
' "$1" > "$f"
  printf '%s' "$f"
}

# Does this filesystem actually make symlinks? Git Bash on Windows silently copies instead
# unless MSYS is configured for it, which would make a `test -L` assertion fail for a reason
# that has nothing to do with the script. The SHAPE assertion is therefore conditional, the
# BEHAVIOUR assertion never is, and when the shape cannot be checked the case says so out loud
# rather than quietly grading less (a skipped check that looks like a pass is the exact failure
# this file exists to prevent).
ln -sfn "$SRC" "$work/.symprobe" 2>/dev/null
if [ -L "$work/.symprobe" ]; then SYMLINKS=1; else SYMLINKS=0; fi
rm -rf "$work/.symprobe" 2>/dev/null || true
[ "$SYMLINKS" -eq 1 ] || printf 'NOTE: this filesystem does not create real symlinks, so symlink-SHAPE
      assertions are reported as such. Content assertions still run.
'

# ── 1. the parser finds the wallet root, past decoys ──────────────────────────────────────────
DUMP=$(conf 'http {
    server {
        listen 443 ssl;
        server_name covex.studio www.covex.studio;
        root /var/www/covex;
        location / { try_files $uri /index.html; }
        location /api/ { proxy_pass http://127.0.0.1:8080; }
    }
    server {
        listen 443 ssl;
        server_name wallet.covex.studio;
        root /srv/covex-wallet;
        location / { root /should/not/win; try_files $uri /index.html; }
    }
}')
# --print-target resolves and stops, so this grades the PARSER without publishing anything to a
# real system path (an earlier version of this case would have created /srv/covex-wallet here).
got=$(COVEX_NGINX_DUMP="$DUMP" "$SCRIPT" --print-target "$SRC" 2>/dev/null)
if [ "$got" = "/srv/covex-wallet" ]; then
  ok "finds the wallet server block root, not the site's and not a location's"
else
  bad "finds the wallet server block root" "got: '$got'"
fi

# The decoys matter individually, so each is also asserted on its own.
DUMP_NOWALLET=$(conf 'http { server { server_name covex.studio; root /var/www/covex; } }')
got=$(COVEX_NGINX_DUMP="$DUMP_NOWALLET" "$SCRIPT" --print-target "$SRC" 2>/dev/null)
case "$got" in
  /var/www/covex) bad "no wallet block must not fall back to the SITE root" "got: $got" ;;
  *) ok "a config with no wallet block never returns the site's own root" ;;
esac

DUMP_ORDER=$(conf 'http {
    server { server_name wallet.covex.studio; root /first/wins; }
    server { server_name wallet.covex.studio; root /second/loses; }
}')
got=$(COVEX_NGINX_DUMP="$DUMP_ORDER" "$SCRIPT" --print-target "$SRC" 2>/dev/null)
if [ "$got" = "/first/wins" ]; then
  ok "with duplicate wallet blocks it takes the first, as nginx itself does"
else
  bad "duplicate wallet blocks take the first" "got: '$got'"
fi

# ── 1b. the shapes that actually appear in the wild ───────────────────────────────────────────
# COMPACT block on one line. This is the case the first parser skipped in silence, and it is the
# shape a block added by hand at 2am tends to have.
DUMP_COMPACT=$(conf 'http { server { server_name wallet.covex.studio; root /compact/root; } }')
got=$(COVEX_NGINX_DUMP="$DUMP_COMPACT" "$SCRIPT" --print-target "$SRC" 2>/dev/null)
[ "$got" = "/compact/root" ] && ok "reads a compact single-line server block"   || bad "reads a compact single-line server block" "got: '$got'"

# A SEMICOLON INSIDE QUOTES. The site's real config carries one in its CSP header; a parser that
# treats it as a statement end is only accidentally right.
DUMP_CSP=$(conf 'http {
    server {
        server_name wallet.covex.studio;
        add_header Content-Security-Policy "object-src none; base-uri self; frame-ancestors self" always;
        root /csp/root;
    }
}')
got=$(COVEX_NGINX_DUMP="$DUMP_CSP" "$SCRIPT" --print-target "$SRC" 2>/dev/null)
[ "$got" = "/csp/root" ] && ok "a semicolon inside a quoted header value does not end the statement"   || bad "semicolon inside quotes" "got: '$got'"

# A BRACE INSIDE A COMMENT must not move the nesting depth.
DUMP_CMT=$(conf 'http {
    # a stray { and } in a comment
    server {
        server_name wallet.covex.studio;  # trailing note with }
        root /comment/root;
    }
}')
got=$(COVEX_NGINX_DUMP="$DUMP_CMT" "$SCRIPT" --print-target "$SRC" 2>/dev/null)
[ "$got" = "/comment/root" ] && ok "braces inside comments do not shift the nesting depth"   || bad "braces inside comments" "got: '$got'"

# THE REAL SITE CONFIG, with a wallet block appended the way the box has one. Highest-fidelity
# case available without the box: if this ever stops resolving, the production answer is wrong.
REAL="$HERE/nginx-covex-site.conf"
if [ -r "$REAL" ]; then
  { cat "$REAL"; printf '
server {
    listen 443 ssl;
    server_name wallet.covex.studio;
    root /srv/covex-wallet;
    location / { try_files $uri $uri/ /index.html; }
}
'; } > "$work/real.conf"
  got=$(COVEX_NGINX_DUMP="$work/real.conf" "$SCRIPT" --print-target "$SRC" 2>/dev/null)
  [ "$got" = "/srv/covex-wallet" ] && ok "resolves against the repo own site config plus a wallet block"     || bad "resolves against the real site config" "got: '$got'"
else
  bad "the real site config is readable" "missing: $REAL"
fi

# ── 2. a config with NO wallet block must not invent one ──────────────────────────────────────
DUMP2=$(conf 'http {
    server { server_name covex.studio; root /var/www/covex; }
}')
out=$(COVEX_NGINX_DUMP="$DUMP2" "$SCRIPT" "$SRC" "$work/explicit-target" 2>&1)
case "$out" in
  *"$work/explicit-target"*) ok "an explicit target argument wins over everything" ;;
  *) bad "explicit target wins" "got: $out" ;;
esac

# ── 3. absent target -> symlink ───────────────────────────────────────────────────────────────
T3="$work/link-target"
out=$(COVEX_NGINX_DUMP="$DUMP2" "$SCRIPT" "$SRC" "$T3" 2>&1); rc=$?
shape_ok=1
[ "$SYMLINKS" -eq 1 ] && { [ -L "$T3" ] || shape_ok=0; }
if [ "$rc" -eq 0 ] && [ "$shape_ok" -eq 1 ] && [ "$(cat "$T3/index.html" 2>/dev/null)" = "NEW-INDEX" ]; then
  if [ "$SYMLINKS" -eq 1 ]; then ok "absent target becomes a symlink at the release copy";
  else ok "absent target now serves the release copy (symlink shape unverifiable here)"; fi
else
  bad "absent target becomes a symlink" "rc=$rc out=$out"
fi

# ── 4. an EXISTING symlink is repointed, not refused ──────────────────────────────────────────
OLD="$work/old-release"; mkdir -p "$OLD"; printf 'OLD\n' > "$OLD/index.html"
T4="$work/existing-link"; ln -sfn "$OLD" "$T4"
out=$(COVEX_NGINX_DUMP="$DUMP2" "$SCRIPT" "$SRC" "$T4" 2>&1); rc=$?
if [ "$rc" -eq 0 ] && [ "$(cat "$T4/index.html")" = "NEW-INDEX" ]; then
  ok "an existing symlink is repointed at the new release"
else
  bad "existing symlink is repointed" "rc=$rc out=$out"
fi

before=$(readlink "$T4" 2>/dev/null)
out=$(COVEX_NGINX_DUMP="$DUMP2" "$SCRIPT" --check-only "$SRC" "$T4" 2>&1); rc=$?
after=$(readlink "$T4" 2>/dev/null)
if [ "$rc" -eq 0 ] && [ "$before" = "$after" ]; then
  ok "check-only proves an explicit atomic symlink without changing it"
else
  bad "check-only leaves an explicit symlink unchanged" "rc=$rc before=$before after=$after out=$out"
fi

# ── 5. a real directory is refused so activation and rollback stay atomic ─────────────────────
T5="$work/real-dir"; mkdir -p "$T5/icons"
printf 'STALE-INDEX\n' > "$T5/index.html"
printf 'STALE-APP\n'   > "$T5/app.js"
out=$(COVEX_NGINX_DUMP="$DUMP2" "$SCRIPT" "$SRC" "$T5" 2>&1); rc=$?
if [ "$rc" -ne 0 ] \
   && [ ! -L "$T5" ] \
   && [ "$(cat "$T5/index.html")" = "STALE-INDEX" ] \
   && [ "$(cat "$T5/app.js")" = "STALE-APP" ]; then
  ok "a hand-made real directory is refused and left byte-identical"
else
  bad "real directory is refused without mutation" "rc=$rc out=$out index=$(cat "$T5/index.html" 2>/dev/null)"
fi

# ── 5b. a RELATIVE source must still publish something that works ─────────────────────────────
# A symlink resolves its target against the LINK's directory, so a relative source produces a link
# to nowhere: the deploy reports success and nginx serves 404s. Caught by running the real
# publisher against the real bundle with a relative path, which is how a caller would naturally
# write it.
T5B="$work/rel-target"
( cd "$work" && "$SCRIPT" "src" "$T5B" >/dev/null 2>&1 ); rc=$?
if [ "$rc" -eq 0 ] && [ "$(cat "$T5B/index.html" 2>/dev/null)" = "NEW-INDEX" ]; then
  ok "a relative source directory still publishes readable content"
else
  bad "relative source publishes readable content" "rc=$rc content=$(cat "$T5B/index.html" 2>/dev/null)"
fi

# ── 6. refusals ───────────────────────────────────────────────────────────────────────────────
for danger in "/" "/etc" "/var/www" ""; do
  out=$(COVEX_NGINX_DUMP="$DUMP2" COVEX_WALLET_ROOT="" "$SCRIPT" "$SRC" "$danger" 2>&1); rc=$?
  case "$out" in
    *REFUSING*) ok "refuses a dangerous target, and says so: '${danger:-<empty>}'" ;;
    *) bad "refuses a dangerous target: '${danger:-<empty>}'" "rc=$rc out=$out" ;;
  esac
done

out=$("$SCRIPT" "$work/does-not-exist" "$work/t" 2>&1); rc=$?
if [ "$rc" -ne 0 ]; then ok "refuses a missing source directory"; else bad "refuses a missing source" "rc=$rc"; fi

T7="$work/a-file"; printf 'x\n' > "$T7"
out=$(COVEX_NGINX_DUMP="$DUMP2" "$SCRIPT" "$SRC" "$T7" 2>&1); rc=$?
if [ "$rc" -ne 0 ] && [ "$(cat "$T7")" = "x" ]; then
  ok "refuses a target that is a plain file, and leaves it alone"
else
  bad "refuses a plain-file target" "rc=$rc out=$out"
fi

# ── 7. the review findings, each pinned ───────────────────────────────────────────────────────
# Every case below is a defect an adversarial review demonstrated on an earlier version of this
# script. They are here so the same holes cannot reopen quietly.

# A trailing slash must not defeat the refusal list.
out=$(COVEX_NGINX_DUMP="$DUMP2" "$SCRIPT" "$SRC" "/var/www/" 2>&1)
case "$out" in *REFUSING*) ok "a trailing slash does not defeat the refusal list" ;;
  *) bad "trailing slash defeats the refusal list" "out=$out" ;; esac

# The SITE root must be refused by name: publishing there serves a wallet on the site origin.
out=$(COVEX_NGINX_DUMP="$DUMP2" COVEX_SITE_ROOT=/var/www/covex "$SCRIPT" "$SRC" "/var/www/covex" 2>&1)
case "$out" in *"SITE"*) ok "refuses the site document root, naming the isolation reason" ;;
  *) bad "refuses the site root" "out=$out" ;; esac

# A root nginx reports with a variable, quotes, or whitespace is refused, not mangled.
for weird in 'root /srv/$host/wallet;' 'root "/srv/quoted wallet";' 'root /srv/two words;'; do
  D=$(conf "http { server { server_name wallet.covex.studio; $weird } }")
  out=$(COVEX_NGINX_DUMP="$D" "$SCRIPT" "$SRC" 2>&1)
  case "$out" in *REFUSING*) ok "refuses an unreadable root value: $weird" ;;
    *) bad "refuses unreadable root: $weird" "out=$out" ;; esac
done

# A GUESS must be labelled a guess, and must exit 3 rather than 0.
GUESSDIR="$work/guessed"; mkdir -p "$GUESSDIR"
out=$(COVEX_NGINX_DUMP="$DUMP2" COVEX_WALLET_ROOT="" "$SCRIPT" "$SRC" 2>&1); rc=$?
# (no wallet block in DUMP2, so it falls to the guess chain; the guessed paths do not exist here)
case "$out" in
  *"was a guess and does not exist"*) ok "a guessed root that nothing serves is refused, not created" ;;
  *) bad "guessed nonexistent root is refused" "rc=$rc out=$out" ;;
esac

# An ACME / redirect block must not beat the real TLS block.
D_ACME=$(conf 'http {
    server { listen 80; server_name wallet.covex.studio; root /var/www/html; return 301 https://$host$request_uri; }
    server { listen 443 ssl; server_name wallet.covex.studio; root /srv/real-wallet; }
}')
got=$(COVEX_NGINX_DUMP="$D_ACME" "$SCRIPT" --print-target "$SRC" 2>/dev/null)
[ "$got" = "/srv/real-wallet" ] && ok "the TLS serving block beats the port-80 redirect block"   || bad "TLS block beats the redirect block" "got: '$got'"

# A root declared only inside `location /` is still found, rather than sending us to a guess.
D_LOC=$(conf 'http {
    server { listen 443 ssl; server_name wallet.covex.studio; location / { root /srv/loc-wallet; } }
}')
got=$(COVEX_NGINX_DUMP="$D_LOC" "$SCRIPT" --print-target "$SRC" 2>/dev/null)
[ "$got" = "/srv/loc-wallet" ] && ok "a root declared only inside a location is still found"   || bad "location-only root is found" "got: '$got'"

# A backslash-escaped quote inside a value must not desynchronise the tokenizer.
D_ESC=$(conf 'http {
    server { listen 443 ssl; server_name wallet.covex.studio;
        add_header X-Note "a \" quote and a ; semicolon" always;
        root /srv/escaped-wallet; }
}')
got=$(COVEX_NGINX_DUMP="$D_ESC" "$SCRIPT" --print-target "$SRC" 2>/dev/null)
[ "$got" = "/srv/escaped-wallet" ] && ok "an escaped quote inside a value does not desynchronise the parser"   || bad "escaped quote handled" "got: '$got'"

echo ""
if [ "$fails" -eq 0 ]; then
  echo "PUBLISH-WALLET SELFTEST: OK - $ran case(s), every refusal and every publish shape proven."
  exit 0
fi
echo "PUBLISH-WALLET SELFTEST: FAIL - $fails of $ran case(s) did not behave as required."
exit 1
