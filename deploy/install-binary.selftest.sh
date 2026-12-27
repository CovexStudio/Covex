#!/usr/bin/env bash
# VERIFY THE VERIFIER for deploy/install-binary.sh.
#
# That script is the last gate between "CI proved this binary" and "this binary is the money
# daemon", and it will spend almost all of its life printing PASS on healthy deploys. A gate is
# not trusted until it has been watched failing (the check rule), so this drives the REAL
# installer, unmodified, through the paths listed below and demands each one goes red - plus
# the happy path, which must stay green, because a gate that cannot pass gets switched off and
# takes the real findings with it.
#
# WHAT IS COVERED: the sha256, non-ELF, wrong-architecture and missing-library refusals; the
# failed-restart, wrong-commit, missing-commit and degraded-mainnet rollbacks; the explicit
# legacy-unidentified bootstrap, tamper refusal and coordinated rollback; the two dead ends (the
# rollback lands but the service is STILL unhealthy; nothing to roll back to at all); check-only
# mode; the argument preflights; and the section 0 path announcement and absolute-path refusals.
# WHAT IS NOT: the three die paths for a failed backup, stage or swap (installer sections 3
# and 4), which need a filesystem that fails mid-copy to drive; the not-root refusal
# (installer line 53), permanently masked here because the `id` shim always echoes 0; and the
# structured mainnet health verdict, including a false node connection and nonzero DAA lag.
# Saying so matters: an earlier header claimed "every path" while the dual-failure dead end
# went unwatched, and an overclaim in a verifier's own banner is exactly the rot it exists to
# catch.
#
# It is hermetic: no root, no network, no systemd, nothing outside its own temporary directory.
# The commands the installer shells out to for privileged or networked work (id, install,
# systemctl, curl, sleep, ldd) are PATH-shimmed fakes built fresh in a mktemp dir, controllable
# per scenario. sha256sum is the REAL tool: a mismatch is produced by corrupting the payload
# after its checksum was recorded, exactly the shape of a corrupted copy. The installer itself
# is pointed at a throwaway tree via its COVEX_DEPLOY_* environment overrides, whose defaults
# are the production paths - a copy with paths edited would prove nothing about the file that
# actually ships.
#
#   bash deploy/install-binary.selftest.sh
#
# Exit 0 only if every scenario behaved exactly as demanded.
# Exit 1 if any behaved wrongly. Exit 2 if this environment cannot verify at all.
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
INSTALLER="$HERE/install-binary.sh"
[ -f "$INSTALLER" ] || { echo "FAIL: cannot find $INSTALLER"; exit 2; }
for tool in git sha256sum od mktemp grep; do
  command -v "$tool" >/dev/null 2>&1 || { echo "FAIL: '$tool' is unavailable, so nothing can be verified"; exit 2; }
done

WORK=$(mktemp -d 2>/dev/null) || { echo "FAIL: mktemp -d does not work here, so nothing can be tested"; exit 2; }
trap 'rm -rf "$WORK"' EXIT

CASES=0
FAILURES=0

# ---- shims ----------------------------------------------------------------------------------
# Each records its calls under $CTL so a scenario can also assert what was NEVER invoked.
SHIMS="$WORK/shims"
mkdir -p "$SHIMS"

cat > "$SHIMS/id" <<'EOF'
#!/usr/bin/env bash
echo 0
EOF

cat > "$SHIMS/install" <<'EOF'
#!/usr/bin/env bash
# GNU install without root: honors -m, ignores -o/-g (chown needs root; ownership is not graded).
call=$(cat "$CTL/install-n" 2>/dev/null || echo 0); call=$((call + 1)); printf '%s' "$call" > "$CTL/install-n"
mode=755; srcdst=""
while [ $# -gt 0 ]; do
  case "$1" in
    -m) mode="$2"; shift 2 ;;
    -o|-g) shift 2 ;;
    -*) shift ;;
    *) srcdst="$srcdst $1"; shift ;;
  esac
done
set -- $srcdst
echo "install $1 $2" >> "$CTL/install.log"
if [ -f "$CTL/install-plan" ]; then
  total=$(grep -c . "$CTL/install-plan"); n=$call; [ "$n" -gt "$total" ] && n=$total
  rc=$(sed -n "${n}p" "$CTL/install-plan"); [ "${rc:-0}" -eq 0 ] || exit "$rc"
fi
cp "$1" "$2" && chmod "$mode" "$2"
EOF

cat > "$SHIMS/systemctl" <<'EOF'
#!/usr/bin/env bash
# Exit codes come from $CTL/systemctl-plan, one per line, in call order; the last line repeats.
echo "systemctl $*" >> "$CTL/systemctl.log"
if [ "${1:-}" = "is-active" ]; then
  [ ! -f "$CTL/systemctl-inactive" ]
  exit $?
fi
n=$(cat "$CTL/systemctl-n" 2>/dev/null || echo 0); n=$((n + 1)); printf '%s' "$n" > "$CTL/systemctl-n"
rc=0
if [ -f "$CTL/systemctl-plan" ]; then
  total=$(grep -c . "$CTL/systemctl-plan"); [ "$n" -gt "$total" ] && n=$total
  rc=$(sed -n "${n}p" "$CTL/systemctl-plan")
fi
if [ "${rc:-0}" -eq 0 ]; then
  case "${1:-}" in
    stop) touch "$CTL/systemctl-inactive" ;;
    restart) rm -f "$CTL/systemctl-inactive" ;;
  esac
fi
exit "${rc:-0}"
EOF

cat > "$SHIMS/curl" <<'EOF'
#!/usr/bin/env bash
# NEVER touches any network. Numbered fixtures are consumed by call count, then the unnumbered
# body/rc is the repeating fallback.
echo "curl $*" >> "$CTL/curl.log"
n=$(cat "$CTL/curl-n" 2>/dev/null || echo 0); n=$((n + 1)); printf '%s' "$n" > "$CTL/curl-n"
body="$CTL/curl-body-$n"; [ -f "$body" ] || body="$CTL/curl-body"
rcfile="$CTL/curl-rc-$n"; [ -f "$rcfile" ] || rcfile="$CTL/curl-rc"
rc=""; [ -f "$rcfile" ] && rc=$(cat "$rcfile")
if [ -f "$body" ]; then cat "$body"; exit "${rc:-0}"; fi
exit "${rc:-7}"
EOF

cat > "$SHIMS/sleep" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF

cat > "$SHIMS/ldd" <<'EOF'
#!/usr/bin/env bash
# Prints $CTL/ldd-out if a scenario planted one (to simulate "not found"), else one resolved lib.
if [ -f "$CTL/ldd-out" ]; then cat "$CTL/ldd-out"; else echo "	libc.so.6 (0x0000000000000000)"; fi
EOF

chmod +x "$SHIMS"/*

# ---- scenario plumbing ------------------------------------------------------------------------
SB=""; BIN_DIR=""; CTL=""; OUT=""; RC=0; SIGNAL_AT=""
GOOD_COMMIT=cafe1234cafe1234cafe1234cafe1234cafe1234
WRONG_COMMIT=deadbeefdeadbeefdeadbeefdeadbeefdeadbeef
OLD_COMMIT=0000000000000000000000000000000000000000

new_sandbox() { # <name>
  SB="$WORK/sb-$1"
  BIN_DIR="$SB/bin"
  CTL="$SB/ctl"
  mkdir -p "$BIN_DIR" "$CTL"
  SIGNAL_AT=""
}

make_elf() { # <path> <marker>  - fake x86-64 ELF: real magic and e_machine bytes, marker after
  printf '\x7f\x45\x4c\x46\x02\x01\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x02\x00\x3e\x00' > "$1"
  printf 'SELFTEST PAYLOAD %s\n' "$2" >> "$1"
}

seed_live() { printf 'OLD-GOOD-BINARY\n' > "$BIN_DIR/covex-backend"; }

run_installer_script() { # <installer> <new-bin> <sha> [commit] [check-only: 0 or 1]
  local installer="$1" bin="$2" sha="$3" commit="${4:-}"
  OUT=$(PATH="$SHIMS:$PATH" CTL="$CTL" \
        COVEX_DEPLOY_BIN_DIR="$BIN_DIR" \
        COVEX_DEPLOY_HEALTH_TRIES=3 \
        COVEX_DEPLOY_HEALTH_GAP=0 \
        COVEX_DEPLOY_CHECK_ONLY="${5:-0}" \
        COVEX_DEPLOY_TEST_SIGNAL_AT="${SIGNAL_AT:-}" \
        bash "$installer" "$bin" "$sha" ${commit:+"$commit"} 2>&1)
  RC=$?
}

run_installer() { run_installer_script "$INSTALLER" "$@"; }

run_legacy_bootstrap() { # <new-bin> <sha> <full-commit>
  OUT=$(PATH="$SHIMS:$PATH" CTL="$CTL" \
        COVEX_DEPLOY_BIN_DIR="$BIN_DIR" \
        COVEX_DEPLOY_HEALTH_TRIES=3 \
        COVEX_DEPLOY_HEALTH_GAP=0 \
        COVEX_DEPLOY_TEST_SIGNAL_AT="${SIGNAL_AT:-}" \
        bash "$INSTALLER" --bootstrap-legacy-unidentified "$1" "$2" "$3" 2>&1)
  RC=$?
}

run_coordinated_rollback() { # <failed-commit>
  OUT=$(PATH="$SHIMS:$PATH" CTL="$CTL" \
        COVEX_DEPLOY_BIN_DIR="$BIN_DIR" \
        COVEX_DEPLOY_HEALTH_TRIES=3 \
        COVEX_DEPLOY_HEALTH_GAP=0 \
        COVEX_DEPLOY_TEST_SIGNAL_AT="${SIGNAL_AT:-}" \
        bash "$INSTALLER" --rollback-prev "$1" 2>&1)
  RC=$?
}

healthy_status() { # <commit>
  printf '{"status":"ok","git_commit":"%.8s","git_commit_full":"%s","node_connected":true,"node_sync":{"mainnet":{"connected":true,"stalled":false,"behind_daa":0}}}\n' "$1" "$1"
}

anonymous_healthy_status() {
  printf '{"status":"ok","node_connected":true,"node_sync":{"mainnet":{"connected":true,"stalled":false,"behind_daa":0}}}\n'
}

lagging_status() { # <commit>
  printf '{"status":"ok","git_commit":"%.8s","git_commit_full":"%s","node_connected":true,"node_sync":{"mainnet":{"connected":true,"stalled":false,"behind_daa":9}}}\n' "$1" "$1"
}

must() { # <name> <cmd...>  - one graded demand
  local name="$1"; shift
  CASES=$((CASES + 1))
  if "$@"; then
    echo "ok   [$name]"
  else
    echo "FAIL [$name]"
    printf '%s\n' "$OUT" | sed 's/^/             | /' | head -25
    FAILURES=$((FAILURES + 1))
  fi
}

# Under pipefail, a successful early grep -q can close the pipe while
# printf is still writing a long diagnostic. Give grep the complete log.
out_has()    { grep -q -- "$1" <<<"$OUT"; }
status_has() { grep -q "$1" "$BIN_DIR/last-deploy.txt" 2>/dev/null; }
live_has()   { grep -q "$1" "$BIN_DIR/covex-backend" 2>/dev/null; }
absent()     { [ ! -f "$1" ]; }
exited_red() { [ "$RC" -ne 0 ]; }
exited_ok()  { [ "$RC" -eq 0 ]; }

# A rollback near the start of a long diagnostic must still be counted.
OUT="ROLLING BACK"$'\n'"$(printf '%0524288d' 1)"
must "long output: finds rollback" out_has "ROLLING BACK"
OUT=""

# ---- 1. the happy path must stay green ---------------------------------------------------------
new_sandbox happy; seed_live
make_elf "$SB/new" "v2"
SHA=$(sha256sum "$SB/new" | cut -d' ' -f1)
healthy_status "$GOOD_COMMIT" > "$CTL/curl-body"
healthy_status "$OLD_COMMIT" > "$CTL/curl-body-1"
run_installer "$SB/new" "$SHA" "$GOOD_COMMIT"
must "happy: exits 0"                          exited_ok
must "happy: prints DEPLOY OK"                 out_has "DEPLOY OK"
must "happy: status file records PASS"         status_has "^PASS "
must "happy: the new binary is live"           live_has "SELFTEST PAYLOAD v2"
must "happy: the previous binary is kept"      grep -q "OLD-GOOD-BINARY" "$BIN_DIR/covex-backend.prev"
must "happy: live identity metadata is atomic" grep -q "^commit=$GOOD_COMMIT$" "$BIN_DIR/covex-backend.live.meta"
must "happy: announces the effective paths"    out_has "paths: live="
must "happy: names the environment overrides"  out_has "COVEX_DEPLOY_BIN_DIR"

# ---- 1a. the explicit legacy-unidentified bridge preserves bytes without inventing a commit ---
new_sandbox legacy-bootstrap
make_elf "$BIN_DIR/covex-backend" "legacy-live-before-bootstrap"
LEGACY_SHA=$(sha256sum "$BIN_DIR/covex-backend" | cut -d' ' -f1)
make_elf "$SB/new" "identified-release-after-bootstrap"
SHA=$(sha256sum "$SB/new" | cut -d' ' -f1)
anonymous_healthy_status > "$CTL/curl-body-1"
healthy_status "$GOOD_COMMIT" > "$CTL/curl-body"
run_legacy_bootstrap "$SB/new" "$SHA" "$GOOD_COMMIT"
must "legacy bootstrap: exits 0"                         exited_ok
must "legacy bootstrap: explicitly says no commit invented" out_has "no git commit was invented"
must "legacy bootstrap: exact old binary is preserved"   grep -q "legacy-live-before-bootstrap" "$BIN_DIR/covex-backend.prev"
must "legacy bootstrap: previous sha is exact"           grep -q "^sha256=$LEGACY_SHA$" "$BIN_DIR/covex-backend.prev.meta"
must "legacy bootstrap: previous identity is non-commit" grep -q '^identity=legacy-unidentified$' "$BIN_DIR/covex-backend.prev.meta"
must "legacy bootstrap: previous metadata has no commit" bash -c '! grep -q "^commit=" "$1"' _ "$BIN_DIR/covex-backend.prev.meta"
must "legacy bootstrap: new exact commit is live"        grep -q "^commit=$GOOD_COMMIT$" "$BIN_DIR/covex-backend.live.meta"

# This is the coordinated frontend-failure path: after the backend succeeds, explicitly put the
# byte-for-byte anonymous predecessor back and accept it only after full mainnet health is proven.
rm -f "$CTL/curl-n"
healthy_status "$GOOD_COMMIT" > "$CTL/curl-body-1"
anonymous_healthy_status > "$CTL/curl-body"
run_coordinated_rollback "$GOOD_COMMIT"
must "legacy coordinated rollback: exits 0"                   exited_ok
must "legacy coordinated rollback: restores exact old bytes"  grep -q "legacy-live-before-bootstrap" "$BIN_DIR/covex-backend"
must "legacy coordinated rollback: publishes non-commit live identity" grep -q '^identity=legacy-unidentified$' "$BIN_DIR/covex-backend.live.meta"
must "legacy coordinated rollback: live metadata has no commit" bash -c '! grep -q "^commit=" "$1"' _ "$BIN_DIR/covex-backend.live.meta"
must "legacy coordinated rollback: reports full proof"         out_has "exact legacy-unidentified binary and full mainnet health verified"

# The anonymous path is opt-in. A normal deploy still refuses an unidentified predecessor.
new_sandbox legacy-needs-explicit-flag
make_elf "$BIN_DIR/covex-backend" "anonymous-live"
make_elf "$SB/new" "new-would-be-good"
SHA=$(sha256sum "$SB/new" | cut -d' ' -f1)
anonymous_healthy_status > "$CTL/curl-body"
run_installer "$SB/new" "$SHA" "$GOOD_COMMIT"
must "legacy normal path: exits nonzero"                  exited_red
must "legacy normal path: names explicit bootstrap"       out_has "explicit --bootstrap-legacy-unidentified"
must "legacy normal path: live bytes untouched"           live_has "anonymous-live"
must "legacy normal path: no previous snapshot published" absent "$BIN_DIR/covex-backend.prev"

# The flag cannot downgrade a process that already has an identity, even when it is healthy.
new_sandbox legacy-refuses-identified
make_elf "$BIN_DIR/covex-backend" "already-identified"
make_elf "$SB/new" "new-identified"
SHA=$(sha256sum "$SB/new" | cut -d' ' -f1)
healthy_status "$OLD_COMMIT" > "$CTL/curl-body"
run_legacy_bootstrap "$SB/new" "$SHA" "$GOOD_COMMIT"
must "legacy identified refusal: exits nonzero"       exited_red
must "legacy identified refusal: names published commit" out_has "publishes commit '$OLD_COMMIT'"
must "legacy identified refusal: live bytes untouched" live_has "already-identified"

# Merely malformed identity fields are also not anonymous and cannot enter the bridge.
new_sandbox legacy-refuses-malformed-identity
make_elf "$BIN_DIR/covex-backend" "malformed-identity-live"
make_elf "$SB/new" "new-identified"
SHA=$(sha256sum "$SB/new" | cut -d' ' -f1)
printf '{"status":"ok","git_commit_full":"bad","node_connected":true,"node_sync":{"mainnet":{"connected":true,"stalled":false,"behind_daa":0}}}\n' > "$CTL/curl-body"
run_legacy_bootstrap "$SB/new" "$SHA" "$GOOD_COMMIT"
must "legacy malformed identity refusal: exits nonzero"       exited_red
must "legacy malformed identity refusal: names identity field" out_has "unexpectedly publishes identity field"
must "legacy malformed identity refusal: live bytes untouched" live_has "malformed-identity-live"

# A retry after a coordinated legacy rollback is allowed only when live metadata still matches the
# exact anonymous binary. This catches disk or metadata tampering before a new snapshot is created.
new_sandbox legacy-live-metadata-tamper
make_elf "$BIN_DIR/covex-backend" "legacy-live-after-rollback"
make_elf "$SB/new" "new-identified"
SHA=$(sha256sum "$SB/new" | cut -d' ' -f1)
printf 'identity=legacy-unidentified\nsha256=%064d\n' 0 > "$BIN_DIR/covex-backend.live.meta"
anonymous_healthy_status > "$CTL/curl-body"
run_legacy_bootstrap "$SB/new" "$SHA" "$GOOD_COMMIT"
must "legacy live metadata tamper: exits nonzero"          exited_red
must "legacy live metadata tamper: names exact mismatch"   out_has "metadata does not match the exact live binary"
must "legacy live metadata tamper: no snapshot published"  absent "$BIN_DIR/covex-backend.prev"

# A tampered legacy snapshot can never be used by the coordinated rollback path.
new_sandbox legacy-tamper
make_elf "$BIN_DIR/covex-backend" "failed-new-release"
make_elf "$BIN_DIR/covex-backend.prev" "preserved-legacy-release"
LIVE_SHA=$(sha256sum "$BIN_DIR/covex-backend" | cut -d' ' -f1)
PREV_SHA=$(sha256sum "$BIN_DIR/covex-backend.prev" | cut -d' ' -f1)
printf 'commit=%s\nsha256=%s\n' "$GOOD_COMMIT" "$LIVE_SHA" > "$BIN_DIR/covex-backend.live.meta"
printf 'identity=legacy-unidentified\nsha256=%s\n' "$PREV_SHA" > "$BIN_DIR/covex-backend.prev.meta"
printf 'tampered\n' >> "$BIN_DIR/covex-backend.prev"
healthy_status "$GOOD_COMMIT" > "$CTL/curl-body"
run_coordinated_rollback "$GOOD_COMMIT"
must "legacy tamper: exits nonzero"                  exited_red
must "legacy tamper: names previous sha mismatch"    out_has "previous binary sha256 mismatch"
must "legacy tamper: failed release remains live"    live_has "failed-new-release"

# Even exact legacy bytes are insufficient without an anonymous, fully healthy mainnet response.
new_sandbox legacy-runtime-identity-refusal
make_elf "$BIN_DIR/covex-backend" "failed-new-release"
make_elf "$BIN_DIR/covex-backend.prev" "exact-legacy-release"
LIVE_SHA=$(sha256sum "$BIN_DIR/covex-backend" | cut -d' ' -f1)
PREV_SHA=$(sha256sum "$BIN_DIR/covex-backend.prev" | cut -d' ' -f1)
printf 'commit=%s\nsha256=%s\n' "$GOOD_COMMIT" "$LIVE_SHA" > "$BIN_DIR/covex-backend.live.meta"
printf 'identity=legacy-unidentified\nsha256=%s\n' "$PREV_SHA" > "$BIN_DIR/covex-backend.prev.meta"
healthy_status "$GOOD_COMMIT" > "$CTL/curl-body-1"
for n in 2 3 4; do healthy_status "$OLD_COMMIT" > "$CTL/curl-body-$n"; done
healthy_status "$GOOD_COMMIT" > "$CTL/curl-body"
run_coordinated_rollback "$GOOD_COMMIT"
must "legacy runtime identity refusal: exits nonzero"      exited_red
must "legacy runtime identity refusal: rejects identity field" out_has "unexpectedly publishes identity field"
must "legacy runtime identity refusal: failed release restored" live_has "failed-new-release"
must "legacy runtime identity refusal: transaction recovery succeeds" out_has "transaction recovery OK"

# ---- 1b. TERM at every live mutation boundary restores the exact prior release -----------------
# These use the installer's own fault hook to send a real TERM to the installer process. The trap
# must restore both files and restart/prove the prior process before the nonzero exit reaches the
# outer autodeployer.
for point in install_after_swap install_after_restart; do
  new_sandbox "signal-$point"; seed_live
  printf 'commit=%s\nsha256=legacy-metadata-is-restored-byte-for-byte\n' "$OLD_COMMIT" > "$BIN_DIR/covex-backend.live.meta"
  cp "$BIN_DIR/covex-backend.live.meta" "$SB/live-meta.before"
  make_elf "$SB/new" "v2-interrupted-$point"
  SHA=$(sha256sum "$SB/new" | cut -d' ' -f1)
  healthy_status "$OLD_COMMIT" > "$CTL/curl-body"
  SIGNAL_AT="$point"
  run_installer "$SB/new" "$SHA" "$GOOD_COMMIT"
  must "$point: exits nonzero on TERM"               exited_red
  must "$point: exact prior binary restored"         live_has "OLD-GOOD-BINARY"
  must "$point: exact prior metadata restored"       cmp -s "$SB/live-meta.before" "$BIN_DIR/covex-backend.live.meta"
  must "$point: prior runtime is proven healthy"     out_has "transaction recovery OK"
  must "$point: pessimistic status remains FAIL"     status_has "^FAIL "
done

for point in rollback_after_swap rollback_after_restart; do
  new_sandbox "signal-$point"
  make_elf "$BIN_DIR/covex-backend" "failed-target-before-$point"
  make_elf "$BIN_DIR/covex-backend.prev" "previous-target-for-$point"
  LIVE_SHA=$(sha256sum "$BIN_DIR/covex-backend" | cut -d' ' -f1)
  PREV_SHA=$(sha256sum "$BIN_DIR/covex-backend.prev" | cut -d' ' -f1)
  printf 'commit=%s\nsha256=%s\n' "$GOOD_COMMIT" "$LIVE_SHA" > "$BIN_DIR/covex-backend.live.meta"
  printf 'commit=%s\nsha256=%s\n' "$OLD_COMMIT" "$PREV_SHA" > "$BIN_DIR/covex-backend.prev.meta"
  cp "$BIN_DIR/covex-backend.live.meta" "$SB/live-meta.before"
  healthy_status "$GOOD_COMMIT" > "$CTL/curl-body"
  SIGNAL_AT="$point"
  run_coordinated_rollback "$GOOD_COMMIT"
  must "$point: exits nonzero on TERM"               exited_red
  must "$point: failed-target binary restored"       live_has "failed-target-before-$point"
  must "$point: failed-target metadata restored"     cmp -s "$SB/live-meta.before" "$BIN_DIR/covex-backend.live.meta"
  must "$point: failed-target runtime proven"        out_has "transaction recovery OK"
  must "$point: pessimistic status remains FAIL"     status_has "^FAIL "
done

# A first installation has no old executable to restart. TERM after the new process starts must
# stop and prove that process inactive before removing its only on-disk binary.
new_sandbox signal-first-install-after-restart
make_elf "$SB/new" "first-install-interrupted"
SHA=$(sha256sum "$SB/new" | cut -d' ' -f1)
SIGNAL_AT=install_after_restart
run_installer "$SB/new" "$SHA" "$GOOD_COMMIT"
must "first-install TERM: exits nonzero"              exited_red
must "first-install TERM: uncommitted binary removed" absent "$BIN_DIR/covex-backend"
must "first-install TERM: service stop was requested" grep -q "systemctl stop" "$CTL/systemctl.log"
must "first-install TERM: inactive state was proven"  grep -q "systemctl is-active --quiet" "$CTL/systemctl.log"
must "first-install TERM: recovery reports success"   out_has "transaction recovery OK"
must "first-install TERM: pessimistic status remains" status_has "^FAIL "

# The same guarantee applies when a first binary starts but never reaches healthy mainnet state.
new_sandbox unhealthy-first-install
make_elf "$SB/new" "first-install-unhealthy"
SHA=$(sha256sum "$SB/new" | cut -d' ' -f1)
for n in 1 2 3; do lagging_status "$GOOD_COMMIT" > "$CTL/curl-body-$n"; done
run_installer "$SB/new" "$SHA" "$GOOD_COMMIT"
must "unhealthy first install: exits nonzero"              exited_red
must "unhealthy first install: uncommitted binary removed" absent "$BIN_DIR/covex-backend"
must "unhealthy first install: service stop was requested" grep -q "systemctl stop" "$CTL/systemctl.log"
must "unhealthy first install: inactive state was proven"  grep -q "systemctl is-active --quiet" "$CTL/systemctl.log"
must "unhealthy first install: pessimistic status remains" status_has "^FAIL "

# ---- 2. a corrupted payload is refused BEFORE any install action -------------------------------
new_sandbox sha; seed_live
make_elf "$SB/new" "v2"
SHA=$(sha256sum "$SB/new" | cut -d' ' -f1)
printf 'X' >> "$SB/new"    # corrupted after its checksum was recorded
run_installer "$SB/new" "$SHA" "$GOOD_COMMIT"
must "sha mismatch: non-zero exit"             exited_red
must "sha mismatch: names the mismatch"        out_has "sha256 mismatch"
must "sha mismatch: live binary untouched"     live_has "OLD-GOOD-BINARY"
must "sha mismatch: no backup was made"        absent "$BIN_DIR/covex-backend.prev"
must "sha mismatch: install never ran"         absent "$CTL/install.log"
must "sha mismatch: systemctl never ran"       absent "$CTL/systemctl.log"

# ---- 3. a payload that is not an ELF is refused, even with a correct sha ------------------------
new_sandbox elf; seed_live
printf '#!/bin/sh\necho not a binary\n' > "$SB/new"
SHA=$(sha256sum "$SB/new" | cut -d' ' -f1)
run_installer "$SB/new" "$SHA" "$GOOD_COMMIT"
must "non-ELF: non-zero exit"                  exited_red
must "non-ELF: names the header refusal"       out_has "not a 64-bit ELF"
must "non-ELF: live binary untouched"          live_has "OLD-GOOD-BINARY"
must "non-ELF: install never ran"              absent "$CTL/install.log"

# ---- 4. an ELF for the wrong machine is refused --------------------------------------------------
new_sandbox arch; seed_live
printf '\x7f\x45\x4c\x46\x02\x01\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x02\x00\xb7\x00' > "$SB/new"
printf 'wrong e_machine\n' >> "$SB/new"
SHA=$(sha256sum "$SB/new" | cut -d' ' -f1)
run_installer "$SB/new" "$SHA" "$GOOD_COMMIT"
must "wrong arch: non-zero exit"               exited_red
must "wrong arch: names the e_machine refusal" out_has "ELF but not x86-64"
must "wrong arch: live binary untouched"       live_has "OLD-GOOD-BINARY"

# ---- 5. a missing shared library is refused ------------------------------------------------------
new_sandbox lib; seed_live
make_elf "$SB/new" "v2"
SHA=$(sha256sum "$SB/new" | cut -d' ' -f1)
printf '\tlibmissing.so.9 not found\n' > "$CTL/ldd-out"
run_installer "$SB/new" "$SHA" "$GOOD_COMMIT"
must "missing lib: non-zero exit"              exited_red
must "missing lib: names the refusal"          out_has "missing shared libraries"
must "missing lib: install never ran"          absent "$CTL/install.log"

# ---- 6. a failed restart rolls back to the previous binary ---------------------------------------
new_sandbox restart; seed_live
make_elf "$SB/new" "v2-bad-service"
SHA=$(sha256sum "$SB/new" | cut -d' ' -f1)
printf '1\n0\n' > "$CTL/systemctl-plan"    # new binary refuses to start; rollback restart works
healthy_status "$OLD_COMMIT" > "$CTL/curl-body"
healthy_status "$OLD_COMMIT" > "$CTL/curl-body-1"
lagging_status "$OLD_COMMIT" > "$CTL/curl-body-2"
run_installer "$SB/new" "$SHA" "$GOOD_COMMIT"
must "restart fail: non-zero exit"             exited_red
must "restart fail: announces the rollback"    out_has "ROLLING BACK"
must "restart fail: previous binary reinstalled" live_has "OLD-GOOD-BINARY"
must "restart fail: status FAIL says ROLLED BACK" status_has "ROLLED BACK"

# ---- 6b. the rollback lands but the service is STILL unhealthy ------------------------------------
# The dual failure: the new binary refuses to start, the previous binary reinstalls and restarts
# cleanly, and then the health endpoint never answers (curl rc=7, connection refused, no body).
# This is the worst state the installer can end in while a.prev exists, and it must scream
# MANUAL INTERVENTION rather than report the rollback as if it had fixed anything. This arm of
# rollback() was the one path no drill and no demand ever watched go red until this scenario.
new_sandbox rollbacksick; seed_live
make_elf "$SB/new" "v2-sick-both-ways"
SHA=$(sha256sum "$SB/new" | cut -d' ' -f1)
printf '1\n0\n' > "$CTL/systemctl-plan"    # new binary refuses to start; rollback restart works
healthy_status "$OLD_COMMIT" > "$CTL/curl-body-1"
printf '0' > "$CTL/curl-rc-1"               # pre-deploy health is good
printf '7' > "$CTL/curl-rc"                 # ...but rollback health never answers
run_installer "$SB/new" "$SHA" "$GOOD_COMMIT"
must "rollback unhealthy: non-zero exit"               exited_red
must "rollback unhealthy: previous binary reinstalled" live_has "OLD-GOOD-BINARY"
must "rollback unhealthy: stdout says ROLLBACK ALSO UNHEALTHY" out_has "ROLLBACK ALSO UNHEALTHY"
must "rollback unhealthy: stdout demands manual intervention" out_has "manual intervention required"
must "rollback unhealthy: status file records FAIL"    status_has "^FAIL "
must "rollback unhealthy: status file demands MANUAL INTERVENTION" status_has "MANUAL INTERVENTION"

# ---- 6c. a failed restore cannot be mistaken for a successful rollback ---------------------------
new_sandbox restorefail; seed_live
make_elf "$SB/new" "v2-restore-fails"
SHA=$(sha256sum "$SB/new" | cut -d' ' -f1)
printf '0\n1\n' > "$CTL/install-plan"          # install new succeeds, restore previous fails
healthy_status "$OLD_COMMIT" > "$CTL/curl-body-1"
for n in 2 3 4; do healthy_status "$WRONG_COMMIT" > "$CTL/curl-body-$n"; done
run_installer "$SB/new" "$SHA" "$GOOD_COMMIT"
must "restore fail: non-zero exit"              exited_red
must "restore fail: names the hard failure"     out_has "ROLLBACK RESTORE FAILED"
must "restore fail: status demands intervention" status_has "MANUAL INTERVENTION"
must "restore fail: does not claim rolled back"  bash -c '! grep -q "ROLLED BACK" "$1"' _ "$BIN_DIR/last-deploy.txt"

# ---- 6d. a failed rollback restart cannot be mistaken for health ---------------------------------
new_sandbox rollbackrestart; seed_live
make_elf "$SB/new" "v2-rollback-restart-fails"
SHA=$(sha256sum "$SB/new" | cut -d' ' -f1)
printf '0\n1\n' > "$CTL/systemctl-plan"        # new restart works, rollback restart fails
healthy_status "$OLD_COMMIT" > "$CTL/curl-body-1"
for n in 2 3 4; do healthy_status "$WRONG_COMMIT" > "$CTL/curl-body-$n"; done
run_installer "$SB/new" "$SHA" "$GOOD_COMMIT"
must "rollback restart fail: non-zero exit"      exited_red
must "rollback restart fail: names the failure" out_has "ROLLBACK RESTART FAILED"
must "rollback restart fail: status demands intervention" status_has "MANUAL INTERVENTION"

# ---- 6e. rollback must prove the exact previous process identity ---------------------------------
new_sandbox rollbackidentity; seed_live
make_elf "$SB/new" "v2-wrong-after-rollback"
SHA=$(sha256sum "$SB/new" | cut -d' ' -f1)
healthy_status "$OLD_COMMIT" > "$CTL/curl-body-1"
healthy_status "$WRONG_COMMIT" > "$CTL/curl-body"
run_installer "$SB/new" "$SHA" "$GOOD_COMMIT"
must "rollback identity: non-zero exit"          exited_red
must "rollback identity: remains unhealthy"     out_has "ROLLBACK ALSO UNHEALTHY"
must "rollback identity: names expected old commit" out_has "not '$OLD_COMMIT'"
must "rollback identity: status demands intervention" status_has "MANUAL INTERVENTION"

# ---- 7. serving the WRONG commit is not health ----------------------------------------------------
new_sandbox commit; seed_live
make_elf "$SB/new" "v2-wrong-commit"
SHA=$(sha256sum "$SB/new" | cut -d' ' -f1)
healthy_status "$OLD_COMMIT" > "$CTL/curl-body-1"
healthy_status "$WRONG_COMMIT" > "$CTL/curl-body-2"
healthy_status "$WRONG_COMMIT" > "$CTL/curl-body-3"
healthy_status "$WRONG_COMMIT" > "$CTL/curl-body-4"
healthy_status "$OLD_COMMIT" > "$CTL/curl-body"
run_installer "$SB/new" "$SHA" "$GOOD_COMMIT"
must "wrong commit: non-zero exit"             exited_red
must "wrong commit: names the disagreement"    out_has "runtime commit is '$WRONG_COMMIT' not '$GOOD_COMMIT'"
must "wrong commit: rolls back"                out_has "ROLLING BACK"
must "wrong commit: previous binary reinstalled" live_has "OLD-GOOD-BINARY"

# ---- 8. serving NO commit at all is not health either ---------------------------------------------
# The rot this pins down: an empty RUNNING made the health-wait case patterns degenerate to a
# bare *, so a /status with no git_commit field was accepted as ANY expected commit. Watched
# happening in a sandbox drill of the pre-guard installer.
new_sandbox nocommit; seed_live
make_elf "$SB/new" "v2-anonymous-status"
SHA=$(sha256sum "$SB/new" | cut -d' ' -f1)
healthy_status "$OLD_COMMIT" > "$CTL/curl-body-1"
for n in 2 3 4; do
  printf '{"status":"ok","node_connected":true,"node_sync":{"mainnet":{"connected":true,"stalled":false,"behind_daa":0}}}\n' > "$CTL/curl-body-$n"
done
healthy_status "$OLD_COMMIT" > "$CTL/curl-body"
run_installer "$SB/new" "$SHA" "$GOOD_COMMIT"
must "no commit field: non-zero exit"          exited_red
must "no commit field: names the missing field" out_has "no git_commit_full"
must "no commit field: rolls back"             out_has "ROLLING BACK"

# ---- 8a. an invalid full identity must never fall back to the legacy prefix ----------------------
new_sandbox malformedfull; seed_live
make_elf "$SB/new" "v2-malformed-full"
SHA=$(sha256sum "$SB/new" | cut -d' ' -f1)
printf '{"status":"ok","git_commit":"%.8s","git_commit_full":"bad","node_connected":true,"node_sync":{"mainnet":{"connected":true,"stalled":false,"behind_daa":0}}}\n' "$OLD_COMMIT" > "$CTL/curl-body-1"
run_installer "$SB/new" "$SHA" "$GOOD_COMMIT"
must "malformed full identity: non-zero exit"      exited_red
must "malformed full identity: refuses legacy fallback" out_has "no usable full or legacy commit identity"
must "malformed full identity: live binary untouched" live_has "OLD-GOOD-BINARY"
must "malformed full identity: no backup was created" absent "$BIN_DIR/covex-backend.prev"

# ---- 8b. matching code with an unhealthy mainnet node is rolled back -----------------------------
new_sandbox nodedegraded; seed_live
make_elf "$SB/new" "v2-node-degraded"
SHA=$(sha256sum "$SB/new" | cut -d' ' -f1)
healthy_status "$OLD_COMMIT" > "$CTL/curl-body-1"
for n in 2 3 4; do
  printf '{"status":"ok","git_commit":"%.8s","git_commit_full":"%s","node_connected":false,"node_sync":{"mainnet":{"connected":false,"stalled":false,"behind_daa":9}}}\n' "$GOOD_COMMIT" "$GOOD_COMMIT" > "$CTL/curl-body-$n"
done
healthy_status "$OLD_COMMIT" > "$CTL/curl-body"
run_installer "$SB/new" "$SHA" "$GOOD_COMMIT"
must "node degraded: non-zero exit"            exited_red
must "node degraded: names node_connected"     out_has "node_connected is False"
must "node degraded: rolls back"               out_has "ROLLING BACK"
must "node degraded: previous binary reinstalled" live_has "OLD-GOOD-BINARY"

# ---- 8c. a connected but lagging node is not healthy ---------------------------------------------
new_sandbox nodelag; seed_live
make_elf "$SB/new" "v2-node-lag"
SHA=$(sha256sum "$SB/new" | cut -d' ' -f1)
healthy_status "$OLD_COMMIT" > "$CTL/curl-body-1"
for n in 2 3 4; do lagging_status "$GOOD_COMMIT" > "$CTL/curl-body-$n"; done
healthy_status "$OLD_COMMIT" > "$CTL/curl-body"
run_installer "$SB/new" "$SHA" "$GOOD_COMMIT"
must "node lag: non-zero exit"                 exited_red
must "node lag: names behind_daa"              out_has "behind_daa is 9"
must "node lag: rolls back"                    out_has "ROLLING BACK"
must "node lag: previous binary reinstalled"   live_has "OLD-GOOD-BINARY"

# ---- 9. rollback with NO previous binary must scream, not shrug -----------------------------------
# First-ever install, restart fails, nothing to restore. The service is down on an unproven
# binary; stdout and the status file must both carry FAIL and MANUAL INTERVENTION.
new_sandbox noprev
make_elf "$SB/new" "v1-first-install"
SHA=$(sha256sum "$SB/new" | cut -d' ' -f1)
printf '1\n' > "$CTL/systemctl-plan"       # every restart fails
run_installer "$SB/new" "$SHA" "$GOOD_COMMIT"
must "no prev: non-zero exit"                  exited_red
must "no prev: stdout carries FAIL"            out_has "FAIL"
must "no prev: stdout demands MANUAL INTERVENTION" out_has "MANUAL INTERVENTION"
must "no prev: says the transaction guard will remove it" out_has "transaction guard will remove"
must "no prev: status file records FAIL"       status_has "^FAIL "

# ---- 10. check-only mode proves deployability and changes nothing ---------------------------------
new_sandbox checkonly; seed_live
make_elf "$SB/new" "v2-check-only"
SHA=$(sha256sum "$SB/new" | cut -d' ' -f1)
printf 'PASS prior-real-deployment\n' > "$BIN_DIR/last-deploy.txt"
run_installer "$SB/new" "$SHA" "$GOOD_COMMIT" 1
must "check-only: exits 0"                     exited_ok
must "check-only: says CHECK-ONLY"             out_has "CHECK-ONLY"
must "check-only: live binary untouched"       live_has "OLD-GOOD-BINARY"
must "check-only: prior live verdict untouched" grep -qxF "PASS prior-real-deployment" "$BIN_DIR/last-deploy.txt"
must "check-only: install never ran"           absent "$CTL/install.log"
must "check-only: systemctl never ran"         absent "$CTL/systemctl.log"

# ---- 10b. every ordinary candidate is bound to a full commit before any live mutation ------------
new_sandbox missingcommit; seed_live
make_elf "$SB/new" "v2-missing-commit"
SHA=$(sha256sum "$SB/new" | cut -d' ' -f1)
printf 'PASS prior-real-deployment\n' > "$BIN_DIR/last-deploy.txt"
printf 'sentinel-live-meta\n' > "$BIN_DIR/covex-backend.live.meta"
run_installer "$SB/new" "$SHA"
must "missing commit: non-zero exit"                 exited_red
must "missing commit: demands full commit"           out_has "<full-commit>"
must "missing commit: live binary untouched"         live_has "OLD-GOOD-BINARY"
must "missing commit: deployment verdict untouched"  grep -qxF "PASS prior-real-deployment" "$BIN_DIR/last-deploy.txt"
must "missing commit: live metadata untouched"       grep -qxF "sentinel-live-meta" "$BIN_DIR/covex-backend.live.meta"
must "missing commit: no previous binary created"    absent "$BIN_DIR/covex-backend.prev"
must "missing commit: install never ran"             absent "$CTL/install.log"
must "missing commit: systemctl never ran"           absent "$CTL/systemctl.log"

new_sandbox missingcommit-checkonly; seed_live
make_elf "$SB/new" "v2-missing-commit-check-only"
SHA=$(sha256sum "$SB/new" | cut -d' ' -f1)
printf 'PASS prior-real-deployment\n' > "$BIN_DIR/last-deploy.txt"
run_installer_script "$INSTALLER" "$SB/new" "$SHA" "" 1
must "check-only missing commit: non-zero exit"                exited_red
must "check-only missing commit: deployment verdict untouched" grep -qxF "PASS prior-real-deployment" "$BIN_DIR/last-deploy.txt"
must "check-only missing commit: live binary untouched"        live_has "OLD-GOOD-BINARY"
must "check-only missing commit: install never ran"            absent "$CTL/install.log"
must "check-only missing commit: systemctl never ran"          absent "$CTL/systemctl.log"

new_sandbox shortcommit; seed_live
make_elf "$SB/new" "v2-short-identity"
SHA=$(sha256sum "$SB/new" | cut -d' ' -f1)
run_installer "$SB/new" "$SHA" cafe1234
must "short commit: non-zero exit"              exited_red
must "short commit: demands full object id"     out_has "full 40- or 64-character object id"
must "short commit: live binary untouched"      live_has "OLD-GOOD-BINARY"
must "short commit: install never ran"          absent "$CTL/install.log"

# ---- 11. coordinated rollback works even when the failed process is dead ---------------------------
new_sandbox coordinatedoffline
make_elf "$BIN_DIR/covex-backend" "failed-target"
make_elf "$BIN_DIR/covex-backend.prev" "previous-target"
LIVE_SHA=$(sha256sum "$BIN_DIR/covex-backend" | cut -d' ' -f1)
PREV_SHA=$(sha256sum "$BIN_DIR/covex-backend.prev" | cut -d' ' -f1)
printf 'commit=%s\nsha256=%s\n' "$GOOD_COMMIT" "$LIVE_SHA" > "$BIN_DIR/covex-backend.live.meta"
printf 'commit=%s\nsha256=%s\n' "$OLD_COMMIT" "$PREV_SHA" > "$BIN_DIR/covex-backend.prev.meta"
printf '7' > "$CTL/curl-rc-1"
healthy_status "$OLD_COMMIT" > "$CTL/curl-body"
run_coordinated_rollback "$GOOD_COMMIT"
must "coordinated offline rollback: exits 0" exited_ok
must "coordinated offline rollback: proves disk identity" out_has "metadata and binary sha256 prove"
must "coordinated offline rollback: previous binary restored" live_has "SELFTEST PAYLOAD previous-target"
must "coordinated offline rollback: live metadata follows restore" grep -q "^commit=$OLD_COMMIT$" "$BIN_DIR/covex-backend.live.meta"

new_sandbox coordinatedmismatch
make_elf "$BIN_DIR/covex-backend" "failed-target"
make_elf "$BIN_DIR/covex-backend.prev" "previous-target"
LIVE_SHA=$(sha256sum "$BIN_DIR/covex-backend" | cut -d' ' -f1)
PREV_SHA=$(sha256sum "$BIN_DIR/covex-backend.prev" | cut -d' ' -f1)
printf 'commit=%s\nsha256=%064d\n' "$GOOD_COMMIT" 0 > "$BIN_DIR/covex-backend.live.meta"
printf 'commit=%s\nsha256=%s\n' "$OLD_COMMIT" "$PREV_SHA" > "$BIN_DIR/covex-backend.prev.meta"
run_coordinated_rollback "$GOOD_COMMIT"
must "coordinated mismatch: non-zero exit" exited_red
must "coordinated mismatch: names live sha mismatch" out_has "live binary sha256"
must "coordinated mismatch: does not install previous binary" live_has "SELFTEST PAYLOAD failed-target"

# ---- 12. preflight refusals ------------------------------------------------------------------------
new_sandbox usage
OUT=$(PATH="$SHIMS:$PATH" CTL="$CTL" COVEX_DEPLOY_BIN_DIR="$BIN_DIR" bash "$INSTALLER" 2>&1); RC=$?
must "no arguments: non-zero exit"             exited_red
must "no arguments: prints usage"              out_has "usage:"

new_sandbox nofile
OUT=$(PATH="$SHIMS:$PATH" CTL="$CTL" COVEX_DEPLOY_BIN_DIR="$BIN_DIR" bash "$INSTALLER" "$SB/does-not-exist" 0000 "$GOOD_COMMIT" 2>&1); RC=$?
must "missing payload file: non-zero exit"     exited_red
must "missing payload file: names the path"    out_has "no such file"

# ---- 13. an environment override can never be silent ------------------------------------------------
# The installer's live binary path and health endpoint are overridable from the environment, and
# the box's (deleted) autodeploy sourced /etc/covex/autodeploy.env into the environment it ran the
# installer in, as root. Until iter-03 nothing printed those values and nothing checked them, so a
# redirected run looked exactly like a normal one in the journal and in last-deploy.txt. Two
# demands per knob: a nonsense value is refused outright, and (in scenario 1 above) the effective
# values are announced on a run that succeeds.
new_sandbox relbindir
OUT=$( cd "$SB" && PATH="$SHIMS:$PATH" CTL="$CTL" COVEX_DEPLOY_BIN_DIR="bin" \
       bash "$INSTALLER" "$SB/new" 0000 "$GOOD_COMMIT" 2>&1 ); RC=$?
must "relative BIN_DIR: non-zero exit"           exited_red
must "relative BIN_DIR: demands an absolute path" out_has "must be an absolute path"

new_sandbox schemelesshealth
OUT=$(PATH="$SHIMS:$PATH" CTL="$CTL" COVEX_DEPLOY_BIN_DIR="$BIN_DIR" \
      COVEX_DEPLOY_HEALTH="127.0.0.1:3006/status" \
      bash "$INSTALLER" "$SB/new" 0000 "$GOOD_COMMIT" 2>&1); RC=$?
must "schemeless HEALTH: non-zero exit"          exited_red
must "schemeless HEALTH: demands an absolute URL" out_has "must be an absolute http"

# ---- verdict ---------------------------------------------------------------------------------------
echo
if [ "$FAILURES" != "0" ]; then
  echo "SELFTEST: FAIL ($FAILURES of $CASES demands behaved wrongly)."
  echo "          Until this passes, nothing install-binary.sh says about a deploy can be trusted."
  exit 1
fi
echo "SELFTEST: PASS ($CASES demands: the installer deploys a good binary, refuses a corrupted or"
echo "          wrong-architecture or unlinkable one before touching the live path, rolls back on a"
echo "          failed restart, wrong identity, or degraded mainnet health, preserves an anonymous"
echo "          legacy predecessor by exact sha without inventing a commit, screams for a human when the"
echo "          rollback itself stays unhealthy or there is nothing to roll back to, and announces"
echo "          its effective paths while refusing a non-absolute override of either of them)."
exit 0
