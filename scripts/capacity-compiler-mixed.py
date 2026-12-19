#!/usr/bin/env python3
"""Offline debug-only handler load and cancellation probes on Linux."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import runpy
import subprocess
import tempfile
import time

shared = runpy.run_path(str(Path(__file__).with_name("capacity-compiler.py")))
PIN = "1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f"


def debug_binary():
    result = subprocess.run(
        ["cargo", "test", "--offline", "--locked", "--jobs", "2", "--bin",
         "covex-backend", "--no-run", "--message-format=json-render-diagnostics"],
        cwd=shared["BACKEND"], stdout=subprocess.PIPE, text=True, check=True,
    )
    paths = [record["executable"] for record in map(json.loads, result.stdout.splitlines())
             if record.get("executable") and record.get("target", {}).get("name") == "covex-backend"]
    if len(paths) != 1:
        raise RuntimeError("Could not identify the debug test executable")
    return paths[0]


def run(binary, silver, engine, seconds, slow):
    name = "obsolete_worker" if slow else "mixed_drafts"
    with tempfile.TemporaryDirectory(prefix="covex_mixed_") as folder:
        root = Path(folder)
        env = dict(TMPDIR=folder, SILVERC_PATH=silver, COVEX_TOCCATA_EXEC=engine,
                   COVEX_COMPILE_CONCURRENCY="1" if slow else "4", COVEX_BENCH_DURATION=str(seconds))
        if slow:
            probe = root / "probe"
            probe.write_text('#!/bin/sh\nprintf "%s\\n" "$$" > "$0.pid"\nexec /bin/sleep 1\n')
            probe.chmod(0o700)
            for key in ["SILVERC_PATH", "ARGENTC_PATH", "COVEX_TOCCATA_EXEC", "COVEX_BENCH_SLOW"]:
                env[key] = str(probe)
        peak_count = peak_total = 0
        with subprocess.Popen(
            [binary, "compiler::capacity::" + name, "--exact", "--ignored", "--nocapture", "--test-threads=1"],
            cwd=folder, env=env, stdout=subprocess.PIPE, text=True,
        ) as process:
            end = time.monotonic() + (10 if slow else seconds + 30)
            while process.poll() is None:
                children = shared["children_of"](process.pid)
                rss = shared["resident"](process.pid) + sum(
                    shared["compiler_resident"](pid, path)
                    for pid in children for path in (silver, engine)
                )
                peak_count = max(peak_count, len(children))
                peak_total = max(peak_total, rss)
                if time.monotonic() > end or rss > 1_048_576 or len(children) > 8:
                    process.kill()
                    raise RuntimeError("Local budget exceeded")
                time.sleep(0.005)
            output, _ = process.communicate()
            if process.returncode or "1 passed" not in output:
                raise RuntimeError("Local handler test failed or did not run")
        if slow:
            probe.unlink()
        if list(root.iterdir()):
            raise RuntimeError("Child workspace or diagnostic files remained after handler exit")
        for line in output.splitlines():
            if line.startswith("test compiler::capacity::"):
                line = line.partition(" ... ")[2]
            if line.startswith(("mixed ", "cancel ")):
                print(line)
        if not slow:
            print(f"sampled peak_total_rss_kib={peak_total} peak_children={peak_count}")


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--seconds", type=int, default=30)
    cli.add_argument("--burst", action="store_true", help="Also run the existing local 32-way burst and a fresh four-worker control")
    args = cli.parse_args()
    if not Path("/proc/self/status").is_file() or not 1 <= args.seconds <= 120:
        raise SystemExit("Requires Linux /proc and 1 to 120 seconds")
    paths = [Path(os.environ.get(k, "")) for k in ("SILVERC_PATH", "COVEX_TOCCATA_EXEC")]
    if not all(p.is_absolute() and p.is_file() and os.access(p, os.X_OK) for p in paths):
        raise SystemExit("Provide absolute SILVERC_PATH and COVEX_TOCCATA_EXEC executable paths")
    if hashlib.sha256(paths[0].read_bytes()).hexdigest() != PIN:
        raise SystemExit("Unexpected compiler digest")
    executable = debug_binary()
    for delayed in (True, False):
        run(executable, *(str(p.resolve()) for p in paths), args.seconds, delayed)

    if args.burst:
        for workers, rounds in [(32, 1), (4, 8)]:
            print(json.dumps(shared["run"](executable, str(paths[0].resolve()), workers, rounds)))
