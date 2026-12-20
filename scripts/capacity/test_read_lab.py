"""Offline regression checks for the public archive. Nothing starts the API."""
import hashlib
import importlib.util
import json
from pathlib import Path
import unittest
from xml.etree import ElementTree

spec = importlib.util.spec_from_file_location("read_report", Path(__file__).with_name("read_report.py"))
report = importlib.util.module_from_spec(spec)
spec.loader.exec_module(report)
SOURCE = (report.ARCHIVE / "observations.json").read_bytes()


class ReadEvidence(unittest.TestCase):
    def setUp(self):
        self.data = json.loads(SOURCE)
        self.run = self.data["cycles"][0]
        self.windows = self.run["windows"]

    def test_published_sample(self):
        report.validate(self.data)
        self.assertEqual(hashlib.sha256(SOURCE).hexdigest(),
                         "9bf7acccb5189a839541eb9518cd16cf9a86f7d8b8a85aa9a103f5bbd2a764eb")
        self.assertEqual(self.data["profile"], "sustained")
        self.assertEqual(self.data["control_pairs"], 788000)
        self.assertEqual([x["http"]["count"] for x in self.data["cycles"]], [720000, 4000, 4000])
        self.assertEqual(sum(w["rss_samples"] for w in self.windows), 3487)
        self.assertEqual(sum(w["body_bytes"] for w in self.windows), 21157499510)
        peak = max(self.windows, key=lambda w: w["http"]["p95"])
        self.assertEqual((peak["start_s"], peak["http"]["p95"]), (1080, 66.720))

    def test_chart_contains_every_window_and_followups(self):
        image = report.chart(self.data)
        self.assertEqual(image.encode(), (report.ARCHIVE / "read-lab.svg").read_bytes())
        root = ElementTree.fromstring(image)
        lines = list(root.iter("{http://www.w3.org/2000/svg}polyline"))
        self.assertEqual([len(x.attrib["points"].split()) for x in lines], [60, 60, 60])
        for item in ("Reconnect 1", "Reconnect 2", "181.97 MiB", "23 open file descriptors"):
            self.assertIn(item, image)

    def test_missing_interval_or_duplicated_interval(self):
        self.windows[20] = self.windows[19]
        with self.assertRaises(ValueError):
            report.validate(self.data)
        self.windows.pop()
        with self.assertRaises(ValueError):
            report.validate(self.data)

    def test_rejects_bad_observations(self):
        for name, value in [("median_mib", float("nan")), ("rss_samples", 2),
                            ("median_mib", 1e9), ("body_bytes", False), ("body_bytes", -1)]:
            data = json.loads(SOURCE)
            data["cycles"][0]["windows"][2][name] = value
            with self.subTest(field=name), self.assertRaises(ValueError):
                report.validate(data)

    def test_no_arbitrary_metadata(self):
        self.windows[4]["unexpected"] = "excluded"
        with self.assertRaises(ValueError):
            report.chart(self.data)

    def test_rejects_missing_control_or_drain(self):
        self.data["control_pairs"] -= 1
        with self.assertRaises(ValueError):
            report.validate(self.data)
        self.data["control_pairs"] += 1
        self.data["cycles"][1]["idle_fds"] = 5000
        with self.assertRaises(ValueError):
            report.validate(self.data)

    def test_inconsistent_http_counts(self):
        self.run["routes"]["indexed"]["count"] += 1
        with self.assertRaises(ValueError):
            report.validate(self.data)
        self.run["routes"]["indexed"]["count"] -= 1
        self.windows[-1]["http"]["count"] -= 1
        with self.assertRaises(ValueError):
            report.validate(self.data)

    def test_invalid_percentile_order(self):
        self.data["cycles"][2]["http"]["p50"] = 900
        with self.assertRaises(ValueError):
            report.chart(self.data)


if __name__ == "__main__":
    unittest.main()
