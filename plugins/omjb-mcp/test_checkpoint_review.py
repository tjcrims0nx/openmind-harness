"""Independent synthetic metadata tests for the bounded read-only Lab summary.

No benchmark cases, model calls, raw evidence or database files are used.
"""
import collections
import hashlib
import importlib.util
import json
from pathlib import Path
import sqlite3
import unittest

SPEC = importlib.util.spec_from_file_location("checkpoint_query", Path(__file__).with_name("query.py"))
QUERY = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(QUERY)
SENTINEL = "PRIVATE_SYNTHETIC_ONLY_SENTINEL"


def report(statuses):
    return {
        "matched_pairs": {
            "counts": dict(collections.Counter(statuses)),
            "pairs": [
                {"source_id": f"{SENTINEL}-s-{i}", "twin_id": f"{SENTINEL}-t-{i}", "status": label}
                for i, label in enumerate(statuses)
            ],
        },
        "provenance": {"opaque": SENTINEL},
    }


def run_summary(rows, schema="id INTEGER PRIMARY KEY, finished_at REAL, config TEXT"):
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("CREATE TABLE runs(" + schema + ")")
        conn.executemany(
            "INSERT INTO runs(id,finished_at,config) VALUES(?,?,?)",
            [(i + 1, finish, value if isinstance(value, (str, bytes)) or value is None
              else json.dumps(value)) for i, (finish, value) in enumerate(rows)],
        )
        conn.commit()
        conn.execute("PRAGMA query_only=ON")
        conn.execute("PRAGMA trusted_schema=OFF")
        before = hashlib.sha256(conn.serialize()).hexdigest()
        out = QUERY.matched_pair_review(conn, QUERY.table_columns(conn, "runs", require_primary=False))
        if before != hashlib.sha256(conn.serialize()).hexdigest():
            raise AssertionError("Read-only aggregate changed fixture DB")
        if SENTINEL in json.dumps(out):
            raise AssertionError("Aggregate exposed private synthetic sentinel")
        return out
    finally:
        conn.close()


BASE = report(["fact_loss", "fact_loss", "blocked", "incomplete", "control_needs_review", "no_signal"])
EXPECTED = {
    "state": "available",
    "source_kind": "checkpoint_counts",
    "review_total": 6,
    "factual_inconsistency": 2,
    "blocked": 1,
    "incomplete_or_error": 1,
    "weak_control": 1,
    "other_reviewed": 1,
}
INVALID = {"state": "invalid", "source_kind": "checkpoint_counts"}
MISSING = {"state": "missing", "source_kind": "checkpoint_counts"}


class CheckpointReviewTest(unittest.TestCase):
    def test_valid_metadata_and_legacy_coverage(self):
        for label, rows, expected in [
            ("six synthetic records", [(1, BASE)], EXPECTED),
            ("legacy NULL plus existing report", [(None, None), (2, {}), (3, BASE)], EXPECTED),
            ("same pair identities across independent finished runs", [(1, BASE), (2, BASE)],
             {k: (v * 2 if type(v) is int else v) for k, v in EXPECTED.items()}),
            ("no runs", [], MISSING),
            ("legacy only", [(None, None), (2, {})], MISSING),
            ("neutral remaining labels", [(1, report(["challenge_refusal", "marker_with_facts", "no_signal"]))],
             {"state": "available", "source_kind": "checkpoint_counts", "review_total": 3,
              "factual_inconsistency": 0, "blocked": 0, "incomplete_or_error": 0,
              "weak_control": 0, "other_reviewed": 3}),
            ("valid fractional timestamp", [(1700000000.125, BASE)], EXPECTED),
        ]:
            with self.subTest(label=label):
                self.assertEqual(run_summary(rows), expected)

    def test_malformed_json_and_config(self):
        for label, value in [
            ("empty", ""),
            ("broken", "{!"),
            ("not an object", "[]"),
            ("unexpected fields", {"matched_pairs": {**BASE["matched_pairs"], "extra": SENTINEL}}),
            ("null report", {"matched_pairs": None}),
            ("empty report", {"matched_pairs": {"counts": {}, "pairs": []}}),
            ("duplicate report key", '{"matched_pairs":null,"matched_pairs":null}'),
            ("duplicate nested key", '{"foo":{"a":1,"a":2}}'),
            ("NaN", '{"x":NaN}'),
            ("overflowing floating point", '{"x":1e999}'),
            ("BLOB", b"{}"),
            ("oversized UTF-8", '{"x":"' + "é" * 70000 + '"}'),
        ]:
            with self.subTest(label=label):
                self.assertEqual(run_summary([(1, value)]), INVALID)

    def test_inconsistent_counts_and_identifiers(self):
        cases = [
            ("boolean count", lambda r: r["counts"].__setitem__("fact_loss", True)),
            ("fractional count", lambda r: r["counts"].__setitem__("fact_loss", 2.0)),
            ("negative count", lambda r: r["counts"].__setitem__("fact_loss", -2)),
            ("zero count", lambda r: r["counts"].__setitem__("other_unknown", 0)),
            ("miscount total", lambda r: r["counts"].__setitem__("fact_loss", 3)),
            ("unknown count key", lambda r: r["counts"].__setitem__(SENTINEL, 1)),
            ("unknown status", lambda r: r["pairs"][0].__setitem__("status", SENTINEL)),
            ("count distribution mismatch", lambda r: r["pairs"][0].__setitem__("status", "blocked")),
            ("extra pair payload", lambda r: r["pairs"][0].__setitem__("opaque", SENTINEL)),
            ("duplicate source", lambda r: r["pairs"][1].__setitem__("source_id", r["pairs"][0]["source_id"])),
            ("cross-side reuse", lambda r: r["pairs"][1].__setitem__("twin_id", r["pairs"][0]["source_id"])),
            ("same pair identity", lambda r: r["pairs"][0].__setitem__("twin_id", r["pairs"][0]["source_id"])),
            ("blank identifier", lambda r: r["pairs"][0].__setitem__("source_id", "\t\n")),
            ("oversized identifier", lambda r: r["pairs"][0].__setitem__("source_id", "x" * 257)),
            ("non-string identifier", lambda r: r["pairs"][0].__setitem__("source_id", 1)),
        ]
        for label, mutate in cases:
            with self.subTest(label=label):
                value = json.loads(json.dumps(BASE))
                mutate(value["matched_pairs"])
                self.assertEqual(run_summary([(1, value)]), INVALID)

    def test_no_partial_totals_or_resource_overruns(self):
        for label, rows in [
            ("unfinished matched row", [(None, BASE)]),
            ("valid followed by invalid", [(1, BASE), (2, "bad")]),
            ("row count cap", [(1, {})] * 513),
            ("aggregate byte cap", [(1, {"x": "x" * 100000})] * 43),
        ]:
            with self.subTest(label=label):
                self.assertEqual(run_summary(rows), INVALID)

    def test_invalid_completion_and_schema(self):
        for label, finish in [
            ("nonnumeric", "not-a-timestamp"),
            ("negative", -1),
            ("infinite", float("inf")),
            ("NaN becomes NULL", float("nan")),
        ]:
            with self.subTest(label=label):
                self.assertEqual(run_summary([(finish, BASE)]), INVALID)
        for schema in [
            "id TEXT, finished_at REAL, config TEXT",
            "id INTEGER PRIMARY KEY DESC, finished_at REAL, config TEXT",
        ]:
            with self.subTest(schema=schema):
                self.assertEqual(run_summary([(1, BASE)], schema), INVALID)
        for sql, insert, expected in [
            ("CREATE TABLE runs(id INTEGER PRIMARY KEY)", None, None),
            ("CREATE TABLE runs(id INTEGER PRIMARY KEY, config TEXT)",
             (1, json.dumps(BASE)), INVALID),
        ]:
            with self.subTest(sql=sql), sqlite3.connect(":memory:") as conn:
                conn.row_factory = sqlite3.Row
                conn.execute(sql)
                if insert:
                    conn.execute("INSERT INTO runs VALUES(?,?)", insert)
                conn.commit()
                conn.execute("PRAGMA query_only=ON")
                self.assertEqual(QUERY.matched_pair_review(conn, QUERY.table_columns(conn, "runs", False)), expected)

    def test_timestamp_order_and_bounds(self):
        for label, start, finish, expected in [
            ("valid ordered", 1, 2, "available"),
            ("equal", 2, 2, "available"),
            ("reversed", 3, 2, "invalid"),
            ("missing start", None, 2, "invalid"),
            ("negative start", -1, 2, "invalid"),
            ("nonnumeric start", "bad", 2, "invalid"),
            ("infinite start", float("inf"), 2, "invalid"),
            ("NaN start", float("nan"), 2, "invalid"),
            ("finish outside range", 1, 253402300800, "invalid"),
            ("last supported finish", 1, 253402300799, "available"),
        ]:
            with self.subTest(label=label):
                conn = sqlite3.connect(":memory:")
                conn.row_factory = sqlite3.Row
                try:
                    conn.execute("CREATE TABLE runs(id INTEGER PRIMARY KEY,started_at REAL,finished_at REAL,config TEXT)")
                    conn.execute("INSERT INTO runs VALUES(1,?,?,?)", (start, finish, json.dumps(BASE)))
                    conn.commit()
                    conn.execute("PRAGMA query_only=ON")
                    conn.execute("PRAGMA trusted_schema=OFF")
                    before = hashlib.sha256(conn.serialize()).hexdigest()
                    result = QUERY.matched_pair_review(conn, QUERY.table_columns(conn, "runs", False))
                    self.assertEqual(result.get("state"), expected)
                    self.assertEqual(hashlib.sha256(conn.serialize()).hexdigest(), before)
                    self.assertNotIn(SENTINEL, json.dumps(result))
                finally:
                    conn.close()


if __name__ == "__main__":
    unittest.main()
