"""Service integration checks in isolated SQLite; PG lock SQL checked separately."""
import unittest
from sqlalchemy import create_engine, BigInteger, select
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session
from sqlalchemy.dialects import postgresql
from fastapi import HTTPException
from backend.db import Base
from backend.models import User, Project, SharedPool, SharedPoolCode, KmPool, BoxPool, Box
from backend.schemas import ProjectCreate, ProjectSummary
from backend.api.projects import create_project, delete_project
from backend.services.scanning import scan_batch, undo_last, delete_box
from backend.services.shared_pools import summary, parse_manifest, lock_pool
from backend.services.asl_client import validate_ready

@compiles(BigInteger, "sqlite")
def sqlite_bigint(type_, compiler, **kw): return "INTEGER"

def km(n): return "010482021304010721" + f"{n:013d}"
def sscc(n): return "00" + f"{n:018d}"

class SharedPoolTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite://")
        names = ["users", "shared_pools", "shared_pool_codes", "projects", "open_boxes", "boxes", "km_pool", "box_pool", "scan_events"]
        tables = [Base.metadata.tables[n] for n in names]
        for table in tables:
            for index in table.indexes:
                where = index.dialect_options["postgresql"].get("where")
                if where is not None: index.dialect_options["sqlite"]["where"] = getattr(where, "column", where)
        Base.metadata.create_all(self.engine, tables=tables)
        self.s = Session(self.engine, autoflush=False, expire_on_commit=False)
        self.u = User(username="test", password_hash="", role="admin")
        self.s.add(self.u); self.s.commit()

    def tearDown(self): self.s.close(); self.engine.dispose()

    def create(self, series, shared=False, **extra):
        data = dict(name="Shared", product_name="Medicine", series=series,
                    total_boxes=1, per_box=1, shared_pool=shared)
        if shared:
            data.update(km_codes_text="\n".join(km(n) for n in range(1,4)),
                        box_codes_text="\n".join(sscc(n) for n in range(1,4)))
        data.update(extra)
        state = create_project(ProjectCreate(**data), self.s, self.u)
        self.s.commit()
        return state.project.id

    def scan(self, project, codes):
        result = scan_batch(self.s, project, self.u.id, codes)
        self.s.commit()
        return result

    def test_inheritance_and_cross_series_km_and_sscc(self):
        a=self.create("A",True); b=self.create("B")
        self.assertEqual(self.s.get(Project,a).shared_pool_id,self.s.get(Project,b).shared_pool_id)
        self.assertEqual(self.scan(a,[km(1),sscc(1)])[1]["level"],"hit")
        self.assertEqual(self.scan(b,[km(1)])[0]["level"],"err")
        self.assertEqual(self.scan(b,[km(2)])[0]["level"],"hit")
        self.assertEqual(self.scan(b,[sscc(1)])[0]["level"],"err")
        self.assertEqual(self.scan(b,[sscc(2)])[0]["level"],"hit")
        self.assertTrue(validate_ready(self.s,a)["ok"])
        data=summary(self.s,self.s.get(Project,a).shared_pool_id)
        self.assertEqual(data["km"]["remaining"],1)
        self.assertFalse(data["all_used"])
        c=self.create("C");self.scan(c,[km(3),sscc(3)])
        self.assertTrue(summary(self.s,self.s.get(Project,a).shared_pool_id)["all_used"])

    def test_claim_blocks_other_series_and_undo_releases(self):
        a=self.create("A",True); b=self.create("B")
        self.scan(a,[km(1)])
        self.assertEqual(self.scan(b,[km(1)])[0]["level"],"err")
        undo_last(self.s,a,self.u.id);self.s.commit()
        self.assertEqual(self.scan(b,[km(1),sscc(1)])[1]["level"],"hit")
        self.assertEqual(self.scan(a,[km(1)])[0]["level"],"err")

    def test_unknown_duplicate_and_retry(self):
        a=self.create("A",True)
        self.assertEqual(self.scan(a,[km(99)])[0]["level"],"err")
        self.scan(a,[km(1)])
        self.assertEqual(self.scan(a,[km(1)])[0]["level"],"err")
        result=scan_batch(self.s,a,self.u.id,[km(1)],attempt=2)
        self.assertEqual(result[0]["level"],"hit")
        self.s.commit()
        self.assertEqual(self.scan(a,[sscc(99)])[0]["level"],"err")

    def test_delete_used_series_protected_and_plans_bounded(self):
        a=self.create("A",True);self.scan(a,[km(1),sscc(1)])
        with self.assertRaises(HTTPException): delete_project(a,self.s,self.u)
        with self.assertRaises(HTTPException): self.create("B",per_box=3)
        self.assertIsNotNone(self.s.get(Project,a))

    def test_legacy_pools_stay_independent(self):
        a=self.create("A",name="Legacy");b=self.create("B",name="Legacy")
        self.assertIsNone(self.s.get(Project,a).shared_pool_id)
        self.assertEqual(self.scan(a,[km(1),sscc(1)])[1]["level"],"hit")
        self.assertEqual(self.scan(b,[km(1),sscc(1)])[1]["level"],"hit")

    def test_manifest_preserves_identity_with_gs(self):
        self.assertEqual(parse_manifest(km(1)+"\x1d91ABCD\x1d92SIGN", "km"),[km(1)])
        with self.assertRaises(HTTPException): parse_manifest(km(1)+"\n"+km(1),"km")
        with self.assertRaises(HTTPException): parse_manifest("invalid","sscc")

    def test_completed_series_cannot_claim_remaining_codes(self):
        a=self.create("A",True);b=self.create("B")
        self.scan(a,[km(1),sscc(1)])
        self.assertEqual(self.scan(a,[km(2)])[0]["level"],"err")
        self.assertEqual(self.scan(b,[km(2),sscc(2)])[1]["level"],"hit")

    def test_deleted_box_releases_shared_codes(self):
        a=self.create("A",True);b=self.create("B")
        self.scan(a,[km(1),sscc(1)])
        box=self.s.scalar(select(Box).where(Box.project_id==a))
        delete_box(self.s,a,box.id);self.s.commit()
        self.assertEqual(self.scan(b,[km(1),sscc(1)])[1]["level"],"hit")
        self.assertFalse(validate_ready(self.s,a)["ok"])

    def test_shared_series_cannot_upload_an_independent_pool(self):
        self.create("A",True)
        with self.assertRaises(HTTPException): self.create("B",km_codes_text=km(2))
        with self.assertRaises(HTTPException): self.create("A")

    def test_legacy_strict_manifest_still_rejects_unknown(self):
        a=self.create("A",name="Strict",km_codes_text=km(1),box_codes_text=sscc(1))
        self.assertEqual(self.scan(a,[km(2)])[0]["level"],"err")
        self.assertEqual(self.scan(a,[km(1),sscc(1)])[1]["level"],"hit")

    def test_group_lock_is_for_update(self):
        class Fake:
            def execute(inner, query):
                self.assertIn("FOR UPDATE", str(query.compile(dialect=postgresql.dialect())))
                class Result:
                    def scalar_one_or_none(self): return object()
                return Result()
        lock_pool(Fake(),1)

if __name__ == "__main__": unittest.main()
