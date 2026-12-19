#!/usr/bin/env python3
"""Check only this pack's public, unsigned v1 examples. No browser, npm or RPC."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

PACK = Path(__file__).resolve().parents[2] / "docs/studio-examples"
FILES = ("01-savings", "02-vault", "03-escrow", "04-restricted", "05-successor",
         "05b-next-state", "06-fallback", "07-combination", "08-raw", "09-offline")


def require(ok):
    if not ok:
        raise ValueError("fixture mismatch")


def digest(data):
    return hashlib.blake2b(data, digest_size=32).hexdigest()


def lock(redeem):
    return "aa20" + digest(bytes.fromhex(redeem)) + "87"


def push(raw):
    if not raw:
        return "00"
    if len(raw) == 1 and 1 <= raw[0] <= 16:
        return f"{80+raw[0]:02x}"
    if raw == b"\x81":
        return "4f"
    require(len(raw) <= 75)
    return f"{len(raw):02x}" + raw.hex()


def number(value, signed=False):
    n = int(value)
    require(0 < n < 2**63)
    raw = n.to_bytes((n.bit_length() + 7) // 8, "little")
    if signed and raw[-1] >= 128:
        raw += b"\x00"
    return push(raw)


def rule(item, keys):
    op = item["type"]
    if op == "approve":
        return "20" + keys[item["who"]] + "ad"
    if op == "quorum":
        return (number(item["required"]) + "".join("20" + keys[k] for k in item["who"])
                + number(len(item["who"])) + "af")
    if op in ("delay", "time"):
        return number(item["value"]) + ("b1" if op == "delay" else "b0")
    if op == "amount":
        return "b4519d00c2" + number(item["value"], signed=True) + "9d"
    if op == "secret":
        return "aa20" + item["value"] + "88"
    if op in ("pay", "next"):
        dest = "20" + keys[item["who"]] + "ac" if op == "pay" else item["value"]
        return "b4519d00c3" + push(bytes.fromhex("0000" + dest)) + "88"
    raise ValueError("unsupported example")


def project(name):
    data = json.loads((PACK / (name + ".json")).read_text(encoding="utf-8"))
    checksum = data.pop("checksum")
    canonical = json.dumps(data, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    require(digest(canonical.encode()) == checksum and set(data) == {"project", "artifact"})
    p = data["project"]
    require(p["network"] == "mainnet" and p["schema"] == 1)
    require(all(actor["publicKey"] == "" for actor in p["actors"]))
    expected = {"format": "raw", "bytes": p["raw"]} if p["raw"] else {"format": "draft"}
    require(data["artifact"] == expected)
    return p


def reconstruct(p, keys):
    if p["raw"]:
        return p["raw"]
    paths = ["".join(rule(r, keys) for r in path["rules"]) + "51" for path in p["paths"]]
    require(len(paths) in (1, 2))
    return paths[0] if len(paths) == 1 else "63" + paths[0] + "67" + paths[1] + "68"


def compare_in_memory():
    # The Node harness passes only its transient public identities, no signatures.
    keys = json.load(sys.stdin)
    require(set(keys) == set("abcd") and all(len(bytes.fromhex(x)) == 32 for x in keys.values()))
    results = {}
    for name in FILES:
        code = reconstruct(project(name), keys)
        results[name] = {"redeem": code, "lock": lock(code)}
    # Pipe results directly to the checker. Never write session material to disk.
    require(not sys.stdout.isatty())
    json.dump(results, sys.stdout)


def offline():
    pack = {name: project(name) for name in FILES}
    require(pack["05-successor"]["paths"][0]["rules"][0]["value"] == lock(pack["05b-next-state"]["raw"]))
    code = pack["09-offline"]["raw"]
    require(code == "a820" + hashlib.sha256(bytes.fromhex("c0ffee")).hexdigest() + "87")
    require(pack["09-offline"]["witness"] == ["preimage"])
    print("10 public files verified. The successor commits to the included second state.")
    print("09 redeem", code)
    print("09 P2SH", lock(code))
    for sample, expected in (("c0ffee", 0), ("c0ffef", 1)):
        require((hashlib.sha256(bytes.fromhex(sample)).hexdigest() == code[4:-2]) == (expected == 0))
        engine = os.environ.get("COVEX_TOCCATA_EXEC")
        if engine:
            require(Path(engine).is_absolute())
            result = subprocess.run([engine, "witness", code, "00"*8, "00"*8, "01", "push:"+sample],
                                    env={}, capture_output=True, timeout=5)
            require(result.returncode == expected and (not expected or b"EvalFalse" in result.stderr or
                                                        b"False" in result.stderr))
    print("09 matching and changed input confirmed by " +
          ("SHA-256 and native replay." if os.environ.get("COVEX_TOCCATA_EXEC") else
           "SHA-256 only. No native engine configured."))


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--compare", action="store_true", help=argparse.SUPPRESS)
    try:
        compare_in_memory() if cli.parse_args().compare else offline()
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
        sys.exit("Offline example check failed. Verify the files and the configured local engine.")
