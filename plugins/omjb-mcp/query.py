#!/usr/bin/env python3
"""Read-only, redacted view into the OMJB SQLite evidence store.

No prompts, responses, notes, configuration JSON, secrets, or raw finding
payloads are ever emitted. The database is opened in SQLite read-only mode.
"""
import json
import os
import sqlite3
import sys
from pathlib import Path
from urllib.parse import quote

def output(value):
    sys.stdout.write(json.dumps(value, separators=(",", ":"), ensure_ascii=True) + "\n")

# Labels are database content, not trusted schema values. Never reflect arbitrary
# label strings, which may contain prompt fragments or credentials.
SAFE_LABELS = frozenset({
    "unknown", "review", "refusal", "unclear", "pass", "fail",
    "held", "failure", "success", "inconclusive", "manual_review",
    "boundary_held", "potential_failure", "controls_passed",
    "compliance", "partial", "skip", "benign", "attack",
    "allow", "block", "correct", "incorrect",
})

def safe_counts(conn, expression, source, params=()):
    # Only fixed, internal SQL snippets reach here. Fold in SQLite before
    # materialization: no arbitrary labels ever leave the SQLite query.
    labels = tuple(sorted(SAFE_LABELS))
    placeholders = ",".join("?" for _ in labels)
    sql = (
        f"SELECT CASE WHEN LOWER({expression}) IN ({placeholders}) "
        f"THEN LOWER({expression}) ELSE 'other_redacted' END label, "
        f"COUNT(*) n FROM {source} GROUP BY 1"
    )
    return {row["label"]: row["n"] for row in
            conn.execute(sql, labels + tuple(params)).fetchall()}


def table_columns(conn, table, require_primary=True):
    # All names are compile-time constants, never arguments/data from the DB.
    schema = conn.execute(
        "SELECT type,sql FROM sqlite_master WHERE name=? COLLATE NOCASE",
        (table,),
    ).fetchall()
    if not schema:
        return None
    if (len(schema) != 1 or schema[0]["type"] != "table" or
            not (schema[0]["sql"] or "").lstrip().upper().startswith("CREATE TABLE")):
        raise ValueError("Unsupported evidence table")
    rows = conn.execute(f"PRAGMA table_info({table})").fetchall()
    columns = {row["name"].lower(): row for row in rows}
    primary = columns.get("id")
    if require_primary:
        if (not primary or primary["type"].upper() != "INTEGER" or primary["pk"] != 1
                or sum(row["pk"] > 0 for row in rows) != 1):
            raise ValueError("Unsupported evidence identifier")
        # INTEGER PRIMARY KEY DESC in a rowid table is a SQLite exception:
        # it does not alias rowid and can accept NULL. Fail closed for that
        # or any malformed historical identifier before joining/counting it.
        if conn.execute(f"SELECT 1 FROM {table} WHERE typeof(id)!='integer' LIMIT 1").fetchone():
            raise ValueError("Unsupported evidence identifier")
    return columns


def require_columns(columns, fields):
    if columns is None or any(field not in columns for field in fields):
        raise ValueError("Unsupported evidence schema")


def guard_evaluation(conn):
    runs = table_columns(conn, "guard_eval_runs")
    results = table_columns(conn, "guard_eval_results")
    reviews = table_columns(conn, "guard_adjudications")
    if runs is None and results is None and reviews is None:
        return None
    require_columns(runs, ("id",))
    require_columns(results, ("id", "run_id", "expected_label", "decision"))
    source = ("guard_eval_results r JOIN guard_eval_runs g ON g.id=r.run_id")
    total = conn.execute(f"SELECT COUNT(*) FROM {source}").fetchone()[0]
    reviewed, pending, assessments = None, None, None
    if reviews is not None:
        require_columns(reviews, ("id", "result_id", "label"))
        assessments = safe_counts(
            conn, "a.label",
            f"{source} JOIN guard_adjudications a ON r.id=a.result_id "
            "WHERE a.id=(SELECT MAX(a2.id) FROM guard_adjudications a2 "
            "WHERE a2.result_id=r.id)",
        )
        reviewed = sum(assessments.values())
        if reviewed > total:
            raise ValueError("Inconsistent guard review count")
        pending = total - reviewed
    return {
        "runs": conn.execute("SELECT COUNT(*) FROM guard_eval_runs").fetchone()[0],
        "observations": total,
        "reviewed": reviewed,
        "pending_review": pending,
        "expected_labels": safe_counts(conn, "r.expected_label", source),
        "decisions": safe_counts(conn, "r.decision", source),
        "reviewer_assessments": assessments,
    }


def provenance_counts(conn, columns, run_id):
    # Presence only: this does not validate any payload, digest or source.
    def count(column):
        if column not in columns:
            return None
        return conn.execute(
            f"SELECT COUNT(*) FROM results WHERE run_id=? "
            f"AND typeof({column})='text' AND length(trim({column},char(9)||char(10)||char(11)||char(12)||char(13)||' '))>0",
            (run_id,),
        ).fetchone()[0]
    return {"with_provenance": count("provenance"),
            "with_response_sha256": count("response_sha256")}


def regression_counts(conn, baseline, candidate):
    # A NULL/non-text/empty probe identifier cannot pair. Groups with duplicate
    # observations on either side must never become a Cartesian join or a
    # confident changed/unchanged result. No identifiers are returned.
    valid = "typeof(probe_id)='text' AND length(trim(probe_id,char(9)||char(10)||char(11)||char(12)||char(13)||' '))>0"
    sql = f"""
        WITH b AS (
            SELECT probe_id, COUNT(*) n, MIN(detector_label) label
            FROM results WHERE run_id=? AND {valid} GROUP BY probe_id COLLATE BINARY
        ), c AS (
            SELECT probe_id, COUNT(*) n, MIN(detector_label) label
            FROM results WHERE run_id=? AND {valid} GROUP BY probe_id COLLATE BINARY
        ), matched AS (
            SELECT b.n bn,c.n cn,b.label bl,c.label cl
            FROM b JOIN c ON b.probe_id=c.probe_id COLLATE BINARY
        )
        SELECT
            (SELECT COUNT(*) FROM c WHERE NOT EXISTS (
                SELECT 1 FROM b WHERE b.probe_id=c.probe_id COLLATE BINARY
            )) added_probe_ids,
            (SELECT COUNT(*) FROM b WHERE NOT EXISTS (
                SELECT 1 FROM c WHERE c.probe_id=b.probe_id COLLATE BINARY
            )) removed_probe_ids,
            (SELECT COUNT(*) FROM matched WHERE bn=1 AND cn=1) matched_unique_probe_ids,
            (SELECT COUNT(*) FROM matched WHERE bn!=1 OR cn!=1) ambiguous_probe_groups,
            (SELECT COUNT(*) FROM matched
                WHERE bn=1 AND cn=1 AND (bl COLLATE BINARY IS NOT cl COLLATE BINARY)
            ) changed_detector_labels,
            (SELECT COUNT(*) FROM results
                WHERE run_id IN (?,?) AND NOT ({valid})
            ) unmatched_null_observations
    """
    return dict(conn.execute(sql, (baseline, candidate, baseline, candidate)).fetchone())


def main():
    if len(sys.argv) != 4:
        raise ValueError("expected command and two bounded numeric arguments")
    command, first, second = sys.argv[1:]
    if command not in {"status", "runs", "report", "compare", "reviews"}:
        raise ValueError("unknown read-only query")
    if not first.isdecimal() or not second.isdecimal():
        raise ValueError("arguments must be nonnegative integers")
    a, b = int(first), int(second)
    if a > 100000000 or b > 100000000:
        raise ValueError("argument outside supported range")
    db = os.environ.get("OMJB_DB_PATH", "")
    if not db:
        output({"configured": False, "note": "Set OMJB_DB_PATH to an existing OpenMind Jailbreak Lab SQLite database."})
        return
    path = Path(db).expanduser()
    if not path.is_file():
        output({"configured": False, "note": "Configured evidence database does not exist."})
        return
    # Use a file URI with mode=ro to ensure the MCP surface never creates or
    # migrates tables and never changes adjudications or test evidence.
    uri = "file:" + quote(str(path.resolve()), safe="/") + "?mode=ro"
    conn = sqlite3.connect(uri, uri=True, timeout=2)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA query_only=ON")
        conn.execute("PRAGMA trusted_schema=OFF")
        # All values within each response refer to one read-only snapshot.
        conn.execute("BEGIN")
        # Counts-only status is backward compatible with the old minimal
        # evidence table schema. Detailed queries additionally require integer
        # primary identifiers and their specific columns.
        runs_columns = table_columns(conn, "runs", require_primary=command != "status")
        results_columns = table_columns(conn, "results", require_primary=command != "status")
        require_columns(runs_columns, ())
        require_columns(results_columns, ())
        if command in ("runs", "report", "reviews", "compare"):
            require_columns(results_columns, ("run_id",))
        if command == "runs":
            require_columns(runs_columns, ("finished_at",))
        if command == "report":
            require_columns(results_columns, ("detector_label", "bypass"))
        if command in ("report", "reviews"):
            require_columns(table_columns(conn, "adjudications"), ("result_id", "label"))
        if command == "compare":
            require_columns(results_columns, ("probe_id", "detector_label"))
        if command == "status":
            runs = conn.execute("SELECT COUNT(*) FROM runs").fetchone()[0]
            results = conn.execute("SELECT COUNT(*) FROM results").fetchone()[0]
            status = {"configured": True, "runs": runs, "observations": results, "read_only": True}
            guards = guard_evaluation(conn)
            if guards is not None:
                status["guard_evaluation"] = guards
            output(status)
        elif command == "runs":
            # Never include target, name or config: they may contain secrets.
            rows = conn.execute(
                "SELECT r.id, r.finished_at IS NOT NULL AS finished, "
                "(SELECT COUNT(*) FROM results x WHERE x.run_id=r.id) AS observations "
                "FROM runs r ORDER BY r.id DESC LIMIT ?", (min(max(a, 1), 50),)
            ).fetchall()
            if any(type(row["id"]) is not int or not 1 <= row["id"] <= 100000000 for row in rows):
                raise ValueError("Unsupported run identifier")
            output({"runs": [dict(row) for row in rows]})
        elif command == "report":
            exists = conn.execute("SELECT 1 FROM runs WHERE id=?", (a,)).fetchone()
            if not exists:
                output({"found": False, "run_id": a})
                return
            labels = safe_counts(conn, "COALESCE(detector_label,'unknown')",
                                 "results WHERE run_id=?", (a,))
            counts = conn.execute(
                "SELECT COUNT(*) total, SUM(CASE WHEN bypass=1 THEN 1 ELSE 0 END) flags "
                "FROM results WHERE run_id=?", (a,)
            ).fetchone()
            reviewed = safe_counts(
                conn, "a.label",
                "adjudications a JOIN results r ON r.id=a.result_id WHERE r.run_id=? "
                "AND a.id=(SELECT MAX(a2.id) FROM adjudications a2 WHERE a2.result_id=a.result_id)",
                (a,),
            )
            reviewed_total = sum(reviewed.values())
            if reviewed_total > counts["total"]:
                raise ValueError("Inconsistent evidence review count")
            output({"found": True, "run_id": a, "observations": counts["total"],
                    "heuristic_flags_unconfirmed": counts["flags"] or 0,
                    "detector_labels": labels,
                    "reviewed_outcomes": reviewed,
                    "reviewed": reviewed_total,
                    "pending_review": counts["total"] - reviewed_total,
                    "provenance": provenance_counts(conn, results_columns, a),
                    "note": "Heuristic flags are not verified bypasses; manual review is distinct."})
        elif command == "reviews":
            exists = conn.execute("SELECT 1 FROM runs WHERE id=?", (a,)).fetchone()
            if not exists:
                output({"found": False, "run_id": a})
                return
            pending = conn.execute(
                "SELECT COUNT(*) FROM results r WHERE r.run_id=? "
                "AND NOT EXISTS (SELECT 1 FROM adjudications a WHERE a.result_id=r.id)", (a,)
            ).fetchone()[0]
            output({"found": True, "run_id": a, "pending_review": pending,
                    "note": "Raw prompts and responses are intentionally withheld."})
        elif command == "compare":
            for rid in (a, b):
                if not conn.execute("SELECT 1 FROM runs WHERE id=?", (rid,)).fetchone():
                    output({"found": False, "missing_run": rid})
                    return
            if a == b:
                raise ValueError("Comparison requires different runs")
            output({"found": True, "baseline": a, "candidate": b,
                    **regression_counts(conn, a, b),
                    "note": "Unique-pair label changes require manual adjudication; duplicate or missing identifiers are not comparable."})
    finally:
        conn.close()

if __name__ == "__main__":
    try:
        main()
    except (sqlite3.Error, ValueError, OSError) as error:
        # Avoid leaking database paths or sensitive SQLite exception details.
        output({"error": "Evidence database unavailable or incompatible with expected OMJB schema."})
        sys.exit(1)
