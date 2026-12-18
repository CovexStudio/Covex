#!/usr/bin/env python3
"""Exercise the real Covex compile handler in isolated Linux test processes.

No sockets, database, application config files, submitted source or signing.
The ignored Rust test checks compiler SHA-256 and exact fixture bytecode.
"""

import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time

BACKEND = Path(__file__).resolve().parents[1] / "backend"
TEST_NAME = "compiler::tests::capacity_compiler_local"


def test_binary():
    result = subprocess.run(
        ["cargo", "test", "--offline", "--locked", "--release", "--bin",
         "covex-backend", "--no-run", "--message-format=json-render-diagnostics"],
        cwd=BACKEND, capture_output=False, stdout=subprocess.PIPE, text=True, check=True,
    )
    paths = [record["executable"] for record in map(json.loads, result.stdout.splitlines())
             if record.get("executable") and record.get("target", {}).get("name") == "covex-backend"]
    if len(paths) != 1:
        raise RuntimeError("Could not identify the Covex backend test binary")
    return paths[0]


def resident(pid):
    try:
        for line in Path(f"/proc/{pid}/status").read_text().splitlines():
            if line.startswith("VmRSS:"):
                return int(line.split()[1])
    except (FileNotFoundError, ProcessLookupError):
        pass
    return 0


def compiler_resident(pid, silverc):
    # Exclude forked children that still share the entire parent's address
    # space while waiting for exec. RSS sums can still include shared pages.
    try:
        if os.readlink(f"/proc/{pid}/exe") == silverc:
            return resident(pid)
    except (FileNotFoundError, ProcessLookupError, PermissionError):
        pass
    return 0


def children_of(pid):
    children = set()
    for path in Path(f"/proc/{pid}/task").glob("*/children"):
        try:
            children.update(map(int, path.read_text().split()))
        except (FileNotFoundError, ProcessLookupError):
            pass
    return children


def run(binary, silverc, workers, rounds):
    peak_api = peak_children = peak_total = peak_count = 0
    with tempfile.TemporaryDirectory(prefix="covex_capacity_") as workspace:
        # Keep the entire test environment separate from any local deployment.
        env = {
            "PATH": os.defpath, "SILVERC_PATH": silverc, "TMPDIR": workspace,
            "COVEX_COMPILE_CONCURRENCY": "4", "COVEX_BENCH_WORKERS": str(workers),
            "COVEX_BENCH_ROUNDS": str(rounds),
        }
        with subprocess.Popen(
            [binary, TEST_NAME, "--exact", "--ignored", "--nocapture", "--test-threads=1"],
            cwd=workspace, env=env, stdout=subprocess.PIPE, text=True,
        ) as process:
            deadline = time.monotonic() + 90
            while process.poll() is None:
                if time.monotonic() > deadline:
                    process.kill()
                    raise RuntimeError("Local benchmark exceeded 90 seconds")
                api = resident(process.pid)
                children = children_of(process.pid)
                compilers = sum(compiler_resident(pid, silverc) for pid in children)
                peak_api = max(peak_api, api)
                peak_children = max(peak_children, compilers)
                peak_total = max(peak_total, api + compilers)
                peak_count = max(peak_count, len(children))
                time.sleep(0.001)
            output, _ = process.communicate()
            if process.returncode:
                raise RuntimeError(f"Local benchmark failed with status {process.returncode}")
        if list(Path(workspace).iterdir()):
            raise RuntimeError("Compiler left a workspace behind")
    report = json.loads(output.split("COVEX_CAPACITY ", 1)[1].splitlines()[0])
    report.update(peak_api_rss_kib=peak_api, peak_children_rss_kib=peak_children,
                  peak_total_rss_kib=peak_total, peak_children=peak_count)
    if peak_count > 4 or report["verified"] + report["busy"] != workers * rounds:
        raise RuntimeError("Compiler concurrency or accounting mismatch")
    if workers <= 4 and report["busy"]:
        raise RuntimeError("Unexpected refusal inside the nominal worker budget")
    return report


if __name__ == "__main__":
    path = shutil.which(os.environ.get("SILVERC_PATH", "silverc"))
    if not path or not Path("/proc/self/status").is_file():
        raise SystemExit("Requires Linux /proc and the pinned SILVERC_PATH")
    executable = test_binary()
    for count, iterations in [(1, 32), (4, 16), (32, 1)]:
        print(json.dumps(run(executable, str(Path(path).resolve()), count, iterations)), flush=True)
