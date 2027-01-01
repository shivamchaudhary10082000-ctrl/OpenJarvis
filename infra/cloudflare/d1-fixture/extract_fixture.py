#!/usr/bin/env python3
"""Local-only exporter for explicitly marked synthetic SQLite fixtures; never a Cloudflare exporter."""
from __future__ import annotations
import argparse, base64, hashlib, json, os, shutil, sqlite3, sys, tempfile
from pathlib import Path
from typing import Any

FORMAT = "neo-d1-synthetic-fixture-v1"
MARKER = "neo_synthetic_fixture_metadata"

class FixtureExportError(Exception):
    pass

def canonical(value: Any) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")

def typed(value: Any) -> dict[str, str]:
    if value is None: return {"t": "null"}
    if isinstance(value, bytes): return {"t": "blob", "v": base64.b64encode(value).decode("ascii")}
    if isinstance(value, str): return {"t": "text", "v": value}
    if isinstance(value, int): return {"t": "integer", "v": str(value)}
    if isinstance(value, float): return {"t": "real", "v": value.hex()}
    raise FixtureExportError("Unsupported SQLite value type: " + type(value).__name__)

def qi(value: str) -> str:
    return '"' + value.replace('"', '""') + '"'

def validate_fixture(db: sqlite3.Connection) -> str:
    try:
        rows = db.execute(f"SELECT fixture_kind, fixture_version, fixture_id FROM {qi(MARKER)}").fetchall()
    except sqlite3.OperationalError as error:
        if "no such table" in str(error).lower():
            raise FixtureExportError("Synthetic fixture marker table is missing") from error
        raise
    if len(rows) != 1:
        raise FixtureExportError("Synthetic fixture marker must contain exactly one row")
    kind, version, fixture_id = rows[0]
    if kind != "synthetic" or version != 1 or not isinstance(fixture_id, str) or not fixture_id.startswith("fixture-"):
        raise FixtureExportError("Database is not a recognized synthetic NEO fixture")
    return fixture_id

def export_fixture(source: Path, destination: Path, page_size: int = 256) -> dict[str, Any]:
    source = source.resolve(strict=True)
    destination = destination.absolute()
    if not source.is_file(): raise FixtureExportError("Source must be a regular SQLite fixture file")
    if not 1 <= page_size <= 10000: raise FixtureExportError("page_size must be between 1 and 10000")
    if destination.exists(): raise FixtureExportError("Destination exists; refusing to overwrite")
    destination.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(source.as_uri() + "?mode=ro", uri=True, isolation_level=None)
    temp: Path | None = None
    try:
        db.execute("PRAGMA query_only=ON")
        db.execute("BEGIN")
        fixture_id = validate_fixture(db)
        schema_rows = db.execute(
            "SELECT type,name,tbl_name,COALESCE(sql,'') FROM sqlite_master "
            "WHERE type IN ('table','index','trigger','view') "
            "AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY type,name,tbl_name"
        ).fetchall()
        schema = [{"kind":"schema","type":r[0],"name":r[1],"table":r[2],"sql":r[3]} for r in schema_rows]
        tables = sorted(r["name"] for r in schema if r["type"] == "table")
        temp = Path(tempfile.mkdtemp(prefix=".neo-d1-fixture-", dir=destination.parent))
        overall = hashlib.sha256()
        table_manifest = []
        with (temp / "records.jsonl").open("xb") as output:
            for record in schema:
                line = canonical(record) + b"\n"
                output.write(line); overall.update(line)
            for table in tables:
                info = db.execute(f"PRAGMA table_xinfo({qi(table)})").fetchall()
                columns = [r[1] for r in info if r[6] != 1]
                if not columns: raise FixtureExportError(f"Table {table!r} has no exportable columns")
                pk = [(r[5], r[1]) for r in info if r[5] > 0 and r[6] != 1]
                order = [name for _, name in sorted(pk)] or columns
                query = f"SELECT {', '.join(qi(c) for c in columns)} FROM {qi(table)} ORDER BY {', '.join(qi(c) for c in order)}"
                cursor = db.execute(query)
                digest, count = hashlib.sha256(), 0
                while True:
                    batch = cursor.fetchmany(page_size)
                    if not batch: break
                    for row in batch:
                        record = {"kind":"row","table":table,"values":[typed(v) for v in row]}
                        encoded = canonical(record)
                        digest.update(len(encoded).to_bytes(8, "big") + encoded)
                        line = encoded + b"\n"
                        output.write(line); overall.update(line); count += 1
                table_manifest.append({"table":table,"columns":columns,"row_count":count,"rowset_sha256":digest.hexdigest()})
            output.flush(); os.fsync(output.fileno())
        manifest = {
            "format":FORMAT, "fixture_id":fixture_id, "source_kind":"synthetic-local-sqlite-only",
            "encryption":"none; synthetic test data only",
            "snapshot":"single read transaction; local SQLite fixture", "page_size":page_size,
            "schema_object_count":len(schema), "table_count":len(tables),
            "tables":table_manifest, "records_sha256":overall.hexdigest()
        }
        with (temp / "manifest.json").open("xb") as output:
            output.write(canonical(manifest) + b"\n"); output.flush(); os.fsync(output.fileno())
        db.execute("COMMIT")
        os.replace(temp, destination); temp = None
        return manifest
    except Exception:
        if db.in_transaction: db.execute("ROLLBACK")
        raise
    finally:
        db.close()
        if temp is not None: shutil.rmtree(temp, ignore_errors=True)

def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--page-size", type=int, default=256)
    args = parser.parse_args(argv)
    try:
        result = export_fixture(args.source, args.output, args.page_size)
    except (FixtureExportError, OSError, sqlite3.Error) as error:
        print("FIXTURE_EXPORT=FAIL: " + str(error), file=sys.stderr); return 2
    print("FIXTURE_EXPORT=PASS")
    print("FIXTURE_ID=" + result["fixture_id"])
    print("RECORDS_SHA256=" + result["records_sha256"])
    print("NETWORK_ACCESS=NONE")
    print("SOURCE_WRITES=DISABLED")
    print("ENCRYPTION=NOT_APPLICABLE_SYNTHETIC_FIXTURE_ONLY")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
