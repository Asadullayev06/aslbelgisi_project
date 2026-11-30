"""Scanning operations — atomic SQL, shape matches plan.md §4.

Every operation is safe under concurrent operators because the DB does the
work. For v1 there is only one user, but keeping the shape means the
multi-user upgrade is just wiring, not re-architecting.

All return values are dicts with:
    {"level": "hit" | "err" | "warn", "message": <uzbek str>, ...extras}
API layer forwards them as-is.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Optional

from sqlalchemy import and_, delete, func, insert, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..models import (
    AslOwnershipCheck, Box, BoxPool, KmPool, OpenBox, Project, ScanEvent, User,
)
from .codes import canonical_km, classify_scan, normalize_sscc
from . import asl_stock

# Bound the work in one transaction. The client sends whatever has piled up in
# its queue; anything past this is simply handled by the next request.
MAX_BATCH = 200


# ── result helpers ──────────────────────────────────────────
def _hit(msg: str, **extra) -> dict:  return {"level": "hit",  "message": msg, **extra}
def _err(msg: str, **extra) -> dict:  return {"level": "err",  "message": msg, **extra}
def _warn(msg: str, **extra) -> dict: return {"level": "warn", "message": msg, **extra}


# ── open-box helpers ────────────────────────────────────────
def _get_or_create_open_box(sess: Session, project_id: int, user_id: int,
                            lock: bool = False) -> OpenBox:
    """Get the operator's open box, creating it atomically if absent.

    RACE THIS FIXES: the old read-then-INSERT lost scans. Right after a box
    closed (the open_boxes row is deleted) two fast scans would both find
    nothing and both INSERT, one hit uq_open_boxes_project_user, the request
    500'd, and that barcode was silently gone. ON CONFLICT DO NOTHING makes
    the create idempotent.

    With `lock=True` the row is taken FOR UPDATE so the capacity check and the
    KM claim in _claim_km_run are one atomic step — two guns firing into the same
    box can no longer both read the same count.
    """
    sess.execute(
        pg_insert(OpenBox)
        .values(project_id=project_id, user_id=user_id, is_loose=False)
        .on_conflict_do_nothing(index_elements=["project_id", "user_id"])
    )
    q = (select(OpenBox)
         .where(OpenBox.project_id == project_id, OpenBox.user_id == user_id)
         .execution_options(populate_existing=True))   # never trust the identity map
    if lock:
        q = q.with_for_update()
    ob = sess.execute(q).scalar_one_or_none()
    if ob is None:
        # Concurrent delete between our insert and select — try once more.
        sess.execute(
            pg_insert(OpenBox)
            .values(project_id=project_id, user_id=user_id, is_loose=False)
            .on_conflict_do_nothing(index_elements=["project_id", "user_id"])
        )
        ob = sess.execute(q).scalar_one()
    return ob


def _open_box_count(sess: Session, open_box_id: int) -> int:
    return int(sess.execute(
        select(func.count(KmPool.id)).where(KmPool.open_box_id == open_box_id)
    ).scalar_one())


def _has_km_pool(sess: Session, project_id: int) -> bool:
    """True when the admin pre-uploaded a KM manifest for this project.

    An "open" (no-manifest) project accepts any KM the scanner reads — the
    code is auto-registered as we go, so the ordinary claim/dedupe path
    still fires but we never reject a code just for being 'not in list'.
    Duplicates are still refused.
    """
    return sess.execute(
        select(KmPool.id).where(KmPool.project_id == project_id).limit(1)
    ).scalar_one_or_none() is not None


def _has_box_pool(sess: Session, project_id: int) -> bool:
    """True when the admin pre-uploaded an SSCC manifest for this project.

    An "open" SSCC pool means any SSCC closes the box, as long as it isn't
    already the label of another closed box in this project.
    """
    return sess.execute(
        select(BoxPool.id).where(BoxPool.project_id == project_id).limit(1)
    ).scalar_one_or_none() is not None


def _effective_capacity(project: Project, open_box: OpenBox) -> int:
    return project.loose_qty if open_box.is_loose else project.per_box


def _plan_full_boxes(project: Project) -> int:
    return project.total_boxes - (1 if project.has_loose else 0)


# ═════════════════════════════════════════════════════════════
# KM scan
# ═════════════════════════════════════════════════════════════
def scan_code(sess: Session, project_id: int, user_id: int, raw: str,
              attempt: int = 1) -> dict:
    """Single-code scan. Thin wrapper over scan_batch so there is exactly one
    implementation of the accept/reject rules — two copies would drift."""
    return scan_batch(sess, project_id, user_id, [raw], attempt=attempt)[0]


def _scan_sscc(sess: Session, project_id: int, user_id: int, sscc: str,
               box_open: bool = False) -> dict:
    """Close the operator's open box using this SSCC. Serialized on project row.

    `box_open=True` means the admin didn't upload an SSCC manifest at
    project creation — any SSCC is accepted (subject to the usual "not
    already used as a Box in this project" collision check).
    """
    project = sess.execute(
        select(Project).where(Project.id == project_id).with_for_update()
    ).scalar_one_or_none()
    if not project or project.status != "active":
        return _err("loyiha faol emas")

    # Lock order is always projects → open_boxes (see scan_batch), so a KM scan
    # and a box-close racing each other can't deadlock.
    ob = sess.execute(
        select(OpenBox)
        .where(OpenBox.project_id == project_id, OpenBox.user_id == user_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if ob is None:
        return _err("quti bo'sh - avval KM larni skanerlang")

    n = _open_box_count(sess, ob.id)
    if n == 0:
        return _err("quti bo'sh - avval KM larni skanerlang")

    cap = _effective_capacity(project, ob)
    if n < cap:
        return _err(f"quti hali to'lmagan ({n}/{cap}). KM skanerlashda davom eting.")

    # OPEN pool: auto-register the SSCC as pending before we try to claim
    # it. If a Box row already exists for this SSCC, the Box uniqueness
    # index (uq_boxes_project_sscc) catches the duplicate below.
    if box_open:
        sess.execute(
            pg_insert(BoxPool)
            .values(project_id=project_id, sscc=sscc, status="pending")
            .on_conflict_do_nothing(index_elements=["project_id", "sscc"])
        )

    # Plan-limit checks — held by FOR UPDATE on project.
    full_closed = int(sess.execute(
        select(func.count(Box.id)).where(Box.project_id == project_id,
                                         Box.is_loose == False)  # noqa: E712
    ).scalar_one())
    loose_closed = int(sess.execute(
        select(func.count(Box.id)).where(Box.project_id == project_id,
                                         Box.is_loose == True)   # noqa: E712
    ).scalar_one())

    if ob.is_loose and loose_closed >= 1:
        return _err("loose quti allaqachon yopilgan")
    if (not ob.is_loose) and full_closed >= _plan_full_boxes(project):
        return _err(f"rejadagi to'liq qutilar soni ({_plan_full_boxes(project)}) "
                    "to'ldi - loose rejimga o'ting yoki finalize qiling")


    # Claim SSCC atomically.
    got = sess.execute(
        update(BoxPool)
        .where(BoxPool.project_id == project_id,
               BoxPool.sscc == sscc,
               BoxPool.status == "pending")
        .values(status="used", used_by=user_id,
                used_at=datetime.now(timezone.utc))
        .returning(BoxPool.id)
    ).scalar_one_or_none()

    if got is None:
        exists = sess.execute(
            select(BoxPool.status).where(BoxPool.project_id == project_id,
                                         BoxPool.sscc == sscc)
        ).scalar_one_or_none()
        if exists is None:
            return _err(f"quti kodi ro'yxatda yo'q: {sscc}. "
                        "Uni Sozlash bosqichida yuklang.")
        return _err(f"bu quti kodi allaqachon ishlatilgan: {sscc}")

    # Commit the box. SAVEPOINT, not a plain try/except: this runs inside a
    # batch, and a bare sess.rollback() here would throw away every KM claimed
    # earlier in the same request.
    try:
        with sess.begin_nested():
            box = Box(
                project_id=project_id, sscc=sscc, capacity=cap,
                is_loose=ob.is_loose, closed_by=user_id,
            )
            sess.add(box)
            sess.flush()
    except IntegrityError:
        sess.execute(update(BoxPool).where(BoxPool.id == got).values(
            status="pending", used_by=None, used_at=None))
        # Race for the loose slot: ux_boxes_one_loose caught it.
        return _err("loose quti allaqachon yopilgan")

    sess.execute(
        update(KmPool)
        .where(KmPool.open_box_id == ob.id)
        .values(status="aggregated", box_id=box.id, open_box_id=None)
    )
    sess.delete(ob)
    # Make the delete visible now — a batch may open a fresh box straight after
    # this, and an unflushed delete would hand back the stale row.
    sess.flush()

    tag = "LOOSE " if box.is_loose else ""
    return _hit(f"{tag}quti yopildi - {sscc}  ·  {n} ta kod",
                closed_box_id=box.id, sscc=sscc, is_loose=box.is_loose,
                codes_in_box=n, kind="sscc")


# ═════════════════════════════════════════════════════════════
# Batched scanning
# ═════════════════════════════════════════════════════════════
# Why this exists: a round-trip to Neon costs ~80ms, and the per-code path
# needed roughly eight of them, so one barcode took over half a second and a
# fast operator outran the system badly. A whole burst now travels in one
# request and resolves in ~4 statements regardless of how many codes it holds.

def _record_events(sess: Session, project_id: int, user_id: int,
                   rows: list[tuple[str, str, str, str]]) -> None:
    """Bulk-append to the audit log: (raw, km, level, reason)."""
    if not rows:
        return
    sess.execute(
        insert(ScanEvent),
        [{"project_id": project_id, "user_id": user_id, "raw_code": raw[:400],
          "km_code": km[:400], "level": level, "reason": reason[:500]}
         for (raw, km, level, reason) in rows],
    )


def _claim_km_run(sess: Session, project: Project, user_id: int, ob: OpenBox,
                  run: list[tuple[int, str, str]], results: list[Optional[dict]],
                  attempt: int, km_open: bool = False) -> None:
    """Claim a consecutive run of KM codes for one open box.

    `run` is [(result_index, raw, canonical_km)] in scan order. Fills
    `results` in place. Costs one UPDATE plus, only if something failed, one
    diagnostic SELECT — instead of two statements per code.

    `km_open=True` — the project has NO uploaded KM manifest. Before the
    UPDATE we bulk-INSERT a pending row for every code the pool doesn't
    already know about (ON CONFLICT DO NOTHING preserves any existing
    status). The rest of the flow is unchanged: the same UPDATE claims
    them, and the diagnostic query still names 'already claimed / in
    another box / this box' correctly, so duplicate protection is intact.
    """
    cap   = _effective_capacity(project, ob)
    count = _open_box_count(sess, ob.id)
    if project.shared_pool_id:
        # A finished series must not reserve another series' remaining codes.
        used = sess.scalar(select(func.count(KmPool.id)).where(
            KmPool.project_id == project.id, KmPool.status.in_(("claimed", "aggregated")))) or 0
        cap = min(cap, count + max(0, project.planned_km - used))

    # In-burst duplicates: the same code twice in one batch is a double scan,
    # and only the first can be claimed.
    seen: set[str] = set()
    todo: list[tuple[int, str, str]] = []
    for idx, raw, km in run:
        if km in seen:
            results[idx] = _err(f"joriy qutingizda takroriy: {km}", kind="km", code=km)
        else:
            seen.add(km)
            todo.append((idx, raw, km))

    # OPEN pool: auto-register any scanned code that isn't yet in km_pool.
    # Existing rows (of any status) are left as-is so the diagnostic below
    # still correctly rejects duplicates that are aggregated or claimed by
    # another operator.
    if km_open and todo:
        sess.execute(
            pg_insert(KmPool)
            .values([{"project_id": project.id, "km_code": km, "series": "",
                      "status": "pending"} for (_, _, km) in todo])
            .on_conflict_do_nothing(
                index_elements=["project_id", "km_code", "series"])
        )

    failed: list[tuple[int, str, str]] = []
    pos = 0
    while pos < len(todo):
        room = cap - count
        if room <= 0:
            break
        chunk = todo[pos:pos + room]
        claimed = {c for (c,) in sess.execute(
            update(KmPool)
            .where(KmPool.project_id == project.id,
                   KmPool.km_code.in_([km for (_, _, km) in chunk]),
                   KmPool.status == "pending")
            .values(status="claimed", claimed_by=user_id,
                    claimed_at=datetime.now(timezone.utc), open_box_id=ob.id)
            .returning(KmPool.km_code)
        )}
        # Report in scan order so the running count reads correctly.
        for idx, raw, km in chunk:
            if km in claimed:
                count += 1
                results[idx] = _hit(f"qabul qilindi ({count}/{cap})  ·  {km}",
                                    current=count, capacity=cap, kind="km", code=km)
            else:
                failed.append((idx, raw, km))
        pos += len(chunk)
        if not claimed:
            break        # nothing in this chunk was claimable; stop retrying

    # Codes we never got room for. They still go through diagnosis below: a
    # code that is already sitting in this box is a duplicate (or a retry of
    # one that landed), and calling that "box full" would send the operator
    # off to rescan something the system already has.
    failed.extend(todo[pos:])

    if not failed:
        return

    # One diagnostic query explains every failure in the run.
    info = {km: (status, claimed_by, open_box_id, uname, sscc) for
            (km, status, claimed_by, open_box_id, uname, sscc) in sess.execute(
        select(KmPool.km_code, KmPool.status, KmPool.claimed_by,
               KmPool.open_box_id, User.username, Box.sscc)
        .select_from(KmPool)
        .join(User, User.id == KmPool.claimed_by, isouter=True)
        .join(Box,  Box.id  == KmPool.box_id,     isouter=True)
        .where(KmPool.project_id == project.id,
               KmPool.km_code.in_([km for (_, _, km) in failed]))
    )}
    for idx, raw, km in failed:
        row = info.get(km)
        if row is None:
            results[idx] = _err(f"ro'yxatda yo'q kod: {km}", kind="km", code=km)
            continue
        status, claimed_by, open_box_id, uname, sscc = row
        if status == "pending":
            # Only reachable when the box had no room left for it.
            results[idx] = _err(
                f"quti to'ldi ({count}/{cap}). Quti barkodini skanerlang.",
                box_full=True, current=count, capacity=cap, kind="km", code=km)
        elif status == "aggregated":
            tail = f" ({sscc})" if sscc else ""
            results[idx] = _err(f"boshqa qutida ishlatilgan{tail}: {km}",
                                kind="km", code=km)
        elif claimed_by == user_id:
            if attempt > 1 and open_box_id == ob.id:
                # Our own earlier delivery did land; the reply was lost.
                results[idx] = _hit(f"qabul qilindi ({count}/{cap})  ·  {km}",
                                    current=count, capacity=cap,
                                    kind="km", code=km, deduped=True)
            else:
                results[idx] = _err(f"joriy qutingizda takroriy: {km}",
                                    kind="km", code=km)
        else:
            who = uname or f"user#{claimed_by}"
            results[idx] = _err(f"⚠ {who} hozir skanerladi: {km}", kind="km", code=km)


def scan_batch(sess: Session, project_id: int, user_id: int,
               raws: list[str], attempt: int = 1) -> list[dict]:
    """Process a burst of scans in order, in one transaction.

    Order is preserved exactly as the operator scanned, so a box-closing SSCC
    still applies to the KMs that came before it and not to the ones after.
    """
    raws = raws[:MAX_BATCH]
    results: list[Optional[dict]] = [None] * len(raws)

    project = sess.get(Project, project_id)
    if not project or project.status != "active":
        out = [_err("loyiha faol emas") for _ in raws]
        _record_events(sess, project_id, user_id,
                       [(r, "", "err", "loyiha faol emas") for r in raws])
        return out

    if project.shared_pool_id:
        from .shared_pools import lock_pool
        lock_pool(sess, project.shared_pool_id)
        # Re-read after waiting for another series/operator to commit.
        sess.refresh(project)
        if project.status != "active":
            return [_err("loyiha faol emas") for _ in raws]

    # Classify everything up front, then walk it as runs of KM separated by
    # SSCCs. Each run is claimed in bulk; each SSCC closes the box.
    parsed: list[tuple[int, str, str, str]] = []      # (idx, kind, raw, code)
    for i, raw in enumerate(raws):
        kind = classify_scan(raw)
        if kind == "km":
            parsed.append((i, "km", raw, canonical_km(raw)))
        elif kind == "sscc":
            try:
                parsed.append((i, "sscc", raw, normalize_sscc(raw)))
            except ValueError as e:
                results[i] = _err(str(e))
        else:
            results[i] = _err(f"tanib bo'lmadigan skaner: {raw[:40]}")

    if project.shared_pool_id:
        from .shared_pools import prepare_scans
        parsed = prepare_scans(sess, project, parsed, results)

    is_inventory = (project.mode == "inventory")

    # Inventory ASL-gate: resolve ownership for every KM in the batch BEFORE
    # taking the open-box lock, so the (possibly multi-second, rate-limited)
    # ASL network call never blocks the DB row lock. Produces:
    #   verdict_map:  canonical -> 'owned' | 'forbidden' | 'missing' | 'error'
    #   from_cache:   canonicals that were already decided in a prior scan
    verdict_map: dict[str, str] = {}
    from_cache: set[str] = set()
    if is_inventory and getattr(project, "asl_check_enabled", False):
        verdict_map, from_cache = _resolve_ownership(sess, project, parsed)

    ob = _get_or_create_open_box(sess, project_id, user_id, lock=True)

    # For aggregation projects, admin can now create the loyiha without
    # pre-uploading the KM list, the SSCC list, or either. The flags are
    # set ONCE at create time — reading them here instead of counting rows
    # so that codes auto-registered by earlier scans don't flip the pool
    # back to strict mode.
    km_open  = (not is_inventory) and bool(getattr(project, "open_km_pool", False))
    box_open = (not is_inventory) and bool(getattr(project, "open_box_pool", False))

    run: list[tuple[int, str, str]] = []
    for idx, kind, raw, code in parsed:
        if kind == "km":
            run.append((idx, raw, code))
            continue
        if run:
            if is_inventory:
                _inv_claim_run(sess, project, user_id, ob, run, results, attempt,
                               verdict_map=verdict_map, from_cache=from_cache)
            else:
                _claim_km_run(sess, project, user_id, ob, run, results, attempt,
                              km_open=km_open)
            run = []
        if is_inventory:
            results[idx] = _inv_scan_sscc(sess, project_id, user_id, code)
        else:
            results[idx] = _scan_sscc(sess, project_id, user_id, code,
                                      box_open=box_open)
        # The box was consumed (or the close failed); either way re-resolve it
        # before any further KMs are claimed.
        ob = _get_or_create_open_box(sess, project_id, user_id, lock=True)
    if run:
        if is_inventory:
            _inv_claim_run(sess, project, user_id, ob, run, results, attempt,
                           verdict_map=verdict_map, from_cache=from_cache)
        else:
            _claim_km_run(sess, project, user_id, ob, run, results, attempt,
                          km_open=km_open)

    final = [r if r is not None else _err("qayta ishlanmadi") for r in results]
    _record_events(sess, project_id, user_id, [
        (raws[i], (res.get("code") or ""), res["level"], res["message"])
        for i, res in enumerate(final)
    ])
    return final


# ═════════════════════════════════════════════════════════════
# Inventory-mode scanning
# ═════════════════════════════════════════════════════════════
# Different rules from aggregation:
#   * No capacity, no plan — scan freely until the operator scans an SSCC.
#   * Any SSCC closes the box; no pre-uploaded BoxPool needed.
#   * Codes NOT in any uploaded series get accepted anyway, marked as
#     'extra' by inserting a km_pool row with series=''.
#   * Decision (c): if a code appears in multiple series, ALL its planned
#     rows are marked matched, so the box view can list every series.

_INV_EXTRA_SERIES = ""    # sentinel for extras (project.series="" too)


def _inv_extra_key(km: str) -> str:
    return km    # kept as its own helper so grep is easy to reason about


def _resolve_ownership(sess: Session, project: Project,
                       parsed: list[tuple[int, str, str, str]]
                       ) -> tuple[dict[str, str], set[str]]:
    """Return (verdict_map, from_cache) for every KM canonical in the batch.

    verdict_map: canonical -> 'owned'|'forbidden'|'missing'|'error'
    from_cache:  canonicals whose verdict was already stored from a prior scan

    Cached decisive verdicts are reused (so a re-scan is answered locally and
    we stay under ASL's 100/min cap); only unseen codes hit ASL. A technical
    failure yields 'error' for the affected codes and is NOT cached.
    """
    # ASL owner-check must be sent the 31-char CANONICAL identity, NOT the raw
    # scanned string. A physical DataMatrix scan carries the AI-91/92 crypto
    # tail (e.g. "...F7E8qqZYnDqB0 91UZF0 92<sig>"), and owner-check returns
    # such a code as `missing` — it only matches on the bare sGTIN. Verified
    # live 2026-09-08: full raw -> missing; 31-char canonical -> owned/forbidden.
    canons = list(dict.fromkeys(
        code for _idx, kind, _raw, code in parsed if kind == "km"))
    if not canons:
        return {}, set()
    verdict_map: dict[str, str] = {}
    from_cache: set[str] = set()

    cached = sess.execute(
        select(AslOwnershipCheck.km_code, AslOwnershipCheck.verdict)
        .where(AslOwnershipCheck.project_id == project.id,
               AslOwnershipCheck.km_code.in_(canons))
    ).all()
    for km_code, verdict in cached:
        verdict_map[km_code] = verdict
        from_cache.add(km_code)

    todo = [c for c in canons if c not in verdict_map]
    if not todo:
        return verdict_map, from_cache

    res = asl_stock.owner_check(
        project.asl_check_api_key, project.asl_check_inn, todo,
    )
    if not res.get("ok"):
        # Technical failure — mark unresolved, do NOT cache.
        for c in todo:
            verdict_map[c] = "error"
        return verdict_map, from_cache

    owned, forbidden, missing = res["owned"], res["forbidden"], res["missing"]
    to_store: list[dict] = []
    for c in todo:
        if c in owned:
            v = "owned"
        elif c in forbidden:
            v = "forbidden"
        elif c in missing:
            v = "missing"
        else:
            # ASL returned OK but said nothing about this code — treat as
            # unresolved (retry next scan), don't guess and don't cache.
            verdict_map[c] = "error"
            continue
        verdict_map[c] = v
        to_store.append({"project_id": project.id, "km_code": c, "verdict": v})

    if to_store:
        sess.execute(
            pg_insert(AslOwnershipCheck)
            .values(to_store)
            .on_conflict_do_nothing(index_elements=["project_id", "km_code"])
        )
    return verdict_map, from_cache


def _inv_claim_run(sess: Session, project: Project, user_id: int, ob: OpenBox,
                   run: list[tuple[int, str, str]],
                   results: list[Optional[dict]], attempt: int,
                   verdict_map: Optional[dict[str, str]] = None,
                   from_cache: Optional[set[str]] = None) -> None:
    """Match a KM run against the manifest, insert extras where needed.

    Same in-batch dedupe as aggregation: the same code twice in one batch is
    a double scan and only the first is accepted.
    """
    verdict_map = verdict_map or {}
    from_cache = from_cache or set()

    # In-burst dedupe.
    seen: set[str] = set()
    todo: list[tuple[int, str, str]] = []
    for idx, raw, km in run:
        if km in seen:
            results[idx] = _err(f"joriy qutingizda takroriy: {km}",
                                kind="km", code=km)
        else:
            seen.add(km)
            todo.append((idx, raw, km))
    if not todo:
        return

    # ASL ownership gate. Like the manifest flow (see Moveril), EVERY code is
    # accepted into the box and then LABELLED: OWNED -> matched (moslik),
    # forbidden/missing -> extra (ekstra). Only a TECHNICAL failure is held
    # back — we can't classify a code we couldn't reach ASL for, so it's
    # flagged distinctly (a connection problem, NOT a foreign code) and left
    # for a re-scan; it is never accepted or cached.
    if verdict_map:
        kept: list[tuple[int, str, str]] = []
        for idx, raw, km in todo:
            if verdict_map.get(km, "error") == "error":
                results[idx] = _err(
                    f"TEXNIK XATO — ASL bilan bog'lanib bo'lmadi, qayta skanerlang: {km}",
                    kind="km", code=km, asl_tech_error=True)
            else:
                kept.append((idx, raw, km))   # owned / forbidden / missing
        todo = kept
        if not todo:
            return

    codes = [km for (_, _, km) in todo]

    # Everything currently known about these codes in this project — planned
    # rows (any series) plus previously-scanned rows (matched or extra).
    rows = list(sess.execute(
        select(KmPool.km_code, KmPool.series, KmPool.status,
               KmPool.claimed_by, KmPool.open_box_id, Box.sscc)
        .join(Box, Box.id == KmPool.box_id, isouter=True)
        .where(KmPool.project_id == project.id, KmPool.km_code.in_(codes))
    ))
    # Group by code so the per-code decision has all its history at hand.
    by_code: dict[str, list] = {}
    for r in rows:
        by_code.setdefault(r.km_code, []).append(r)

    now = datetime.now(timezone.utc)
    count_before = _open_box_count(sess, ob.id)
    step = 0
    for idx, raw, km in todo:
        info = by_code.get(km, [])
        planned = [r for r in info if r.status == "pending"]
        claimed_here = [r for r in info
                        if r.status == "claimed" and r.open_box_id == ob.id]
        claimed_other = [r for r in info
                         if r.status == "claimed" and r.open_box_id != ob.id]
        aggregated = [r for r in info if r.status == "aggregated"]

        # Retry idempotency — the earlier delivery reached the DB.
        if attempt > 1 and claimed_here:
            step += 1
            n = count_before + step
            results[idx] = _hit(f"qabul qilindi ({n})  ·  {km}",
                                current=n, kind="km", code=km,
                                matched_series=sorted(r.series for r in claimed_here
                                                      if r.series) or [],
                                deduped=True)
            continue

        # Already in this or another box — reject as duplicate.
        if aggregated:
            tail = f" ({aggregated[0].sscc})" if aggregated[0].sscc else ""
            results[idx] = _err(f"boshqa qutida ishlatilgan{tail}: {km}",
                                kind="km", code=km, duplicate=True)
            continue
        if claimed_here:
            # Same code twice in this box (not covered by in-burst seen set —
            # this is a scan across batches).
            results[idx] = _err(f"joriy qutingizda takroriy: {km}",
                                kind="km", code=km, duplicate=True)
            continue
        if claimed_other:
            results[idx] = _err(
                f"boshqa quti to'ldirilmoqda — {km}", kind="km", code=km,
                duplicate=True)
            continue

        # Accepted. Mark every planned series matched (decision c). If none
        # were planned, this is an "extra": insert a new row with series=''.
        matched_series: list[str] = []
        if planned:
            sess.execute(
                update(KmPool)
                .where(KmPool.project_id == project.id,
                       KmPool.km_code == km,
                       KmPool.status == "pending")
                .values(status="claimed", claimed_by=user_id,
                        claimed_at=now, open_box_id=ob.id)
            )
            matched_series = sorted({r.series for r in planned if r.series})
        else:
            # Extra: no manifest match. Store as an unplanned claimed row so
            # it flows through the box-close path exactly like a real match.
            sess.execute(
                pg_insert(KmPool).values(
                    project_id=project.id, km_code=km, series=_INV_EXTRA_SERIES,
                    status="claimed", claimed_by=user_id, claimed_at=now,
                    open_box_id=ob.id,
                ).on_conflict_do_nothing(
                    index_elements=["project_id", "km_code", "series"])
            )

        step += 1
        n = count_before + step
        if matched_series:
            joined = ", ".join(matched_series)
            results[idx] = _hit(
                f"qabul qilindi ({n}) · seriya: {joined} · {km}",
                current=n, kind="km", code=km,
                matched_series=matched_series)
        elif verdict_map:
            # ASL-gate mode: classify by the ASL verdict.
            if verdict_map.get(km) == "owned":
                results[idx] = _hit(
                    f"qabul qilindi ({n}) · ASL tasdiqladi · {km}",
                    current=n, kind="km", code=km, matched_series=[])
            else:
                # forbidden / missing — accepted but flagged as extra, so the
                # box view shows it under "kompaniyaga tegishli emas".
                results[idx] = _warn(
                    f"RO'YXATDA YO'Q (kompaniyaga tegishli emas) — qabul qilindi ({n}) · {km}",
                    current=n, kind="km", code=km, extra=True, matched_series=[])
        else:
            # Not in the manifest — still accepted (this is what the operator
            # is here to discover), but flagged prominently so the UI can pop
            # the big red banner.
            results[idx] = _warn(
                f"RO'YXATDA YO'Q — qabul qilindi ({n}) · {km}",
                current=n, kind="km", code=km, extra=True,
                matched_series=[])


def _inv_scan_sscc(sess: Session, project_id: int, user_id: int, sscc: str
                   ) -> dict:
    """Close the inventory box under any SSCC. No BoxPool lookup."""
    project = sess.execute(
        select(Project).where(Project.id == project_id).with_for_update()
    ).scalar_one_or_none()
    if not project or project.status != "active":
        return _err("loyiha faol emas")

    ob = sess.execute(
        select(OpenBox)
        .where(OpenBox.project_id == project_id, OpenBox.user_id == user_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if ob is None:
        return _err("quti bo'sh - avval KM larni skanerlang")

    # Physical scan count = distinct km_codes, not rows. A shared code (in
    # multiple series) occupies multiple rows in one physical box; the
    # operator only scanned it once.
    n = int(sess.execute(
        select(func.count(func.distinct(KmPool.km_code)))
        .where(KmPool.open_box_id == ob.id)
    ).scalar_one())
    if n == 0:
        return _err("quti bo'sh - avval KM larni skanerlang")

    # SSCC must not already label another box in this project.
    exists = sess.execute(
        select(Box.id).where(Box.project_id == project_id, Box.sscc == sscc)
    ).scalar_one_or_none()
    if exists is not None:
        return _err(f"bu quti kodi allaqachon ishlatilgan: {sscc}")

    # Inventory boxes have no capacity — record n (distinct codes) so the UI
    # reads back consistently.
    try:
        with sess.begin_nested():
            box = Box(
                project_id=project_id, sscc=sscc, capacity=n,
                is_loose=False, closed_by=user_id,
            )
            sess.add(box)
            sess.flush()
    except IntegrityError:
        return _err(f"bu quti kodi allaqachon ishlatilgan: {sscc}")

    sess.execute(
        update(KmPool)
        .where(KmPool.open_box_id == ob.id)
        .values(status="aggregated", box_id=box.id, open_box_id=None)
    )
    sess.delete(ob)
    sess.flush()

    return _hit(f"quti yopildi - {sscc}  ·  {n} ta kod",
                closed_box_id=box.id, sscc=sscc, codes_in_box=n, kind="sscc")


# ═════════════════════════════════════════════════════════════
# undo / discard / loose toggle / delete box
# ═════════════════════════════════════════════════════════════
def undo_last(sess: Session, project_id: int, user_id: int) -> dict:
    shared_project = sess.get(Project, project_id)
    if shared_project and shared_project.shared_pool_id:
        from .shared_pools import lock_pool
        lock_pool(sess, shared_project.shared_pool_id)
        sess.refresh(shared_project)
        if shared_project.status != "active":
            return _err("loyiha faol emas")
    ob = sess.execute(
        select(OpenBox).where(OpenBox.project_id == project_id,
                              OpenBox.user_id == user_id)
    ).scalar_one_or_none()
    if ob is None:
        return _err("joriy quti bo'sh")

    project = sess.get(Project, project_id)
    is_inventory = project and project.mode == "inventory"

    last = sess.execute(
        select(KmPool).where(KmPool.open_box_id == ob.id, KmPool.status == "claimed")
        .order_by(KmPool.claimed_at.desc(), KmPool.id.desc()).limit(1)
    ).scalar_one_or_none()
    if last is None:
        return _err("o'chirish uchun kod yo'q")

    if not is_inventory:
        last.status = "pending"
        last.claimed_by = None
        last.claimed_at = None
        last.open_box_id = None
        return _hit(f"o'chirildi: {last.km_code}")

    # Inventory: one physical scan may span multiple manifest rows (decision
    # c). Revert every row for this (project, km_code) that we own here, and
    # delete extras since they don't belong in a pending pool.
    km = last.km_code
    sess.execute(
        update(KmPool)
        .where(KmPool.project_id == project_id,
               KmPool.km_code == km,
               KmPool.open_box_id == ob.id,
               KmPool.series != "")
        .values(status="pending", claimed_by=None, claimed_at=None,
                open_box_id=None)
    )
    sess.execute(
        delete(KmPool).where(
            KmPool.project_id == project_id,
            KmPool.km_code == km,
            KmPool.open_box_id == ob.id,
            KmPool.series == "",
        )
    )
    return _hit(f"o'chirildi: {km}")


def discard_open(sess: Session, project_id: int, user_id: int) -> dict:
    shared_project = sess.get(Project, project_id)
    if shared_project and shared_project.shared_pool_id:
        from .shared_pools import lock_pool
        lock_pool(sess, shared_project.shared_pool_id)
        sess.refresh(shared_project)
        if shared_project.status != "active":
            return _err("loyiha faol emas")
    ob = sess.execute(
        select(OpenBox).where(OpenBox.project_id == project_id,
                              OpenBox.user_id == user_id)
    ).scalar_one_or_none()
    if ob is None:
        return _hit("joriy quti bo'sh")

    project = sess.get(Project, project_id)
    is_inventory = project and project.mode == "inventory"

    if is_inventory:
        # Extras have no manifest to return to — drop them.
        sess.execute(
            delete(KmPool).where(
                KmPool.open_box_id == ob.id, KmPool.series == "",
            )
        )
    sess.execute(
        update(KmPool)
        .where(KmPool.open_box_id == ob.id, KmPool.status == "claimed")
        .values(status="pending", claimed_by=None, claimed_at=None, open_box_id=None)
    )
    sess.delete(ob)
    return _hit("joriy quti tozalandi, kodlar ro'yxatga qaytdi")


def set_loose_mode(sess: Session, project_id: int, user_id: int, on: bool) -> dict:
    shared_project = sess.get(Project, project_id)
    if shared_project and shared_project.shared_pool_id:
        from .shared_pools import lock_pool
        lock_pool(sess, shared_project.shared_pool_id)
        sess.refresh(shared_project)
        if shared_project.status != "active":
            return _err("loyiha faol emas")
    project = sess.get(Project, project_id)
    if project is None or not project.has_loose:
        return _err("bu loyihada loose paket yo'q")

    loose_already = sess.execute(
        select(func.count(Box.id)).where(Box.project_id == project_id,
                                         Box.is_loose == True)   # noqa: E712
    ).scalar_one()
    if on and loose_already:
        return _err("loose quti allaqachon yopilgan")

    ob = _get_or_create_open_box(sess, project_id, user_id, lock=True)
    if _open_box_count(sess, ob.id) > 0:
        return _err("avval joriy qutini yoping yoki tozalang")
    ob.is_loose = bool(on)
    return _hit(f"loose rejim {'yoqildi' if on else 'o' + chr(0x027B) + 'chirildi'}")


def remove_code_from_box(sess: Session, project_id: int, box_id: int,
                         km_code: str) -> dict:
    """Admin-only: pluck ONE code out of a closed box.

    * Aggregation: the row returns to pending in the pool (box empties by one).
    * Inventory extras (series='') have nowhere to return to — delete them.
    * Inventory manifest rows (series!='') return to pending like aggregation.

    Refuses if the project is already being sent / has been sent to ASL, so
    we can't retroactively rewrite what was reported. Atomic UPDATE guards
    against a race with any concurrent scan (aggregated rows are read-only
    to the scan path, so this is belt-and-braces).
    """
    shared_project = sess.get(Project, project_id)
    if shared_project and shared_project.shared_pool_id:
        from .shared_pools import lock_pool
        lock_pool(sess, shared_project.shared_pool_id)
        sess.refresh(shared_project)
        if shared_project.status != "active":
            return _err("loyiha faol emas")
    project = sess.get(Project, project_id)
    if project is None:
        return _err("loyiha topilmadi")
    if project.status in ("submitting", "submitted"):
        return _err("bu loyiha ASL ga yuborilgan — kodni olib bo'lmaydi")

    box = sess.get(Box, box_id)
    if box is None or box.project_id != project_id:
        return _err("quti topilmadi")

    canon = km_code.strip()
    if not canon:
        return _err("kod bo'sh")

    is_inventory = project and project.mode == "inventory"

    if is_inventory:
        # Extras (no manifest series) get deleted, manifest rows return to pool.
        sess.execute(
            delete(KmPool).where(
                KmPool.project_id == project_id,
                KmPool.box_id == box_id,
                KmPool.km_code == canon,
                KmPool.series == "",
            )
        )
        r = sess.execute(
            update(KmPool)
            .where(KmPool.project_id == project_id,
                   KmPool.box_id == box_id,
                   KmPool.km_code == canon,
                   KmPool.series != "")
            .values(status="pending", box_id=None, claimed_by=None,
                    claimed_at=None, open_box_id=None)
        )
        touched = r.rowcount or 0
    else:
        r = sess.execute(
            update(KmPool)
            .where(KmPool.project_id == project_id,
                   KmPool.box_id == box_id,
                   KmPool.km_code == canon)
            .values(status="pending", box_id=None, claimed_by=None,
                    claimed_at=None, open_box_id=None)
        )
        touched = r.rowcount or 0

    if touched == 0:
        # Nothing changed — either the code isn't in this box or the row was
        # already moved by another admin action.
        return _err("kod bu qutida topilmadi")
    return _hit(f"kod qutidan olindi: {canon}")


def delete_pending_pool_code(sess: Session, project_id: int,
                             km_code: str) -> dict:
    """Admin-only: purge a pending KM from the pool.

    A single atomic DELETE with WHERE status='pending' AND open_box_id IS NULL
    ensures we can't race a scanner who is claiming it at the same instant —
    if the scanner wins, our rowcount is 0 and we return a clear error.
    Never deletes an already-aggregated or in-progress row.
    """
    shared_project = sess.get(Project, project_id)
    if shared_project and shared_project.shared_pool_id:
        from .shared_pools import lock_pool
        lock_pool(sess, shared_project.shared_pool_id)
        sess.refresh(shared_project)
        if shared_project.status != "active":
            return _err("loyiha faol emas")
    project = sess.get(Project, project_id)
    if project is None:
        return _err("loyiha topilmadi")
    if project.status in ("submitting", "submitted"):
        return _err("bu loyiha ASL ga yuborilgan — kodni o'chirib bo'lmaydi")

    canon = km_code.strip()
    if not canon:
        return _err("kod bo'sh")

    r = sess.execute(
        delete(KmPool).where(
            KmPool.project_id == project_id,
            KmPool.km_code == canon,
            KmPool.status == "pending",
            KmPool.open_box_id.is_(None),
            KmPool.box_id.is_(None),
        )
    )
    if (r.rowcount or 0) == 0:
        return _err("kod topilmadi yoki hozirgina skanerlanmoqda")
    return _hit(f"kod ro'yxatdan o'chirildi: {canon}")


def delete_box(sess: Session, project_id: int, box_id: int) -> dict:
    shared_project = sess.get(Project, project_id)
    if shared_project and shared_project.shared_pool_id:
        from .shared_pools import lock_pool
        lock_pool(sess, shared_project.shared_pool_id)
        sess.refresh(shared_project)
        if shared_project.status != "active":
            return _err("loyiha faol emas")
    box = sess.get(Box, box_id)
    if box is None or box.project_id != project_id:
        return _err("quti topilmadi")

    project = sess.get(Project, project_id)
    is_inventory = project and project.mode == "inventory"

    if is_inventory:
        # Extras have no pool to return to.
        sess.execute(delete(KmPool).where(
            KmPool.box_id == box_id, KmPool.series == "",
        ))
    # KMs of that box → back to pending
    sess.execute(
        update(KmPool)
        .where(KmPool.box_id == box_id)
        .values(status="pending", box_id=None, claimed_by=None,
                claimed_at=None, open_box_id=None)
    )
    # SSCC → pending (aggregation only; inventory boxes have no BoxPool row).
    if not is_inventory:
        sess.execute(
            update(BoxPool)
            .where(BoxPool.project_id == project_id, BoxPool.sscc == box.sscc)
            .values(status="pending", used_by=None, used_at=None)
        )
    sess.delete(box)
    return _hit(f"quti bekor qilindi ({box.sscc})")
