from __future__ import annotations
import hashlib, json, sqlite3, tempfile, unittest
from pathlib import Path
from extract_fixture import FixtureExportError, export_fixture

class FixtureExtractorTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.source = self.root / "synthetic.sqlite"
        db = sqlite3.connect(self.source)
        db.executescript("""
          CREATE TABLE neo_synthetic_fixture_metadata(fixture_kind TEXT, fixture_version INTEGER, fixture_id TEXT);
          INSERT INTO neo_synthetic_fixture_metadata VALUES('synthetic',1,'fixture-d1-edge-cases-v1');
          CREATE TABLE composite_records(tenant TEXT, record_no INTEGER, nullable_text TEXT, empty_text TEXT,
            payload BLOB, unicode_text TEXT, large_text TEXT, PRIMARY KEY(tenant,record_no)) WITHOUT ROWID;
          CREATE TABLE duplicate_rows(value TEXT, payload BLOB);
          CREATE INDEX duplicate_rows_value_idx ON duplicate_rows(value);
          CREATE VIEW composite_view AS SELECT tenant,record_no FROM composite_records;
          INSERT INTO composite_records VALUES
            ('alpha',1,NULL,'',X'0001FF','नमस्ते 🌏',printf('%.*c',120000,'x')),
            ('alpha',2,'text','',X'','雪と猫','small'),('beta',1,NULL,'not-empty',NULL,'café','another');
          INSERT INTO duplicate_rows VALUES('same',X'00'),('same',X'00'),(NULL,NULL);
        """)
        db.commit(); db.close()

    def tearDown(self): self.temp.cleanup()

    def test_fidelity_and_determinism_across_page_sizes(self):
        a, b = self.root/"a", self.root/"b"
        ma, mb = export_fixture(self.source,a,1), export_fixture(self.source,b,2)
        self.assertEqual(ma["records_sha256"],mb["records_sha256"])
        self.assertEqual((a/"records.jsonl").read_bytes(),(b/"records.jsonl").read_bytes())
        self.assertEqual(ma["table_count"],3)
        self.assertEqual(ma["encryption"],"none; synthetic test data only")
        rows=[json.loads(x) for x in (a/"records.jsonl").read_text(encoding="utf-8").splitlines()]
        values=[r["values"] for r in rows if r.get("kind")=="row" and r.get("table")=="composite_records"]
        self.assertEqual(len(values),3)
        self.assertIn({"t":"null"},values[0])
        self.assertIn({"t":"text","v":""},values[0])
        self.assertIn({"t":"blob","v":"AAH/"},values[0])
        self.assertIn({"t":"text","v":"नमस्ते 🌏"},values[0])
        self.assertTrue(any(v.get("v","").startswith("x") and len(v["v"])==120000 for row in values for v in row if v["t"]=="text"))

    def test_read_only_source_and_unchanged_bytes(self):
        before=hashlib.sha256(self.source.read_bytes()).hexdigest()
        export_fixture(self.source,self.root/"out")
        self.assertEqual(before,hashlib.sha256(self.source.read_bytes()).hexdigest())
        db=sqlite3.connect(f"file:{self.source}?mode=ro",uri=True)
        with self.assertRaises(sqlite3.OperationalError): db.execute("DELETE FROM duplicate_rows")
        db.close()

    def test_export_is_one_snapshot_during_concurrent_wal_writer(self):
        import threading
        from unittest.mock import patch
        import extract_fixture

        setup = sqlite3.connect(self.source)
        setup.execute("PRAGMA journal_mode=WAL")
        setup.close()

        snapshot_ready = threading.Event()
        writer_done = threading.Event()
        failures = []
        original_validate = extract_fixture.validate_fixture

        def coordinated_validate(db):
            fixture_id = original_validate(db)  # first SELECT establishes the read snapshot
            snapshot_ready.set()
            if not writer_done.wait(timeout=10):
                raise AssertionError("concurrent writer did not finish")
            return fixture_id

        def writer():
            try:
                if not snapshot_ready.wait(timeout=10):
                    raise AssertionError("exporter did not establish its read snapshot")
                conn = sqlite3.connect(self.source, timeout=5)
                try:
                    conn.execute("UPDATE composite_records SET unicode_text='writer-updated' WHERE tenant='alpha' AND record_no=1")
                    conn.execute("INSERT INTO composite_records VALUES('gamma',1,'new', '', X'CAFE', 'concurrent', 'new-row')")
                    conn.commit()
                finally:
                    conn.close()
            except BaseException as error:
                failures.append(error)
            finally:
                writer_done.set()

        thread = threading.Thread(target=writer, daemon=True)
        thread.start()
        output = self.root / "concurrent-snapshot"
        try:
            with patch.object(extract_fixture, "validate_fixture", side_effect=coordinated_validate):
                manifest = export_fixture(self.source, output, page_size=1)
        finally:
            thread.join(timeout=10)

        self.assertFalse(thread.is_alive(), "writer thread did not terminate")
        self.assertEqual(failures, [])
        self.assertEqual(manifest["tables"][1]["row_count"] if manifest["tables"][1]["table"] == "composite_records" else next(t["row_count"] for t in manifest["tables"] if t["table"] == "composite_records"), 3)

        exported = [json.loads(line) for line in (output / "records.jsonl").read_text(encoding="utf-8").splitlines()]
        exported_rows = [row for row in exported if row.get("kind") == "row" and row.get("table") == "composite_records"]
        self.assertEqual(len(exported_rows), 3)
        self.assertIn({"t":"text","v":"नमस्ते 🌏"}, exported_rows[0]["values"])
        self.assertNotIn({"t":"text","v":"writer-updated"}, [value for row in exported_rows for value in row["values"]])

        verify = sqlite3.connect(self.source)
        try:
            self.assertEqual(verify.execute("SELECT COUNT(*) FROM composite_records").fetchone()[0], 4)
            self.assertEqual(verify.execute("SELECT unicode_text FROM composite_records WHERE tenant='alpha' AND record_no=1").fetchone()[0], "writer-updated")
        finally:
            verify.close()

    def test_unmarked_database_rejected(self):
        path=self.root/"unmarked.sqlite"; db=sqlite3.connect(path)
        db.execute("CREATE TABLE ordinary_data(value TEXT)"); db.commit(); db.close()
        output=self.root/"no-output"
        with self.assertRaises(FixtureExportError): export_fixture(path,output)
        self.assertFalse(output.exists())

    def test_ambiguous_marker_rejected(self):
        path=self.root/"bad.sqlite"; db=sqlite3.connect(path)
        db.execute("CREATE TABLE neo_synthetic_fixture_metadata(fixture_kind,fixture_version,fixture_id)")
        db.executemany("INSERT INTO neo_synthetic_fixture_metadata VALUES(?,?,?)",
          [("synthetic",1,"fixture-one"),("synthetic",1,"fixture-two")])
        db.commit(); db.close()
        with self.assertRaises(FixtureExportError): export_fixture(path,self.root/"bad-output")

    def test_existing_output_never_overwritten(self):
        output=self.root/"existing"; output.mkdir()
        sentinel=output/"keep.txt"; sentinel.write_text("owner data")
        with self.assertRaises(FixtureExportError): export_fixture(self.source,output)
        self.assertEqual(sentinel.read_text(),"owner data")

    def test_page_size_bounds(self):
        with self.assertRaises(FixtureExportError): export_fixture(self.source,self.root/"bad-page",0)

if __name__ == "__main__": unittest.main()
