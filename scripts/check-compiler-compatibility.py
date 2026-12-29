"""Offline, digest-pinned replay of single-file compiler fixtures. No network or wallet."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

BASE = Path(__file__).resolve().parents[1] / "backend/toccata-engine/samples/phase1"
KINDS = ("singlesig", "hashlock", "timelock", "relative_timelock", "htlc",
         "channel", "deadman", "binary_oracle_select")
PINS = {
    "SILVERC_PATH": "1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f",
    "ARGENTC_PATH": "39c4b06e7fd8b9bf24fa9238779836332006a4f8dba3b55e87a6f6b6095af1ad",
    "CANDIDATE_SILVERC_PATH": "f42dcfe12378d95c23aed28c0ec5589a74fc8a680e6b5012168a42dc151e2a2e",
    "CANDIDATE_ARGENTC_PATH": "1c7cd10a17c8d5622e8f09cf8191d59936a5987efeea1364b30ee3a07960f409",
}
MAX_FILE = 8 * 1024 * 1024


def require(condition):
    if not condition:
        raise ValueError()


def read(path, limit=MAX_FILE):
    require(path.is_file() and not path.is_symlink())
    with path.open("rb") as stream:
        data = stream.read(limit + 1)
    require(0 < len(data) <= limit)
    return data


def sha(data):
    return hashlib.sha256(data).hexdigest()


def canonical(value):
    return sha(json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False,
                          allow_nan=False).encode())


def parse(data):
    def unique(pairs):
        obj = dict(pairs)
        require(len(obj) == len(pairs))
        return obj

    return json.loads(data.decode(), object_pairs_hook=unique, parse_constant=lambda _: require(False))


def octets(values):
    require(isinstance(values, list) and values and
            all(type(n) is int and 0 <= n <= 255 for n in values))
    return bytes(values)


def summarize(artifact):
    # Reject ambiguous schema changes instead of silently ignoring new fields.
    require(artifact.keys() == {"schema_version", "compiler_version", "structs", "contracts"})
    require(type(artifact["schema_version"]) is int and artifact["schema_version"] == 1)
    require(isinstance(artifact["structs"], dict))
    require(re.fullmatch(r"[0-9]{1,4}(?:\.[0-9]{1,4}){2}", artifact["compiler_version"]))
    contracts = artifact["contracts"]
    require(isinstance(contracts, dict) and len(contracts) == 1)
    name, body = next(iter(contracts.items()))
    require(name and body.keys() == {"source_path", "runtime_state", "entries", "compiled"})
    entries = body["entries"]
    require(isinstance(entries, dict) and entries)
    for entry in entries.values():
        require(re.fullmatch(r"[a-fA-F0-9]{8}", entry["dispatch_tag"]))
        require(isinstance(entry["params"], list))
    require(isinstance(body["runtime_state"]["fields"], list))
    compiled = body["compiled"]
    require(compiled.keys() == {"bytecode", "template_hash", "state_span"})
    script = octets(compiled["bytecode"])
    template = octets(compiled["template_hash"])
    require(len(template) == 32)
    span = compiled["state_span"]
    require(span.keys() == {"offset", "len"} and
            all(type(n) is int and n >= 0 for n in span.values()) and sum(span.values()) <= len(script))
    lock = b"\xaa\x20" + hashlib.blake2b(script, digest_size=32).digest() + b"\x87"
    return {
        "compiler_version": artifact["compiler_version"],
        "contract_sha256": sha(name.encode()),
        "entries_sha256": canonical(entries),
        "structs_sha256": canonical(artifact["structs"]),
        "runtime_state_sha256": canonical(body["runtime_state"]),
        "state_span": span,
        "template_sha256": sha(template),
        "redeem_bytes": len(script),
        "redeem_sha256": sha(script),
        "p2sh_script_sha256": sha(lock),
    }


def snapshot(name, output):
    # Run the bytes whose identity was checked, even if a configured symlink moves.
    source = Path(os.environ[name])
    require(source.is_absolute() and os.access(source, os.X_OK))
    data = read(source.resolve(strict=True), 128 * 1024 * 1024)
    require(sha(data) == PINS[name])
    output.write_bytes(data)
    output.chmod(0o500)


def run(directory, binary, *args):
    subprocess.run(["/usr/bin/prlimit", "--as=268435456", "--fsize=8388608", "--core=0",
                    "--", binary, *args], cwd=directory, timeout=20, check=True,
                   env={"HOME": str(directory), "TMPDIR": str(directory), "PATH": "/usr/bin:/bin"},
                   stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def fixture(path, builtin=False):
    if path.is_dir():
        candidates = [p for p in (path / "source.ag", path / "source.sil") if os.path.lexists(p)]
        require(len(candidates) == 1)
        path = candidates[0]
        ctor_file = path.with_name("ctor.json")
        redeem_file = path.with_name("redeem.hex")
        ctor = read(ctor_file) if builtin or os.path.lexists(ctor_file) else None
        expected = bytes.fromhex(read(redeem_file).decode()) if builtin or os.path.lexists(redeem_file) else None
    else:
        ctor = expected = None
    require(path.suffix in {".sil", ".ag"})
    code = read(path, 65536)
    require(not re.search(r"\bimport\b|\x00", code.decode()))
    if ctor is not None:
        require(isinstance(parse(ctor), list))
    if builtin:
        require(("source_sha256 " + sha(code)) in read(path.with_name("meta.txt")).decode().splitlines())
    return code, path.suffix, ctor, expected


def compile_one(directory, prefix, code, suffix, ctor):
    source = "source" + suffix
    (directory / source).write_bytes(code)
    record = {}
    if suffix == ".ag":
        run(directory, directory.parent / (prefix + "ARGENTC_PATH"), "build", source, "--out", "out")
        manifest = parse(read(directory / "out/manifest.json"))
        actors = manifest["actors"]
        require(isinstance(actors, list) and len(actors) == 1)
        actor = actors[0]
        require(re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", actor["name"]))
        require(actor["sil"] == "sil/" + actor["name"] + ".sil")
        source = "out/" + actor["sil"]
        lowered = read(directory / source)
        record.update(manifest_sha256=canonical(manifest), lowering_sha256=sha(lowered))
    args = [source, "-o", "artifact.json"]
    if ctor is not None:
        (directory / "ctor.json").write_bytes(ctor)
        args.extend(["--constructor-args", "ctor.json"])
    run(directory, directory.parent / (prefix + "SILVERC_PATH"), *args)
    artifact = parse(read(directory / "artifact.json"))
    summary = summarize(artifact)
    contract = next(iter(artifact["contracts"].values()))
    # Keep raw bytes inside the isolated process. Only digests and offsets
    # are included in the exported report, even when the programs differ.
    return {**record, **summary}, bytes(contract["compiled"]["bytecode"])


def first_difference(left, right):
    for index, (old, new) in enumerate(zip(left, right)):
        if old != new:
            return index
    return min(len(left), len(right)) if len(left) != len(right) else None


def difference_offsets(old, new, expected):
    offsets = {}
    if old != new:
        offsets["redeem_sha256"] = first_difference(old, new)
    if expected is not None and old != expected:
        offsets["historical_redeem_mismatch"] = first_difference(expected, old)
    return offsets


def compare(old, new, expected=None):
    changes = sorted(key for key in old.keys() | new.keys()
                     if key != "compiler_version" and old.get(key) != new.get(key))
    if expected is not None and old["redeem_sha256"] != sha(expected):
        changes.append("historical_redeem_mismatch")
    if changes == ["lowering_sha256"]:
        return "review_lowering", changes
    return ("mismatch" if changes else "match"), changes


def check(extra):
    cases = [(BASE / kind, True) for kind in KINDS] + [(Path(p), False) for p in extra]
    pins = {}
    rows = []
    with tempfile.TemporaryDirectory(prefix="compiler-replay-") as tmp:
        base = Path(tmp).resolve()
        for number, (path, builtin) in enumerate(cases, 1):
            row = {"case": number}
            rows.append(row)
            stage = "input"
            try:
                code, suffix, ctor, expected = fixture(path, builtin)
                row.update(language="Argent" if suffix == ".ag" else "SilverScript",
                           source_sha256=sha(code), ctor_sha256=sha(ctor) if ctor else None)
                programs = {}
                for lane, prefix in [("historical", ""), ("candidate", "CANDIDATE_")]:
                    for tool in (["ARGENTC_PATH", "SILVERC_PATH"] if suffix == ".ag" else ["SILVERC_PATH"]):
                        name = prefix + tool
                        if name not in pins:
                            stage = "pin:" + name
                            snapshot(name, base / name)
                            pins[name] = PINS[name]
                    stage = lane
                    with tempfile.TemporaryDirectory(dir=base) as scratch:
                        row[lane], programs[lane] = compile_one(Path(scratch), prefix, code, suffix, ctor)
                row["status"], row["changes"] = compare(row["historical"], row["candidate"], expected)
                offsets = difference_offsets(programs["historical"], programs["candidate"], expected)
                if offsets:
                    row["first_difference_offsets"] = offsets
            except (KeyError, ValueError, OSError, TypeError, AttributeError, RecursionError,
                    subprocess.SubprocessError) as exc:
                # Compiler stderr, paths, identifiers and exception messages may contain source.
                row.update(status="error", stage=stage, category=type(exc).__name__)
                if stage.startswith("pin:"):
                    break
    counts = {status: sum(r["status"] == status for r in rows)
              for status in ("match", "review_lowering", "mismatch", "error")}
    return {"pins": pins, "requested": len(cases), "counts": counts, "cases": rows}


if __name__ == "__main__":
    os.umask(0o077)
    try:
        report = check(sys.argv[1:])
    except OSError:
        sys.exit("Unable to create or remove the private compiler workspace.")
    print(json.dumps(report, sort_keys=True, indent=2))
    counts = report["counts"]
    sys.exit(2 if counts["error"] else 1 if counts["mismatch"] or counts["review_lowering"] else 0)
