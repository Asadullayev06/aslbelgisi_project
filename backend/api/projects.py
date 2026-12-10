"""Project CRUD + file parse + full-state read.

Auth:
  GET      — any logged-in user
  POST     — admin only
  parse    — any logged-in user (uploaded pool preview)
"""
from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from ..auth import current_user, require_admin
from ..db import get_session
from ..models import BoxPool, KmPool, Project, User, SharedPool, SharedPoolCode
from ..services.shared_pools import lock_pool, parse_manifest, summary as shared_summary
from sqlalchemy import func
from pydantic import BaseModel, Field
from sqlalchemy import delete as sa_delete

from ..schemas import (
    InventoryProjectCreate,
    ParseFileResult,
    ProjectCreate,
    SharedProjectCreate,
    ProjectSummary,
    ScanState,
)
from ..services import asl_stock
from ..services.codes import (
    parse_box_file,
    parse_box_pool_text,
    parse_km_file,
    parse_pool_text,
)
from .state import build_state

router = APIRouter(prefix="/api/projects", tags=["projects"])


# ── list / get ──────────────────────────────────────────────
@router.get("", response_model=list[ProjectSummary])
def list_projects(
    status: str | None = Query(None),
    mode: str | None = Query(None),   # "aggregation" | "inventory"
    sess: Session = Depends(get_session),
    _u: User = Depends(current_user),
):
    q = select(Project).order_by(Project.created_at.desc())
    if status:
        q = q.where(Project.status == status)
    if mode:
        q = q.where(Project.mode == mode)
    else:
        # Default listing is aggregation-only, so existing consumers (the
        # normal project picker) don't get inventory rows mixed in.
        q = q.where(Project.mode == "aggregation")
    return list(sess.execute(q).scalars())


@router.get("/{project_id}", response_model=ScanState)
def get_project(
    project_id: int,
    sess: Session = Depends(get_session),
    u: User = Depends(current_user),
):
    try:
        return build_state(sess, project_id, u.id)
    except LookupError:
        raise HTTPException(404, "loyiha topilmadi")


# ── helpers ─────────────────────────────────────────────────
def _bulk_insert_ignore(sess: Session, model, values: list[dict],
                        index_elements: list[str], chunk: int = 2000) -> None:
    """INSERT ... ON CONFLICT DO NOTHING in safe chunks.

    A single multi-row INSERT binds (rows × columns) parameters, and
    PostgreSQL caps a statement at 65535 parameters. A big project (e.g.
    24 840 KM × 3 cols = 74 520) overflows that and 500s, so split the rows
    into chunks well under the cap."""
    for i in range(0, len(values), chunk):
        sess.execute(
            pg_insert(model)
            .values(values[i:i + chunk])
            .on_conflict_do_nothing(index_elements=index_elements)
        )


# ── create (admin only) ─────────────────────────────────────
@router.post("", response_model=ScanState, status_code=201)
def create_project(
    body: ProjectCreate,
    sess: Session = Depends(get_session),
    u: User = Depends(require_admin),
):
    if body.has_loose and body.loose_qty <= 0:
        raise HTTPException(400, "loose paket uchun dona sonini kiriting")

    existing_pool = sess.execute(select(SharedPool).where(
        SharedPool.name == body.name.strip(), SharedPool.product_name == body.product_name.strip())).scalar_one_or_none()
    pool = None
    if body.shared_pool_id or existing_pool:
        pool = lock_pool(sess, body.shared_pool_id or existing_pool.id)
        if (pool.name, pool.product_name) != (body.name.strip(), body.product_name.strip()):
            raise HTTPException(400, "Umumiy loyiha nomi va mahsulot mos emas")
        if body.km_codes_text.strip() or body.box_codes_text.strip():
            raise HTTPException(400, "Bu loyihada kodlar umumiy. Seriyaga alohida ro'yxat yuklamang")
        if sess.scalar(select(Project.id).where(Project.shared_pool_id == pool.id, Project.series == body.series.strip()).limit(1)):
            raise HTTPException(400, "Bu seriya umumiy loyihada allaqachon mavjud")
        km_codes, box_codes = [], []
    elif body.shared_pool:
        if sess.scalar(select(Project.id).where(Project.name == body.name.strip(), Project.product_name == body.product_name.strip(), Project.mode == "aggregation").limit(1)):
            raise HTTPException(400, "Mavjud alohida seriyalar o'zgartirilmaydi. Umumiy kodlar uchun yangi loyiha nomini kiriting")
        km_codes = parse_manifest(body.km_codes_text, "km")
        box_codes = parse_manifest(body.box_codes_text, "sscc")
        if not km_codes or not box_codes:
            raise HTTPException(400, "Umumiy loyiha uchun KM va SSCC ro'yxatlarining ikkalasi ham majburiy")
        pool = SharedPool(name=body.name.strip(), product_name=body.product_name.strip())
        sess.add(pool); sess.flush()
        _bulk_insert_ignore(sess, SharedPoolCode,
            [{"pool_id":pool.id,"kind":kind,"code":c} for kind, codes in (("km",km_codes),("sscc",box_codes)) for c in codes],
            ["pool_id","kind","code"])
    else:
        km_codes, _ = parse_pool_text(body.km_codes_text)
        box_codes, _ = parse_box_pool_text(body.box_codes_text)

    full_boxes = body.total_boxes - (1 if body.has_loose else 0)
    if full_boxes < 0:
        raise HTTPException(400, "total_boxes noto'g'ri")
    planned_km = full_boxes * body.per_box + (body.loose_qty if body.has_loose else 0)

    if pool:
        members = list(sess.execute(select(Project).where(Project.shared_pool_id == pool.id)).scalars())
        totals = dict(sess.execute(select(SharedPoolCode.kind, func.count()).where(
            SharedPoolCode.pool_id == pool.id).group_by(SharedPoolCode.kind)).all())
        if planned_km + sum(p.planned_km for p in members) > totals.get("km", 0) or body.total_boxes + sum(p.total_boxes for p in members) > totals.get("sscc", 0):
            raise HTTPException(400, "Seriyalar rejasi umumiy KM yoki SSCC sonidan oshib ketdi")

    # Empty pools are now ALLOWED — an "open" project. The scanning path
    # detects the missing pool per-project and auto-registers codes on the
    # fly, so admin can create a project without pre-loading anything and
    # workers simply scan whatever they have; duplicates are still rejected.
    # If a pool WAS provided, we still verify its size matches the plan.
    errors: list[str] = []
    if km_codes and len(km_codes) < planned_km:
        errors.append(
            f"KM yetarli emas: {len(km_codes)} berildi, reja {planned_km} "
            f"({full_boxes} to'liq × {body.per_box}"
            + (f" + {body.loose_qty} loose" if body.has_loose else "")
            + ")"
        )
    if box_codes and len(box_codes) < body.total_boxes:
        errors.append(f"Quti kodlari yetarli emas: {len(box_codes)} berildi, "
                      f"reja {body.total_boxes}")
    if errors:
        raise HTTPException(400, "  ·  ".join(errors))

    if not body.series.strip():
        raise HTTPException(400, "seriya kiritilishi shart")

    project = Project(
        name=body.name.strip(),
        product_name=body.product_name.strip(),
        total_boxes=body.total_boxes,
        per_box=body.per_box,
        has_loose=body.has_loose,
        loose_qty=body.loose_qty if body.has_loose else 0,
        series=body.series.strip(),
        business_place_id=body.business_place_id.strip(),      # can be empty — set at submit time
        production_order_id=body.production_order_id.strip(),
        status="active",
        # Stay in "open" mode forever if no manifest was uploaded — the
        # scan path auto-registers unknown codes for these projects.
        open_km_pool=not pool and not km_codes,
        open_box_pool=not pool and not box_codes,
        shared_pool_id=pool.id if pool else None,
        created_by=u.id,
    )
    sess.add(project)
    sess.flush()

    if km_codes and not pool:
        # KmPool's unique is (project_id, km_code, series) since migration
        # 0005 — include series explicitly so the ON CONFLICT can find it.
        # Aggregation projects always use series='' (the empty-string
        # sentinel), reserved for cross-series duplicates in inventory.
        _bulk_insert_ignore(
            sess, KmPool,
            [{"project_id": project.id, "km_code": c, "series": ""} for c in km_codes],
            ["project_id", "km_code", "series"])
    if box_codes and not pool:
        _bulk_insert_ignore(
            sess, BoxPool,
            [{"project_id": project.id, "sscc": s} for s in box_codes],
            ["project_id", "sscc"])
    sess.flush()
    return build_state(sess, project.id, u.id)


# ── inventory create (admin only) ───────────────────────────
@router.post("/inventory", response_model=ScanState, status_code=201)
def create_inventory_project(
    body: InventoryProjectCreate,
    sess: Session = Depends(get_session),
    u: User = Depends(require_admin),
):
    """Create ONE inventory series (= one project), grouped by (name, product)
    exactly like aggregation. No SSCC pool, no capacity; never sent to ASL.

    Each series independently picks its mode:
      * ASL   — asl_check_enabled + INN/key; scans validated against ASL.
      * manual — km_codes_text manifest; scans matched against it.

    A second series for the same product is just another call with the same
    name + product_name and its own mode.
    """
    asl_enabled = bool(body.asl_check_enabled)
    asl_inn = (body.asl_check_inn or "").strip()
    asl_key = (body.asl_check_api_key or "").strip()
    series_name = body.series_name.strip()
    if not series_name:
        raise HTTPException(400, "seriya nomi bo'sh bo'lishi mumkin emas")

    codes: list[str] = []
    if asl_enabled:
        if not asl_inn or not asl_key:
            raise HTTPException(400, "ASL tekshiruvi uchun INN va API kalit kerak")
        # Fail fast if the key/INN are wrong, rather than at first scan.
        v = asl_stock.verify_api_key_ownership(asl_inn, asl_key)
        if not v.get("success"):
            raise HTTPException(400, f"ASL API kalitni tekshirib bo'lmadi: {v.get('error','')}")
        data = v.get("data") or {}
        if isinstance(data, dict) and data.get("isTinCorrect") is False:
            raise HTTPException(400, "API kalit ushbu INN ga tegishli emas")
    else:
        codes, _warns = parse_pool_text(body.km_codes_text)
        if not codes:
            raise HTTPException(400, f"seriya '{series_name}' uchun KM ro'yxati bo'sh")

    # Guard against a duplicate series within the same product group.
    clash = sess.execute(
        select(Project.id).where(
            Project.mode == "inventory",
            Project.name == body.name.strip(),
            Project.product_name == body.product_name.strip(),
            Project.series == series_name,
        ).limit(1)
    ).first()
    if clash is not None:
        raise HTTPException(409, f"bu mahsulotda '{series_name}' seriyasi allaqachon mavjud")

    project = Project(
        name=body.name.strip(),
        product_name=body.product_name.strip(),
        total_boxes=0, per_box=0, has_loose=False, loose_qty=0,
        series=series_name,           # one series per project (aggregation-style)
        business_place_id="", production_order_id="",
        status="active",
        mode="inventory",
        asl_check_enabled=asl_enabled,
        asl_check_inn=asl_inn if asl_enabled else "",
        asl_check_api_key=asl_key if asl_enabled else "",
        created_by=u.id,
    )
    sess.add(project)
    sess.flush()

    if codes:
        _bulk_insert_ignore(
            sess, KmPool,
            [{"project_id": project.id, "km_code": c, "series": series_name} for c in codes],
            ["project_id", "km_code", "series"])
    sess.flush()
    return build_state(sess, project.id, u.id)


# ── rename / delete (admin only) ────────────────────────────
class ProjectPatch(BaseModel):
    name:                str | None = None
    product_name:        str | None = None
    series:              str | None = None
    business_place_id:   str | None = None
    production_order_id: str | None = None


@router.patch("/{project_id}", response_model=ScanState)
def update_project(project_id: int, body: ProjectPatch,
                   sess: Session = Depends(get_session),
                   u: User = Depends(require_admin)):
    """Rename / edit lightweight metadata. Structural fields (capacity,
    per_box, has_loose, mode) are NOT editable — those would invalidate
    codes already scanned."""
    p = sess.get(Project, project_id)
    if p is None:
        raise HTTPException(404, "loyiha topilmadi")
    if not p.shared_pool_id and p.mode == "aggregation":
        target_pool = sess.scalar(select(SharedPool.id).where(
            SharedPool.name == (body.name.strip() if body.name is not None else p.name),
            SharedPool.product_name == (body.product_name.strip() if body.product_name is not None else p.product_name)))
        if target_pool:
            raise HTTPException(400, "Alohida seriyani nom o'zgartirish orqali umumiy loyihaga ko'chirib bo'lmaydi")
    if p.shared_pool_id:
        lock_pool(sess, p.shared_pool_id)
        if (body.name is not None and body.name.strip() != p.name) or (body.product_name is not None and body.product_name.strip() != p.product_name):
            raise HTTPException(400, "Umumiy loyiha nomi seriya orqali o'zgartirilmaydi")
        if body.series is not None and not body.series.strip():
            raise HTTPException(400, "Seriya bo'sh bo'lishi mumkin emas")
        if body.series is not None and sess.scalar(select(Project.id).where(Project.shared_pool_id == p.shared_pool_id, Project.id != p.id, Project.series == body.series.strip()).limit(1)):
            raise HTTPException(400, "Seriya takrorlanmoqda")
    if body.name is not None:
        n = body.name.strip()
        if not n:
            raise HTTPException(400, "loyiha nomi bo'sh bo'lolmaydi")
        p.name = n
    if body.product_name is not None:
        n = body.product_name.strip()
        if not n:
            raise HTTPException(400, "mahsulot nomi bo'sh bo'lolmaydi")
        p.product_name = n
    if body.series is not None:
        p.series = body.series.strip()
    if body.business_place_id is not None:
        p.business_place_id = body.business_place_id.strip()
    if body.production_order_id is not None:
        p.production_order_id = body.production_order_id.strip()
    sess.commit()
    return build_state(sess, p.id, u.id)


@router.delete("/{project_id}", status_code=204)
def delete_project(project_id: int,
                   sess: Session = Depends(get_session),
                   _u: User = Depends(require_admin)):
    """Delete a project and everything it owns (km_pool, box_pool, boxes,
    open_boxes, submissions, scan_events all cascade). Irreversible."""
    p = sess.get(Project, project_id)
    if p is None:
        raise HTTPException(404, "loyiha topilmadi")
    if p.shared_pool_id:
        lock_pool(sess, p.shared_pool_id)
        # Never erase used shared identities and make them reusable elsewhere.
        if p.status != "active" or sess.scalar(select(KmPool.id).where(KmPool.project_id == p.id, KmPool.status != "pending").limit(1)) or sess.scalar(select(BoxPool.id).where(BoxPool.project_id == p.id, BoxPool.status == "used").limit(1)):
            raise HTTPException(400, "Ishlatilgan umumiy kodlari bor seriyani o'chirib bo'lmaydi")
    sess.delete(p)
    sess.commit()
    return None


# ── file parse ──────────────────────────────────────────────
@router.post("/parse-file", response_model=ParseFileResult)
async def parse_file(
    kind: Literal["km", "box"] = Query(...),
    file: UploadFile = File(...),
    _u: User = Depends(current_user),
):
    raw = await file.read()
    name = file.filename or ""
    if kind == "km":
        codes, warns = parse_km_file(name, raw)
    else:
        codes, warns = parse_box_file(name, raw)
    return ParseFileResult(kind=kind, codes=codes, warnings=warns, count=len(codes))


@router.get("/{project_id}/shared-pool")
def shared_pool_status(project_id: int, sess: Session = Depends(get_session), _u: User = Depends(current_user)):
    p = sess.get(Project, project_id)
    if p is None or not p.shared_pool_id: raise HTTPException(404, "Umumiy kodlar loyihasi topilmadi")
    # Keep counts consistent with concurrent scan transactions.
    lock_pool(sess, p.shared_pool_id)
    return shared_summary(sess, p.shared_pool_id)

@router.get("/{project_id}/shared-pool/remaining")
def shared_pool_remaining(project_id: int, kind: Literal["km", "sscc"], sess: Session = Depends(get_session), _u: User = Depends(current_user)):
    from fastapi.responses import Response
    p = sess.get(Project, project_id)
    if p is None or not p.shared_pool_id: raise HTTPException(404, "Umumiy kodlar loyihasi topilmadi")
    members = select(Project.id).where(Project.shared_pool_id == p.shared_pool_id)
    model, column, done = (KmPool, KmPool.km_code, "aggregated") if kind == "km" else (BoxPool, BoxPool.sscc, "used")
    used = select(column).where(model.project_id.in_(members), model.status == done)
    rows = sess.execute(select(SharedPoolCode.code).where(SharedPoolCode.pool_id == p.shared_pool_id,
        SharedPoolCode.kind == kind, ~SharedPoolCode.code.in_(used)).order_by(SharedPoolCode.code)).scalars()
    return Response("\n".join(rows), media_type="text/plain; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="remaining_{kind}.txt"'})


@router.post("/shared-batch", response_model=list[ProjectSummary], status_code=201)
def create_shared_batch(body: SharedProjectCreate, sess: Session = Depends(get_session), u: User = Depends(require_admin)):
    """Validate all series and manifests first, then create the entire loyiha atomically."""
    from sqlalchemy.exc import IntegrityError
    name, product = body.name.strip(), body.product_name.strip()
    if not name or not product:
        raise HTTPException(400, "Loyiha va mahsulot nomini kiriting")
    seen = set()
    for row in body.series_plans:
        series = row.series.strip()
        if not series or series in seen:
            raise HTTPException(400, "Seriya nomi bo'sh yoki takrorlangan")
        seen.add(series)
        if row.has_loose and not (0 < row.loose_qty < body.per_box):
            raise HTTPException(400, f"{series}: loose dona soni 1 dan to'liq quti sig'imigacha (sig'imdan kichik) bo'lishi kerak")
        if not row.has_loose and row.loose_qty != 0:
            raise HTTPException(400, f"{series}: loose belgilanmagan bo'lsa, loose dona soni 0 bo'lishi kerak")
        expected = (row.total_boxes - int(row.has_loose)) * body.per_box + row.loose_qty
        if row.km_quantity != expected:
            raise HTTPException(400, f"{series}: KM soni {expected} bo'lishi kerak, kiritilgan {row.km_quantity}")
    if sum(row.total_boxes for row in body.series_plans) != body.total_boxes:
        raise HTTPException(400, "Seriyalar SSCC/quti soni loyiha umumiy quti soniga teng emas")
    if sum(row.km_quantity for row in body.series_plans) != body.total_km:
        raise HTTPException(400, "Seriyalar KM soni loyiha umumiy KM soniga teng emas")
    kms = parse_manifest(body.km_codes_text, "km")
    boxes = parse_manifest(body.box_codes_text, "sscc")
    if len(kms) != body.total_km or len(boxes) != body.total_boxes:
        raise HTTPException(400, f"Yuklangan kodlar rejaga teng bo'lishi shart: KM {len(kms)}/{body.total_km}, SSCC {len(boxes)}/{body.total_boxes}")
    if sess.scalar(select(Project.id).where(Project.name == name, Project.product_name == product, Project.mode == "aggregation").limit(1)) or sess.scalar(select(SharedPool.id).where(SharedPool.name == name, SharedPool.product_name == product)):
        raise HTTPException(409, "Bu loyiha allaqachon mavjud. Yaratilgan seriyalarni ro'yxatdan oching")
    try:
        with sess.begin_nested():
            pool = SharedPool(name=name, product_name=product)
            sess.add(pool); sess.flush()
            _bulk_insert_ignore(sess, SharedPoolCode,
                [{"pool_id": pool.id, "kind": kind, "code": c} for kind, codes in (("km", kms), ("sscc", boxes)) for c in codes],
                ["pool_id", "kind", "code"])
            projects = [Project(name=name, product_name=product, series=row.series.strip(),
                total_boxes=row.total_boxes, per_box=body.per_box, has_loose=row.has_loose,
                loose_qty=row.loose_qty, shared_pool_id=pool.id, open_km_pool=False,
                open_box_pool=False, mode="aggregation", status="active", created_by=u.id)
                for row in body.series_plans]
            sess.add_all(projects); sess.flush()
    except IntegrityError as exc:
        raise HTTPException(409, "Loyiha yaratilmadi: shu nom bilan loyiha mavjud bo'lishi mumkin. Ro'yxatni yangilang") from exc
    return projects
