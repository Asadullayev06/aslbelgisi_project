"""Certificate-lab acts and the KM codes delivered with them."""
from __future__ import annotations

import io
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import Response
from openpyxl import Workbook
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from ..auth import current_user, require_admin
from ..db import get_session
from ..models import CertificationCode, CertificationProject, CertificationSeries, User
from ..services.codes import parse_km_file, parse_pool_text

router = APIRouter(prefix="/api/certification", tags=["certification"])
MAX_ACT_BYTES = 25 * 1024 * 1024


class ProjectIn(BaseModel):
    product_name: str = Field(min_length=1)


class SeriesIn(BaseModel):
    series: str = Field(min_length=1)
    codes_text: str = ""


def _project(sess: Session, project_id: int) -> CertificationProject:
    p = sess.get(CertificationProject, project_id)
    if p is None:
        raise HTTPException(404, "sertifikat loyihasi topilmadi")
    return p


def _codes(sess: Session, series_id: int, raw_codes: list[str]) -> tuple[int, int]:
    accepted, duplicates = 0, 0
    for code in raw_codes:
        stmt = (
            pg_insert(CertificationCode)
            .values(series_id=series_id, code=code, raw=code)
            .on_conflict_do_nothing(index_elements=["series_id", "code"])
            .returning(CertificationCode.id)
        )
        if sess.execute(stmt).scalar_one_or_none() is None:
            duplicates += 1
        else:
            accepted += 1
    return accepted, duplicates


@router.get("/projects")
def list_projects(sess: Session = Depends(get_session), _u: User = Depends(current_user)):
    projects = sess.execute(
        select(CertificationProject).order_by(CertificationProject.created_at.desc(), CertificationProject.id.desc())
    ).scalars().all()
    out = []
    for p in projects:
        series = sess.execute(
            select(CertificationSeries.id, CertificationSeries.series,
                   func.count(CertificationCode.id))
            .join(CertificationCode, CertificationCode.series_id == CertificationSeries.id, isouter=True)
            .where(CertificationSeries.project_id == p.id)
            .group_by(CertificationSeries.id)
            .order_by(CertificationSeries.series)
        ).all()
        out.append({"id": p.id, "product_name": p.product_name,
                    "act_filename": p.act_filename, "created_at": p.created_at,
                    "series": [{"id": sid, "series": name, "code_count": int(count)}
                               for sid, name, count in series]})
    return out


@router.post("/projects", status_code=201)
def create_project(body: ProjectIn, sess: Session = Depends(get_session), u: User = Depends(require_admin)):
    p = CertificationProject(product_name=body.product_name.strip(), created_by=u.id)
    sess.add(p)
    sess.flush()
    return {"id": p.id, "product_name": p.product_name, "series": []}


@router.post("/projects/{project_id}/act")
async def upload_act(project_id: int, file: UploadFile = File(...),
                     sess: Session = Depends(get_session), _u: User = Depends(current_user)):
    p = _project(sess, project_id)
    data = await file.read()
    if len(data) > MAX_ACT_BYTES:
        raise HTTPException(413, "akt fayli 25 MB dan katta bo'lmasin")
    p.act_filename = file.filename or "akt"
    p.act_content_type = file.content_type or "application/octet-stream"
    p.act_data = data
    sess.flush()
    return {"ok": True, "filename": p.act_filename, "size": len(data)}


@router.get("/projects/{project_id}/act")
def download_act(project_id: int, sess: Session = Depends(get_session), _u: User = Depends(current_user)):
    p = _project(sess, project_id)
    if not p.act_data:
        raise HTTPException(404, "akt yuklanmagan")
    return Response(p.act_data, media_type=p.act_content_type,
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(p.act_filename)}"})


@router.post("/projects/{project_id}/series", status_code=201)
def create_series(project_id: int, body: SeriesIn, sess: Session = Depends(get_session), _u: User = Depends(current_user)):
    _project(sess, project_id)
    name = body.series.strip()
    existing = sess.execute(select(CertificationSeries).where(
        CertificationSeries.project_id == project_id, CertificationSeries.series == name
    )).scalar_one_or_none()
    if existing:
        raise HTTPException(409, "bu seriya allaqachon mavjud")
    s = CertificationSeries(project_id=project_id, series=name)
    sess.add(s)
    sess.flush()
    accepted, duplicates = _codes(sess, s.id, parse_pool_text(body.codes_text)[0]) if body.codes_text.strip() else (0, 0)
    return {"id": s.id, "series": s.series, "accepted": accepted, "duplicates": duplicates}


@router.post("/series/{series_id}/upload")
async def upload_codes(series_id: int, file: UploadFile = File(...),
                       sess: Session = Depends(get_session), _u: User = Depends(current_user)):
    s = sess.get(CertificationSeries, series_id)
    if s is None:
        raise HTTPException(404, "seriya topilmadi")
    data = await file.read()
    if len(data) > MAX_ACT_BYTES:
        raise HTTPException(413, "kodlar fayli 25 MB dan katta bo'lmasin")
    codes, warnings = parse_km_file(file.filename or "codes.txt", data)
    accepted, duplicates = _codes(sess, series_id, codes)
    return {"ok": True, "accepted": accepted, "duplicates": duplicates,
            "invalid": len(warnings), "warnings": warnings[:20]}


@router.get("/series/{series_id}/export")
def export_codes(series_id: int, sess: Session = Depends(get_session), _u: User = Depends(current_user)):
    s = sess.get(CertificationSeries, series_id)
    if s is None:
        raise HTTPException(404, "seriya topilmadi")
    rows = sess.execute(select(CertificationCode.code).where(
        CertificationCode.series_id == series_id).order_by(CertificationCode.id)).scalars().all()
    wb = Workbook()
    ws = wb.active
    ws.title = "MK kodlar"
    ws.append(["KM kodi"])
    ws.column_dimensions["A"].number_format = "@"
    for code in rows:
        ws.append([str(code)])
        ws.cell(ws.max_row, 1).number_format = "@"
    buf = io.BytesIO(); wb.save(buf)
    return Response(buf.getvalue(), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(s.series)}.xlsx"})
