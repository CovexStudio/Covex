"""Check 30-minute paired read reports against independently supplied executable digests."""
import argparse
from collections import Counter
from decimal import Decimal
import hashlib
import json
import math
from pathlib import Path
import re
import sys

COUNTS = {"list": 720, "feed": 720, "actions": 17280, "detail": 17280}
WORKLOAD = "20 reads/s in bursts of 20, fresh HTTP connections"


def require(condition, label):
    if not condition:
        raise ValueError(label)


def decode(raw):
    def unique(pairs):
        obj = dict(pairs)
        require(len(obj) == len(pairs), "Duplicate report field")
        return obj

    def reject(_):
        raise ValueError("Non-finite report value")

    return json.loads(raw, object_pairs_hook=unique, parse_constant=reject)


def number(n, label, *, integer=False, positive=False):
    require((type(n) is int or (not integer and type(n) is float and math.isfinite(n)))
            and 0 <= n < 2**53 and (n > 0 or not positive), label)
    return n


def validate(data, name, pin):
    require(data["server"] == name and re.fullmatch("[0-9a-f]{64}", pin)
            and data["binary"] == pin, name + " binary")
    require(data["workload"] == WORKLOAD and number(data["retries"], name, integer=True) == 0,
            name + " workload")
    require(1800 <= number(data["duration"], name) < 1805, name + " incomplete or delayed run")
    for field in ("peak_rss_bytes", "pressure_samples", "min_available_mib", "fds"):
        number(data[field], name + " " + field, positive=True, integer=True)
    number(data["peak_sampled_listen_queue"], name + " queue", integer=True)
    number(data["cpu_seconds"], name + " CPU", positive=True)
    cores = data["affinity"]
    require(isinstance(cores, list) and cores and len(cores) == len(set(cores)), name + " CPU set")
    for core in cores:
        number(core, name + " CPU set", integer=True)

    def verify(row, count, label):
        require(number(row["count"], label, integer=True) == count, label + " volume")
        success = number(row["success"], label, integer=True, positive=True)
        require(isinstance(row["errors"], dict), label + " error counts")
        errors = Counter(row["errors"])
        for n in errors.values():
            number(n, label + " errors", integer=True, positive=True)
        require(success + errors.total() == count, label + " lost response")
        p50, p95, p99 = (number(row[k], label, positive=True) for k in ("p50", "p95", "p99"))
        require(p50 <= p95 <= p99, label + " latency order")
        return errors

    total = verify(data["summary"], sum(COUNTS.values()), name)
    require(set(data["routes"]) == set(COUNTS), name + " route mix")
    routes, windows = Counter(), Counter()
    for key, count in COUNTS.items():
        routes.update(verify(data["routes"][key], count, name + " " + key))
    require(isinstance(data["minutes"], list) and len(data["minutes"]) == 30, name + " windows")
    pressure = dict(cpu=0, memory=0, io=0)
    failed = []
    for i, win in enumerate(data["minutes"], 1):
        outcomes = verify(win, 1200, f"{name} minute {i}")
        windows.update(outcomes)
        if outcomes:
            failed.append(i)
        for key in pressure:
            pair = win["pressure_us"][key]
            require(isinstance(pair, list) and len(pair) == 2, name + " " + key)
            for n in pair:
                number(n, name + " " + key, integer=True)
            pressure[key] += pair[0]
    require(routes == total == windows, name + " inconsistent error accounting")
    return dict(binary=pin, duration=data["duration"], peak_rss_bytes=data["peak_rss_bytes"],
                peak_sampled_listen_queue=data["peak_sampled_listen_queue"],
                pressure_samples=data["pressure_samples"], some_stall_us=pressure,
                failed_minutes=failed, errors=total.total(), p99_ms=data["summary"]["p99"])


def compare(base, dev, baseline_sha, candidate_sha):
    result = dict(baseline=validate(base, "baseline", baseline_sha),
                  dev=validate(dev, "dev", candidate_sha),
                  workload=WORKLOAD, retries=0, routes={}, blocks=[])
    a, b = base["affinity"], dev["affinity"]
    require(len(a) == len(b) and set(a).isdisjoint(b), "Overlapping or unequal CPU sets")
    for key, count in {"all": sum(COUNTS.values()), **COUNTS}.items():
        rows = [r["summary"] if key == "all" else r["routes"][key] for r in (base, dev)]
        old, new = (Decimal(str(row["p95"])) for row in rows)
        result["routes"][key] = dict(count=count, baseline_ms=rows[0]["p95"], dev_ms=rows[1]["p95"],
                                     change_percent=float((new-old) * 100 / old))
        # Decide before rounding. A quicker successful subset cannot offset failed reads.
        if new * 10 > old * 11:
            result["blocks"].append(key + " p95")
        for arm, row in zip(("baseline", "dev"), rows):
            if row["errors"]:
                result["blocks"].append(arm + " " + key + " errors")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("baseline", type=Path)
    parser.add_argument("candidate", type=Path)
    parser.add_argument("--baseline-sha", required=True)
    parser.add_argument("--candidate-sha", required=True)
    args = parser.parse_args()
    try:
        blobs = [p.read_bytes() for p in (args.baseline, args.candidate)]
        result = compare(*(decode(blob) for blob in blobs), args.baseline_sha, args.candidate_sha)
        for key, blob in zip(("baseline", "dev"), blobs):
            result[key]["report_sha256"] = hashlib.sha256(blob).hexdigest()
        print(json.dumps(result, indent=2, allow_nan=False))
        return 1 if result["blocks"] else 0
    except (OSError, KeyError, TypeError, ValueError, OverflowError) as error:
        print(f"Read comparison refused. {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
