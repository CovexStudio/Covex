#!/usr/bin/env python3
"""Spend the eight Phase-1 SilverScript samples on toccata-exec.

The committed redeem hex is what production silverc v1.0.0 emitted. This
script checks the source hash, and when SILVERC_PATH is set it recompiles
with that binary and requires the same redeem bytes. It then runs
`toccata-exec witness` for every accept and reject case.

COVEX_TOCCATA_EXEC must be the toccata-exec binary. Nothing is broadcast.
A compiler that rejects `entry` is not the production compiler and fails
closed. This script does not rewrite the committed redeem.
"""

import hashlib
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent / "phase1"
KINDS = (
    "singlesig",
    "hashlock",
    "timelock",
    "relative_timelock",
    "htlc",
    "channel",
    "deadman",
    "binary_oracle_select",
)
COMPILER_PREFIX = "1548bbdd442ae3bc"
PROBE = """pragma silverscript ^0.1.0;

contract Probe() {
    entry spend() {
        require(true);
    }
}
"""


def fail(msg):
    print(msg, file=sys.stderr)
    sys.exit(1)


def usage(msg):
    print(msg, file=sys.stderr)
    sys.exit(2)


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def parse_cases(text):
    cases = []
    cur = None
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split()
        head = parts[0]
        if head == "case":
            if len(parts) != 6:
                fail(f"bad case line: {line}")
            if cur:
                cases.append(cur)
            cid, expect, lock, seq, sigop = parts[1:]
            if expect not in ("accept", "reject"):
                fail(f"bad expect on {cid}")
            cur = {
                "id": cid,
                "expect": expect,
                "lock": int(lock),
                "seq": int(seq),
                "sigop": int(sigop),
                "items": [],
            }
        elif head in ("sig", "push"):
            if cur is None or len(parts) != 2:
                fail(f"bad item line: {line}")
            cur["items"].append((head, parts[1]))
        else:
            fail(f"unknown line: {line}")
    if cur:
        cases.append(cur)
    return cases


def le64(n):
    return n.to_bytes(8, "little").hex()


def compile_with(silverc, source, ctor, dest):
    cmd = [silverc, str(source), "-o", str(dest)]
    if ctor is not None:
        cmd.extend(["--constructor-args", str(ctor)])
    ran = subprocess.run(cmd, capture_output=True, text=True)
    return ran.returncode, (ran.stderr or "") + (ran.stdout or "")


def redeem_of(path):
    art = json.loads(path.read_text())
    contracts = art["contracts"]
    if len(contracts) != 1:
        fail(f"{path} did not contain one contract")
    contract = next(iter(contracts.values()))
    return bytes(contract["compiled"]["bytecode"]).hex()


def main():
    binary = os.environ.get("COVEX_TOCCATA_EXEC", "").strip()
    if not binary:
        usage("COVEX_TOCCATA_EXEC is required")
    probe = subprocess.run([binary], capture_output=True, text=True)
    if "witness" not in (probe.stderr or "") + (probe.stdout or ""):
        usage("this toccata-exec has no witness mode")

    found = sorted(p.name for p in ROOT.iterdir() if p.is_dir())
    if found != sorted(KINDS):
        fail(f"sample set drifted: {found}")

    silverc = os.environ.get("SILVERC_PATH", "").strip()
    tmp = None
    if silverc:
        digest = sha256_bytes(Path(silverc).read_bytes())
        if not digest.startswith(COMPILER_PREFIX):
            usage(f"SILVERC_PATH sha256 prefix is {digest[:16]}, not {COMPILER_PREFIX}")
        tmp = tempfile.TemporaryDirectory(prefix="covex-phase1-")
        code, err = compile_with(silverc, write_probe(tmp.name), None, Path(tmp.name) / "probe.json")
        if code != 0:
            usage("this silverc rejects entry, so it is not the production compiler\n" + err[:300])

    failed = 0
    try:
        for kind in KINDS:
            failed += check_kind(kind, binary, silverc, tmp.name if tmp else None)
    finally:
        if tmp:
            tmp.cleanup()
    if failed:
        fail(f"{failed} sample checks failed")
    print(f"phase1 samples passed: {len(KINDS)} kinds")


def write_probe(directory):
    path = Path(directory) / "probe.sil"
    path.write_text(PROBE)
    return path


def check_kind(kind, binary, silverc, tmp):
    directory = ROOT / kind
    meta = {}
    for line in (directory / "meta.txt").read_text().splitlines():
        line = line.strip()
        if not line:
            continue
        key, value = line.split(" ", 1)
        meta[key] = value
    if meta.get("kind") != kind:
        print(f"{kind}: meta kind mismatch", file=sys.stderr)
        return 1
    if meta.get("compiler_sha256_prefix") != COMPILER_PREFIX:
        print(f"{kind}: compiler prefix mismatch", file=sys.stderr)
        return 1
    source = (directory / "source.sil").read_bytes()
    if sha256_bytes(source) != meta.get("source_sha256"):
        print(f"{kind}: source hash drifted", file=sys.stderr)
        return 1
    redeem = (directory / "redeem.hex").read_text().strip()
    if silverc:
        out = Path(tmp) / f"{kind}.json"
        code, err = compile_with(silverc, directory / "source.sil", directory / "ctor.json", out)
        if code != 0:
            print(f"{kind}: silverc rejected the sample\n{err[:400]}", file=sys.stderr)
            return 1
        got = redeem_of(out)
        if got != redeem:
            print(f"{kind}: recompiled redeem does not match the committed hex", file=sys.stderr)
            return 1
    cases = parse_cases((directory / "cases.txt").read_text())
    if not any(c["expect"] == "accept" for c in cases) or not any(c["expect"] == "reject" for c in cases):
        print(f"{kind}: need an accept and a reject", file=sys.stderr)
        return 1
    log = [f"kind {kind}", f"source_sha256 {meta['source_sha256']}", f"redeem_bytes {len(redeem) // 2}"]
    bad = 0
    for case in cases:
        items = []
        for head, value in case["items"]:
            items.append(f"{head}:{value}")
        cmd = [
            binary,
            "witness",
            redeem,
            le64(case["lock"]),
            le64(case["seq"]),
            f"{case['sigop']:02x}",
            *items,
        ]
        ran = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
        ok = ran.returncode == 0
        want = case["expect"] == "accept"
        stderr = (ran.stderr or "").strip().splitlines()
        first = stderr[0][:200] if stderr else ""
        if ok != want:
            bad += 1
            print(
                f"{kind} {case['id']}: expected {case['expect']} exit, got {ran.returncode} {first}",
                file=sys.stderr,
            )
        log.append(f"case {case['id']} {case['expect']} exit {ran.returncode}")
        if first:
            log.append(f"stderr {first}")
    (directory / "exec.log").write_text("\n".join(log) + "\n")
    return 1 if bad else 0


if __name__ == "__main__":
    main()
