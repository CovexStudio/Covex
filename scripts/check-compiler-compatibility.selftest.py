"""Standard-library tests. No compiler, external services or private files required."""
import json
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import patch

gate = runpy.run_path(str(Path(__file__).with_name("check-compiler-compatibility.py")))
summarize = gate["summarize"]
compare = gate["compare"]
fixture = gate["fixture"]


class Compatibility(unittest.TestCase):
    def setUp(self):
        self.body = {
            "source_path": "private.sil",
            "runtime_state": {"fields": []},
            "entries": {"check": {"dispatch_tag": "00000001", "params": []}},
            "compiled": {"bytecode": [81], "template_hash": [4] * 32,
                         "state_span": {"offset": 0, "len": 0}},
        }
        self.artifact = {"schema_version": 1, "compiler_version": "0.1.0",
                         "structs": {}, "contracts": {"Private": self.body}}
        self.old = summarize(self.artifact)

    def test_exact_input_and_constructor_bytes(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            source = b"contract Example() { }  \r\n"
            ctor = b"[ 1, 0 ]\n"
            (directory / "source.sil").write_bytes(source)
            (directory / "ctor.json").write_bytes(ctor)
            self.assertEqual(fixture(directory), (source, ".sil", ctor, None))
            (directory / "source.ag").write_bytes(source)
            with self.assertRaises(ValueError):
                fixture(directory)

    def test_reject_file_import_and_duplicate_fields(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "probe.ag"
            source.write_bytes(b'import "../other.ag";')
            with self.assertRaises(ValueError):
                fixture(source)
        with self.assertRaises(ValueError):
            gate["parse"](b'{"bytecode":[0], "bytecode":[1]}')

    def test_ambiguous_contract_is_not_selected(self):
        self.artifact["contracts"]["Other"] = self.body
        with self.assertRaises(ValueError):
            summarize(self.artifact)

    def test_invalid_byte_or_span(self):
        for bad in ([True], [-1], [1.0], [256], [], "51"):
            self.body["compiled"]["bytecode"] = bad
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                summarize(self.artifact)
        self.body["compiled"].update(bytecode=[81], state_span={"offset": 1, "len": 1})
        with self.assertRaises(ValueError):
            summarize(self.artifact)

    def test_version_is_evidence_not_identity(self):
        self.artifact["compiler_version"] = "0.1.3"
        self.assertEqual(compare(self.old, summarize(self.artifact), b"Q"), ("match", []))
        self.assertEqual(compare(self.old, self.old, b"R"), ("mismatch", ["historical_redeem_mismatch"]))
        self.assertNotIn("Private", json.dumps(self.old))

    def test_different_redeem_changes_commitment(self):
        self.body["compiled"]["bytecode"] = [82]
        self.assertEqual(compare(self.old, summarize(self.artifact)),
                         ("mismatch", ["p2sh_script_sha256", "redeem_sha256"]))

    def test_abi_change_with_unchanged_bytes(self):
        self.body["entries"]["check"]["dispatch_tag"] = "00000002"
        self.assertEqual(compare(self.old, summarize(self.artifact)), ("mismatch", ["entries_sha256"]))

    def test_only_lowering_requires_review_even_if_compiled_lock_matches(self):
        a = dict(self.old, lowering_sha256="one", manifest_sha256="same")
        b = dict(self.old, lowering_sha256="two", manifest_sha256="same")
        self.assertEqual(compare(a, b), ("review_lowering", ["lowering_sha256"]))
        b["manifest_sha256"] = "new"
        self.assertEqual(compare(a, b)[0], "mismatch")

    def test_first_difference_discloses_only_an_offset(self):
        diff = gate["first_difference"]
        self.assertIsNone(diff(b"ABC", b"ABC"))
        self.assertEqual(diff(b"ABC", b"ADC"), 1)
        self.assertEqual(diff(b"AB", b"ABC"), 2)
        self.assertEqual(diff(b"ABC", b""), 0)

    def test_mutation_reports_a_location_without_disclosing_script_bytes(self):
        locations = gate["difference_offsets"](b"prefix A", b"prefix Z", b"Prefix A")
        self.assertEqual(locations, {"historical_redeem_mismatch": 0, "redeem_sha256": 7})
        self.assertNotIn("prefix", json.dumps(locations))
        self.assertEqual(gate["difference_offsets"](b"a", b"a", None), {})

    def test_wrong_executable_never_runs_or_leaks_path(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "REDACTION_SENTINEL"
            path.write_bytes(b"not a compiler")
            path.chmod(0o500)
            with patch.dict("os.environ", {"SILVERC_PATH": str(path)}), patch("subprocess.run") as run:
                result = gate["check"]([])
                run.assert_not_called()
            self.assertEqual(result["counts"]["error"], 1)
            self.assertEqual(result["cases"][0]["stage"], "pin:SILVERC_PATH")
            self.assertNotIn("REDACTION_SENTINEL", json.dumps(result))


if __name__ == "__main__":
    unittest.main()
