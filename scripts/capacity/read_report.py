"""Validate the read-lab evidence and reproduce the self-contained chart. Standard library only."""
import argparse
import json
import math
from pathlib import Path
from statistics import median

ARCHIVE = Path(__file__).resolve().parents[2] / "docs" / "capacity-read-lab"
# Each active client performs one read and one numbered ping every five seconds.
# Both profiles cover all six routes in complete blocks of eight.
PROFILES = {
    "sustained": dict(sockets=10_000, active=2_000, durations=[1800, 10, 10],
                      contracts=100_000, idle=5, final_idle=30),
    "smoke": dict(sockets=64, active=40, durations=[5, 5, 5],
                  contracts=2048, idle=1, final_idle=3),
}
ROUTES = {"detail": 4, "actions": 4, "interactive": 8, "indexed": 8, "list": 8, "feed": 8}


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def number(value):
    require(type(value) in (float, int) and math.isfinite(value) and value >= 0, "Invalid metric")
    return value


def count(value):
    require(type(value) is int and value >= 0, "Invalid count")
    return value


def http(stats):
    require(not stats["errors"] and stats["count"] == stats["success"], "HTTP failure")
    return {key: number(stats[key]) for key in ("count", "p50", "p95", "p99")}


def summarize(raw, profile):
    """Project onto a fixed allowlist. No paths, timestamps, IDs, queries or environment fields."""
    p = PROFILES[profile]
    tables = f"{p['contracts'] * 10}|{p['contracts']}"
    require(raw["complete"] is True and raw["tables_before"] == raw["tables_after"] == tables,
            "Incomplete lab or changed fixture counts")
    require(not any(raw["extra_frames"].values()), "Unexpected WebSocket traffic")
    require(len(raw["cycles"]) == 3, "Missing recovery cycle")
    data = dict(format=1, profile=profile, start_mib=number(raw["start"]["api_rss"]),
                control_pairs=count(raw["pings_sent"]), cycles=[])
    for cycle, seconds in zip(raw["cycles"], p["durations"]):
        load = cycle["load"]
        rate = p["active"] // 5
        require(load["seconds"] == seconds and load["active"] == p["active"]
                and load["ws"] == p["sockets"] and load["request_rate"] == load["ping_rate"] == rate,
                "Unexpected workload")
        require(cycle["opening"]["hello"]["samples"] == cycle["first_sweep"]["samples"]
                == cycle["last_sweep"]["samples"] == p["sockets"], "Incomplete WebSocket sweep")
        require(load["dropped"] == 0 and load["pings"]["samples"] == load["dispatch"]["samples"]
                == rate * seconds, "Missing active sessions or timings")
        require(cycle["drain_5s"]["client_fds"] <= 32, "Client descriptors retained")
        page_stats = load["db"].get("contract_page", {})
        result = dict(elapsed_s=number(load["elapsed"]), http=http(load["success"]),
                      routes={key: http(load["by_route"][key]) for key in ROUTES},
                      ping_p95_ms=number(load["pings"]["p95_ms"]),
                      dispatch_p95_ms=number(load["dispatch"]["p95_ms"]),
                      hello_p95_ms=number(cycle["opening"]["hello"]["p95_ms"]),
                      connected_mib=number(cycle["connected"]["api_rss"]),
                      peak_mib=number(load["api_rss_peak"]), peak_fds=count(load["api_fds_peak"]),
                      api_cpu_s=number(load["api_cpu_seconds"]),
                      idle_mib=number(cycle["drain_5s"]["api_rss"]),
                      idle_fds=count(cycle["drain_5s"]["api_fds"]),
                      page_statements=count(page_stats["calls"]) if page_stats else None,
                      page_block_reads=count(page_stats["reads"]) if page_stats else None, windows=[])
        # Use the scheduled issue window for HTTP and the half-open elapsed
        # window for RSS. Exclude the initial and final monitor fringe.
        for n, window in enumerate(load["windows"]):
            start = n * 30
            end = min(start + 30, seconds)
            samples = [number(r["api_rss"]) for r in load["samples"] if start <= r.get("t", -1) < end]
            require(samples and window["dispatch"]["samples"] == window["count"], "Sparse interval")
            result["windows"].append(dict(start_s=start, end_s=end, http=http(window),
                                          dispatch_p95_ms=number(window["dispatch"]["p95_ms"]),
                                          body_bytes=count(window["body_bytes"]),
                                          rss_samples=len(samples), median_mib=round(median(samples), 3)))
        data["cycles"].append(result)
    data.update(final_mib=number(raw["drained_30s"]["api_rss"]),
                final_fds=count(raw["drained_30s"]["api_fds"]))
    validate(data)
    return data


def keys(obj, fields):
    require(isinstance(obj, dict) and set(obj) == set(fields.split()), "Missing or unexpected fields")


def timings(stats, expected):
    keys(stats, "count p50 p95 p99")
    require(count(stats["count"]) == expected and
            number(stats["p50"]) <= number(stats["p95"]) <= number(stats["p99"]), "Invalid HTTP distribution")


def validate(data):
    keys(data, "format profile start_mib control_pairs cycles final_mib final_fds")
    require(data["format"] == 1 and data["profile"] in PROFILES, "Unknown profile")
    p = PROFILES[data["profile"]]
    require(len(data["cycles"]) == 3 and number(data["start_mib"]) > 0, "Missing initial sample or cycle")
    expected = 0
    for row, seconds in zip(data["cycles"], p["durations"]):
        keys(row, "elapsed_s http routes ping_p95_ms dispatch_p95_ms hello_p95_ms connected_mib "
                  "peak_mib peak_fds api_cpu_s idle_mib idle_fds page_statements page_block_reads windows")
        total = seconds * (p["active"] // 5)
        expected += 2 * p["sockets"] + total
        timings(row["http"], total)
        require(set(row["routes"]) == set(ROUTES), "Unexpected route")
        for key, fraction in ROUTES.items():
            timings(row["routes"][key], total // fraction)
        for key in ("ping_p95_ms", "dispatch_p95_ms", "hello_p95_ms", "api_cpu_s"):
            number(row[key])
        for key in ("connected_mib", "peak_mib", "idle_mib"):
            require(number(row[key]) > 0, "Missing API memory")
        for key in ("page_statements", "page_block_reads"):
            if row[key] is not None:
                count(row[key])
        require(seconds - 1 <= number(row["elapsed_s"]) <= seconds + 9, "Invalid runtime")
        require(count(row["idle_fds"]) <= 64 and count(row["peak_fds"]) >= p["sockets"], "Descriptor mismatch")
        windows = row["windows"]
        require(len(windows) == math.ceil(seconds / 30), "Wrong window count")
        for i, win in enumerate(windows):
            keys(win, "start_s end_s http dispatch_p95_ms body_bytes rss_samples median_mib")
            end = min(30 * (i + 1), seconds)
            require(count(win["start_s"]) == 30*i and count(win["end_s"]) == end, "Window gap or overlap")
            timings(win["http"], (end - 30*i) * (p["active"] // 5))
            require(count(win["rss_samples"]) >= (35 if seconds == 1800 else end - 30*i)
                    and 0 < number(win["median_mib"]) <= row["peak_mib"], "Bad memory sample")
            number(win["dispatch_p95_ms"])
            require(count(win["body_bytes"]) > 0, "No response payloads")
    require(count(data["control_pairs"]) == expected, "Control pair mismatch")
    require(number(data["final_mib"]) > 0 and count(data["final_fds"]) < 40, "Invalid final drain")


def chart(data):
    validate(data)
    p = PROFILES[data["profile"]]
    first = data["cycles"][0]
    windows = first["windows"]
    window_word = "window" if len(windows) == 1 else "windows"
    seconds = p["durations"][0]
    unit = "min" if seconds >= 60 else "s"
    duration = seconds // 60 if seconds >= 60 else seconds
    worst = max(windows, key=lambda w: w["http"]["p95"])
    color, dim, green, blue, amber = "#f4f7f9", "#b9c9d6", "#51e4c6", "#8fb9ff", "#ffcb81"
    svg = [
        '<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="862" viewBox="0 0 1080 862" '
        'role="img" aria-labelledby="title desc">',
        f'<title id="title">Covex isolated read lab · {duration} {unit}</title>',
        f'<desc id="desc">HTTP request latency and median API resident memory in {len(windows)} {window_word}. '
        f'Highest window p95 {worst["http"]["p95"]:.3f} milliseconds. '
        f'Two reconnects were followed by a {p["final_idle"]} second drain to {data["final_mib"]:.2f} '
        f'MiB and {data["final_fds"]} open descriptors.</desc>',
        '<rect width="1080" height="862" fill="#0c1218"/>',
        '<g font-family="DejaVu Sans, sans-serif">',
    ]

    def text(x, y, label, size=17, fill=dim, anchor="start", weight=400):
        svg.append(f'<text x="{x}" y="{y}" text-anchor="{anchor}" font-weight="{weight}" '
                   f'font-size="{size}" fill="{fill}">{label}</text>')

    def line(x1, y1, x2, y2, stroke="#293542"):
        svg.append(f'<path d="M{x1} {y1}L{x2} {y2}" stroke="{stroke}"/>')

    text(42, 44, "Covex   /   Isolated API reads", 28, color, weight=600)
    text(1038, 44, f'{duration} {unit}   +   2 reconnects', 19, green, "end")
    text(42, 79, f'{p["sockets"]:,} WebSockets    ·    {p["active"]:,} active clients    ·    '
                 f'{first["http"]["count"]:,} reads in the first run    ·    {len(windows)} {window_word}')
    left, width, height = 100, 918, 172
    text(42, 124, "HTTP latency · ms", 20, color, weight=600)
    text(1030, 124, f'Highest p95   {worst["http"]["p95"]:.3f} ms    /    '
                     f'{worst["start_s"]}–{worst["end_s"]} s', 16, dim, "end")
    text(492, 124, "● p95", 18, green)
    text(575, 124, "◆ p99", 18, blue)
    text(42, 398, "API resident memory · MiB", 20, color, weight=600)
    annotation = (f'Window medians    /    {windows[0]["median_mib"]:.2f} → '
                  f'{windows[-1]["median_mib"]:.2f} MiB') if len(windows) > 1 else (
                  f'Median    /    {windows[0]["median_mib"]:.2f} MiB')
    text(1030, 398, annotation, 17, amber, "end")

    def plot(top, low, step, series):
        for j in range(5):
            y = top + height - j * height / 4
            line(left, y, left + width, y)
            text(left - 15, y + 6, f"{low + j * step:g}", 16, dim, "end")
        for j in range(0, duration+1, 5 if unit == "min" else 1):
            x = left + width * j / duration
            line(x, top, x, top + height)
            text(x, top + height + 27, f"{j} {unit}", 16, dim, "middle")
        for label, stroke, get in series:
            points = []
            marks = []
            for win in windows:
                x = left + width * ((win["start_s"] + win["end_s"]) / 2) / seconds
                y = top + height - height * (get(win) - low) / (4 * step)
                points.append(f"{x:.2f},{y:.2f}")
                mark = (f'path d="M{x:.2f} {y-4:.2f}l4 4-4 4-4-4z"' if label == "p99" else
                        f'circle cx="{x:.2f}" cy="{y:.2f}" r="3.3"')
                tag = mark.split()[0]
                marks.append(f'<{mark} fill="{stroke}"><title>{win["start_s"]}–{win["end_s"]} s · '
                             f'{label} {get(win):.3f}</title></{tag}>')
            svg.append(f'<polyline points="{" ".join(points)}" fill="none" stroke="{stroke}" '
                       'stroke-width="2.1" stroke-linejoin="round"/>')
            svg.extend(marks)

    peak = max(w["http"]["p99"] for w in windows)
    plot(148, 0, max(1, math.ceil(peak / 40) * 10),
         [("p99", blue, lambda w: w["http"]["p99"]), ("p95", green, lambda w: w["http"]["p95"])])
    values = [w["median_mib"] for w in windows]
    floor = max(0, math.floor((min(values)-1)/5)*5)
    plot(424, floor, max(1, math.ceil((max(values)+1-floor)/4)),
         [("Median MiB", amber, lambda w: w["median_mib"])])
    labels = [(42, "Run"), (368, "Reads"), (552, "p95 ms"), (720, "Peak MiB"),
              (897, f'+{p["idle"]} s MiB'), (1030, f'+{p["idle"]} s FDs')]
    for x, label in labels:
        text(x, 671, label, 17, dim, "start" if x == 42 else "end")
    for n, row in enumerate(data["cycles"]):
        y = 709 + 35*n
        line(42, y-24, 1030, y-24)
        name = "First run" if not n else f"Reconnect {n}"
        vals = [f'{name} · {p["durations"][n]} s', f'{row["http"]["count"]:,}', f'{row["http"]["p95"]:.3f}',
                f'{row["peak_mib"]:.2f}', f'{row["idle_mib"]:.2f}', str(row["idle_fds"])]
        for (x, _), v in zip(labels, vals):
            text(x, y, v, 17, color, "start" if x == 42 else "end")
    text(42, 830, f'{p["final_idle"]} s after the last disconnect    ·    {data["final_mib"]:.2f} MiB resident    ·    '
                  f'{data["final_fds"]} open file descriptors', 18, green)
    return "\n".join(svg + ["</g>", "</svg>", ""])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("directory", nargs="?", type=Path, default=ARCHIVE)
    parser.add_argument("--render", type=Path, help="Write to a new SVG instead of comparing the saved graph")
    args = parser.parse_args()
    evidence = json.loads((args.directory / "observations.json").read_text())
    svg = chart(evidence)
    if args.render:
        with args.render.open("x", encoding="utf-8") as output:
            output.write(svg)
    else:
        require(svg.encode() == (args.directory / "read-lab.svg").read_bytes(), "Graph differs from data")
    print(f'{evidence["profile"]}: {sum(r["http"]["count"] for r in evidence["cycles"]):,} HTTP reads, '
          f'{evidence["control_pairs"]:,} ping pairs, {len(evidence["cycles"])} runs.')
