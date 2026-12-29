"""Rehearse release read checks on invented aggregates. No database or live endpoint."""
import unittest
from .compare_reads import compare, decode

BASE = "1" * 64
NEW = "2" * 64


def stats(n):
    return dict(count=n, success=n, errors={}, p50=10, p95=20, p99=80)


def fixture(name, binary, core):
    return dict(server=name, binary=binary, duration=1800.02, affinity=[core, core+1],
                workload="20 reads/s in bursts of 20, fresh HTTP connections", retries=0,
                peak_rss_bytes=20_000_000, peak_sampled_listen_queue=0, pressure_samples=2600,
                min_available_mib=4200, cpu_seconds=17, fds=33, summary=stats(36000),
                minutes=[dict(stats(1200), pressure_us=dict(cpu=[3, 0], io=[1, 0], memory=[0, 0]))
                         for _ in range(30)],
                routes=dict(list=stats(720), feed=stats(720), actions=stats(17280), detail=stats(17280)))


class ReadComparison(unittest.TestCase):
    def setUp(self):
        self.base = fixture("baseline", BASE, 0)
        self.new = fixture("dev", NEW, 2)

    def check(self):
        return compare(self.base, self.new, BASE, NEW)

    def test_exact_limit_and_slow_route_hidden_by_total(self):
        row = self.new["routes"]["detail"]
        row["p95"] = 22
        self.assertEqual(self.check()["blocks"], [])
        row["p95"] = 22.0001
        self.assertEqual(self.check()["blocks"], ["detail p95"])
        self.assertEqual(self.check()["routes"]["all"]["change_percent"], 0)

    def test_global_regression(self):
        self.new["summary"]["p95"] = 23
        self.assertEqual(self.check()["blocks"], ["all p95"])

    def test_account_for_every_timeout_even_when_percentiles_improve(self):
        for row in (self.new["summary"], self.new["routes"]["actions"], self.new["minutes"][3]):
            row["success"] -= 1
            row["errors"] = {"TimeoutError": 1}
        self.new["summary"]["p95"] = 12
        self.assertIn("dev actions errors", self.check()["blocks"])
        self.assertEqual(self.check()["dev"]["failed_minutes"], [4])
        self.new["minutes"][3]["errors"] = {"Other": 1}
        with self.assertRaises(ValueError):
            self.check()

    def test_incomplete_measurement_cannot_clear_a_release(self):
        for field, value in [("binary", BASE), ("server", "baseline"), ("retries", 1),
                             ("workload", "cached"), ("affinity", [1, 5]), ("duration", 1799.99),
                             ("pressure_samples", False), ("peak_rss_bytes", 0), ("minutes", []),
                             ("peak_sampled_listen_queue", -1), ("min_available_mib", float("nan"))]:
            with self.subTest(field=field), self.assertRaises(ValueError):
                self.new = fixture("dev", NEW, 2)
                self.new[field] = value
                self.check()

    def test_bad_latency_or_route_count(self):
        for field, value in [("p50", 30), ("p95", True), ("p95", -1), ("p99", float("inf")),
                             ("count", 721), ("success", 719)]:
            with self.subTest(field=field), self.assertRaises(ValueError):
                self.new = fixture("dev", NEW, 2)
                self.new["routes"]["list"][field] = value
                self.check()

    def test_wrong_pressure_or_missing_route(self):
        self.base["minutes"][0]["pressure_us"]["memory"] = []
        with self.assertRaises(ValueError):
            self.check()
        self.base = fixture("baseline", BASE, 0)
        del self.new["routes"]["feed"]
        with self.assertRaises(ValueError):
            self.check()

    def test_duplicate_or_nonfinite_input(self):
        for raw in (b'{"p95":10,"p95":9}', b'{"a":{"x":1,"x":2}}', b'{"x":NaN}'):
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                decode(raw)
