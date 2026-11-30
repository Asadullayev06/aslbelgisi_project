"""Shared aggregation manifests. Lock order: shared pool -> series -> open box.
All cross-series scan claims run under the same PostgreSQL row lock.
The manifest is immutable; undo releases usage without deleting membership.
"""
from sqlalchemy import select, func
from sqlalchemy.dialects.postgresql import insert
from fastapi import HTTPException
from ..models import SharedPool, SharedPoolCode, Project, KmPool, BoxPool
from .codes import canonical_km, normalize_sscc

def parse_manifest(text, kind):
    # splitlines() treats GS as a newline; split only real CR/LF boundaries.
    codes, seen = [], set()
    for n, raw in enumerate(text.replace("\r\n", "\n").replace("\r", "\n").split("\n"), 1):
        if not raw.strip(): continue
        try:
            code = canonical_km(raw) if kind == "km" else normalize_sscc(raw.strip().strip('"'))
            if kind == "km" and (len(code) != 31 or not code.startswith("01") or code[16:18] != "21"):
                raise ValueError()
        except ValueError:
            raise HTTPException(400, f"{kind}: {n}-qatorda noto'g'ri kod")
        if code in seen: raise HTTPException(400, f"{kind}: {n}-qatorda takroriy kod")
        seen.add(code); codes.append(code)
    return codes

def lock_pool(sess, pool_id):
    pool = sess.execute(select(SharedPool).where(SharedPool.id == pool_id).with_for_update()).scalar_one_or_none()
    if pool is None: raise HTTPException(404, "Umumiy kodlar loyihasi topilmadi")
    return pool

def prepare_scans(sess, project, parsed, results):
    """Caller holds pool lock through commit. Reject foreign usage; seed local rows."""
    members = select(Project.id).where(Project.shared_pool_id == project.shared_pool_id)
    accepted = []
    for kind, model, column, active in (
        ("km", KmPool, KmPool.km_code, ("claimed", "aggregated")),
        ("sscc", BoxPool, BoxPool.sscc, ("used",)),
    ):
        codes = {code for _, k, _, code in parsed if k == kind}
        if not codes: continue
        allowed = set(sess.execute(select(SharedPoolCode.code).where(
            SharedPoolCode.pool_id == project.shared_pool_id, SharedPoolCode.kind == kind,
            SharedPoolCode.code.in_(codes))).scalars())
        used_elsewhere = set(sess.execute(select(column).where(
            model.project_id.in_(members), model.project_id != project.id,
            model.status.in_(active), column.in_(codes))).scalars())
        local = []
        for item in parsed:
            idx, k, raw, code = item
            if k != kind: continue
            if code not in allowed:
                results[idx] = dict(level="err", kind=kind, code=code, message="Kod loyiha umumiy ro'yxatida yo'q")
            elif code in used_elsewhere:
                results[idx] = dict(level="err", kind=kind, code=code, message="Kod boshqa seriyada allaqachon ishlatilgan")
            else:
                accepted.append(item); local.append(code)
        rows = [{"project_id": project.id, column.key: c, "status": "pending", **({"series": ""} if kind == "km" else {})} for c in set(local)]
        if rows:
            sess.execute(insert(model).values(rows).on_conflict_do_nothing(
                index_elements=["project_id", column.key] + (["series"] if kind == "km" else [])))
    return sorted(accepted, key=lambda row: row[0])

def summary(sess, pool_id):
    pool = sess.get(SharedPool, pool_id)
    if pool is None: raise HTTPException(404, "Umumiy loyiha topilmadi")
    members = select(Project.id).where(Project.shared_pool_id == pool_id)
    result = dict(id=pool.id, name=pool.name, product_name=pool.product_name)
    for kind, model, column, done in (("km", KmPool, KmPool.km_code, "aggregated"), ("sscc", BoxPool, BoxPool.sscc, "used")):
        manifest = select(SharedPoolCode.code).where(SharedPoolCode.pool_id == pool_id, SharedPoolCode.kind == kind)
        used = select(column).where(model.project_id.in_(members), model.status == done)
        remaining = manifest.where(~SharedPoolCode.code.in_(used))
        total = sess.scalar(select(func.count()).select_from(manifest.subquery()))
        left = sess.scalar(select(func.count()).select_from(remaining.subquery()))
        result[kind] = dict(total=total, used=total-left, remaining=left,
                            preview=list(sess.execute(remaining.order_by(SharedPoolCode.code).limit(20)).scalars()))
    result["claimed_km"] = sess.scalar(select(func.count(KmPool.id)).where(KmPool.project_id.in_(members), KmPool.status == "claimed"))
    result["all_used"] = result["km"]["total"] > 0 and result["sscc"]["total"] > 0 and result["km"]["remaining"] == 0 and result["sscc"]["remaining"] == 0
    return result
