"""ORM models — mirror plan.md §3 exactly so multi-user work slots in later."""
from __future__ import annotations

from datetime import datetime
from typing import Optional

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Text,
    LargeBinary,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .db import Base

# ── enums (as plain string constants; DB check-constraints enforce them) ──
KM_STATUSES     = ("pending", "claimed", "aggregated")
BOX_STATUSES    = ("pending", "used")
PROJECT_STATUS  = ("active", "submitting", "submitted", "archived")
PROJECT_MODES   = ("aggregation", "inventory", "reporting", "box_check")
USER_ROLES      = ("admin", "operator")


class User(Base):
    __tablename__ = "users"
    id:            Mapped[int]      = mapped_column(BigInteger, primary_key=True)
    username:      Mapped[str]      = mapped_column(Text, unique=True, nullable=False)
    password_hash: Mapped[str]      = mapped_column(Text, nullable=False, default="")
    role:          Mapped[str]      = mapped_column(Text, nullable=False, default="admin")
    is_active:     Mapped[bool]     = mapped_column(Boolean, nullable=False, default=True)
    created_at:    Mapped[datetime] = mapped_column(DateTime(timezone=True),
                                                    server_default=func.now(),
                                                    nullable=False)
    __table_args__ = (
        CheckConstraint(f"role IN {USER_ROLES!r}", name="ck_users_role"),
    )


class SharedPool(Base):
    __tablename__ = "shared_pools"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    product_name: Mapped[str] = mapped_column(Text, nullable=False)
    __table_args__ = (UniqueConstraint("name", "product_name", name="uq_shared_pool_name_product"),)


class SharedPoolCode(Base):
    __tablename__ = "shared_pool_codes"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    pool_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("shared_pools.id", ondelete="CASCADE"), nullable=False)
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    code: Mapped[str] = mapped_column(Text, nullable=False)
    __table_args__ = (
        UniqueConstraint("pool_id", "kind", "code", name="uq_shared_pool_code"),
        CheckConstraint("kind IN ('km', 'sscc')", name="ck_shared_pool_kind"),
    )


class Project(Base):
    __tablename__ = "projects"
    shared_pool_id: Mapped[Optional[int]] = mapped_column(BigInteger, ForeignKey("shared_pools.id", ondelete="RESTRICT"), nullable=True, index=True)
    id:                  Mapped[int]      = mapped_column(BigInteger, primary_key=True)
    name:                Mapped[str]      = mapped_column(Text, nullable=False)
    product_name:        Mapped[str]      = mapped_column(Text, nullable=False)
    total_boxes:         Mapped[int]      = mapped_column(Integer, nullable=False)
    per_box:             Mapped[int]      = mapped_column(Integer, nullable=False)
    has_loose:           Mapped[bool]     = mapped_column(Boolean, nullable=False, default=False)
    loose_qty:           Mapped[int]      = mapped_column(Integer, nullable=False, default=0)
    business_place_id:   Mapped[str]      = mapped_column(Text, nullable=False, default="")
    production_order_id: Mapped[str]      = mapped_column(Text, nullable=False, default="")
    # Manufacturing batch / seriya — required for new projects, empty on
    # any project created before the search page shipped.
    series:              Mapped[str]      = mapped_column(Text, nullable=False, default="")
    # aggregation = ship-to-ASL workflow (default, unchanged).
    # inventory   = warehouse counting: multiple series per project, free-form
    #               box sizes, extras allowed, never submitted to ASL.
    mode:                Mapped[str]      = mapped_column(Text, nullable=False, default="aggregation")
    # Reporting only: what the operator is scanning into this series.
    #   'km'    — only KM codes; SSCC is rejected.
    #   'sscc'  — only SSCC codes; KM is rejected.
    #   'mixed' — both, KMs first then SSCCs at the end.
    # Ignored for other modes.
    report_kind:         Mapped[str]      = mapped_column(Text, nullable=False, default="sscc")
    # "Open" pools: admin created the aggregation project without uploading
    # the KM (or SSCC) manifest. Scans of unknown codes get auto-registered
    # rather than rejected as 'not in list'; duplicates still refuse. Set
    # ONCE at create time so later auto-registered rows don't flip the mode
    # back to strict.
    open_km_pool:        Mapped[bool]     = mapped_column(Boolean, nullable=False, default=False)
    open_box_pool:       Mapped[bool]     = mapped_column(Boolean, nullable=False, default=False)
    status:              Mapped[str]      = mapped_column(Text, nullable=False, default="active")
    # Inventory "ASL egalik tekshiruvi" mode: when enabled, every scanned code
    # is checked against ASL 9.3 owner-check for this INN before it's accepted.
    # The API key must live server-side so any operator's scan can use it.
    asl_check_enabled:   Mapped[bool]     = mapped_column(Boolean, nullable=False, default=False)
    asl_check_inn:       Mapped[str]      = mapped_column(Text, nullable=False, default="")
    asl_check_api_key:   Mapped[str]      = mapped_column(Text, nullable=False, default="")
    created_by:          Mapped[Optional[int]] = mapped_column(BigInteger,
                                                    ForeignKey("users.id", ondelete="SET NULL"),
                                                    nullable=True)
    created_at:          Mapped[datetime] = mapped_column(DateTime(timezone=True),
                                                    server_default=func.now(), nullable=False)
    __table_args__ = (
        # Aggregation still requires capacity, but inventory projects have
        # no per-box limit and no pre-planned total, so both must accept 0.
        # The API layer enforces > 0 for mode='aggregation'.
        CheckConstraint("total_boxes >= 0", name="ck_projects_total_boxes_nn"),
        CheckConstraint("per_box >= 0",     name="ck_projects_per_box_nn"),
        CheckConstraint("loose_qty >= 0",   name="ck_projects_loose_nn"),
        CheckConstraint("NOT has_loose OR loose_qty > 0", name="ck_projects_loose_requires_qty"),
        CheckConstraint(f"status IN {PROJECT_STATUS!r}", name="ck_projects_status"),
        CheckConstraint(f"mode IN {PROJECT_MODES!r}", name="ck_projects_mode"),
    )

    @property
    def full_boxes(self) -> int:
        return self.total_boxes - (1 if self.has_loose else 0)

    @property
    def planned_km(self) -> int:
        return self.full_boxes * self.per_box + (self.loose_qty if self.has_loose else 0)


class OpenBox(Base):
    """One in-progress box per (project, user). UNIQUE enforces that."""
    __tablename__ = "open_boxes"
    id:         Mapped[int]      = mapped_column(BigInteger, primary_key=True)
    project_id: Mapped[int]      = mapped_column(BigInteger,
                                        ForeignKey("projects.id", ondelete="CASCADE"),
                                        nullable=False)
    user_id:    Mapped[int]      = mapped_column(BigInteger,
                                        ForeignKey("users.id"), nullable=False)
    is_loose:   Mapped[bool]     = mapped_column(Boolean, nullable=False, default=False)
    short_close_pending: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True),
                                        server_default=func.now(), nullable=False)
    __table_args__ = (
        UniqueConstraint("project_id", "user_id", name="uq_open_boxes_project_user"),
    )


class Box(Base):
    """A closed box."""
    __tablename__ = "boxes"
    id:         Mapped[int]      = mapped_column(BigInteger, primary_key=True)
    project_id: Mapped[int]      = mapped_column(BigInteger,
                                        ForeignKey("projects.id", ondelete="CASCADE"),
                                        nullable=False)
    sscc:       Mapped[str]      = mapped_column(Text, nullable=False)
    capacity:   Mapped[int]      = mapped_column(Integer, nullable=False)
    is_loose:   Mapped[bool]     = mapped_column(Boolean, nullable=False, default=False)
    closed_by:  Mapped[Optional[int]] = mapped_column(BigInteger,
                                        ForeignKey("users.id", ondelete="SET NULL"),
                                        nullable=True)
    closed_at:  Mapped[datetime] = mapped_column(DateTime(timezone=True),
                                        server_default=func.now(), nullable=False)
    __table_args__ = (
        UniqueConstraint("project_id", "sscc", name="uq_boxes_project_sscc"),
        Index("ux_boxes_one_loose", "project_id",
              unique=True, postgresql_where=(is_loose)),  # only ONE loose box per project
    )


class KmPool(Base):
    __tablename__ = "km_pool"
    id:          Mapped[int]      = mapped_column(BigInteger, primary_key=True)
    project_id:  Mapped[int]      = mapped_column(BigInteger,
                                        ForeignKey("projects.id", ondelete="CASCADE"),
                                        nullable=False)
    km_code:     Mapped[str]      = mapped_column(Text, nullable=False)  # canonical 31 chars
    # Inventory only: which series this planned row belongs to. Empty for
    # aggregation and for "extra" (unplanned) scans in inventory.
    series:      Mapped[str]      = mapped_column(Text, nullable=False, default="")
    status:      Mapped[str]      = mapped_column(Text, nullable=False, default="pending")
    claimed_by:  Mapped[Optional[int]] = mapped_column(BigInteger,
                                        ForeignKey("users.id"), nullable=True)
    claimed_at:  Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    open_box_id: Mapped[Optional[int]] = mapped_column(BigInteger,
                                        ForeignKey("open_boxes.id", ondelete="SET NULL"),
                                        nullable=True)
    box_id:      Mapped[Optional[int]] = mapped_column(BigInteger,
                                        ForeignKey("boxes.id", ondelete="SET NULL"),
                                        nullable=True)
    __table_args__ = (
        # Same code CAN appear in multiple series (decision c) — uniqueness
        # is (project, code, series). Aggregation projects always use
        # series='' so this collapses to the old behaviour there.
        UniqueConstraint("project_id", "km_code", "series",
                         name="uq_km_pool_project_km_series"),
        CheckConstraint(f"status IN {KM_STATUSES!r}", name="ck_km_pool_status"),
        Index("ix_km_project_status", "project_id", "status"),
        Index("ix_km_open_box", "open_box_id"),
        Index("ix_km_box", "box_id"),
        Index("ix_km_project_code", "project_id", "km_code"),
    )


class BoxPool(Base):
    __tablename__ = "box_pool"
    id:         Mapped[int]      = mapped_column(BigInteger, primary_key=True)
    project_id: Mapped[int]      = mapped_column(BigInteger,
                                        ForeignKey("projects.id", ondelete="CASCADE"),
                                        nullable=False)
    sscc:       Mapped[str]      = mapped_column(Text, nullable=False)   # normalized 20 chars
    status:     Mapped[str]      = mapped_column(Text, nullable=False, default="pending")
    used_by:    Mapped[Optional[int]] = mapped_column(BigInteger,
                                        ForeignKey("users.id"), nullable=True)
    used_at:    Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    __table_args__ = (
        UniqueConstraint("project_id", "sscc", name="uq_box_pool_project_sscc"),
        CheckConstraint(f"status IN {BOX_STATUSES!r}", name="ck_box_pool_status"),
        Index("ix_boxpool_project_status", "project_id", "status"),
    )


class ScanEvent(Base):
    """Append-only record of every barcode the system was asked to accept.

    Exists so "the operator scanned 150 but only 148 landed" is always
    answerable. Written in bulk once per batch, so it costs one statement.
    """
    __tablename__ = "scan_events"
    id:         Mapped[int]      = mapped_column(BigInteger, primary_key=True)
    project_id: Mapped[int]      = mapped_column(BigInteger,
                                        ForeignKey("projects.id", ondelete="CASCADE"),
                                        nullable=False)
    user_id:    Mapped[Optional[int]] = mapped_column(BigInteger,
                                        ForeignKey("users.id", ondelete="SET NULL"),
                                        nullable=True)
    raw_code:   Mapped[str]      = mapped_column(Text, nullable=False, default="")
    km_code:    Mapped[str]      = mapped_column(Text, nullable=False, default="")
    level:      Mapped[str]      = mapped_column(Text, nullable=False)   # hit | err | warn
    reason:     Mapped[str]      = mapped_column(Text, nullable=False, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True),
                                        server_default=func.now(), nullable=False)
    __table_args__ = (
        Index("ix_scan_events_project_time", "project_id", "created_at"),
        Index("ix_scan_events_project_level", "project_id", "level"),
    )


class LoginEvent(Base):
    """Every login attempt — success or fail — for admin audit.

    Records who tried, from which browser fingerprint (a random UUID
    persisted in the client's localStorage), the source IP, and the
    user-agent so admin can see 'anna logged in from a new laptop'.
    """
    __tablename__ = "login_events"
    id:            Mapped[int]      = mapped_column(BigInteger, primary_key=True)
    user_id:       Mapped[Optional[int]] = mapped_column(BigInteger,
                                        ForeignKey("users.id", ondelete="SET NULL"),
                                        nullable=True)
    username_tried: Mapped[str]     = mapped_column(Text, nullable=False, default="")
    device_id:     Mapped[str]      = mapped_column(Text, nullable=False, default="")
    ip:            Mapped[str]      = mapped_column(Text, nullable=False, default="")
    user_agent:    Mapped[str]      = mapped_column(Text, nullable=False, default="")
    success:       Mapped[bool]     = mapped_column(Boolean, nullable=False, default=False)
    reason:        Mapped[str]      = mapped_column(Text, nullable=False, default="")
    created_at:    Mapped[datetime] = mapped_column(DateTime(timezone=True),
                                        server_default=func.now(), nullable=False)
    __table_args__ = (
        Index("ix_login_events_created", "created_at"),
        Index("ix_login_events_user", "user_id"),
    )


class ReportScan(Base):
    """One scanned code in a reporting series. Flat list, dedup by
    (project, code) — the only rule of the reporting module. `code` is the
    canonical form: 31-char sSGTIN for KMs, 20-char '00' + 18 digits for SSCC."""
    __tablename__ = "report_scans"
    id:         Mapped[int]      = mapped_column(BigInteger, primary_key=True)
    project_id: Mapped[int]      = mapped_column(BigInteger,
                                        ForeignKey("projects.id", ondelete="CASCADE"),
                                        nullable=False)
    code:       Mapped[str]      = mapped_column(Text, nullable=False)
    kind:       Mapped[str]      = mapped_column(Text, nullable=False)   # 'km'|'sscc'
    raw:        Mapped[str]      = mapped_column(Text, nullable=False, default="")
    scanned_by: Mapped[Optional[int]] = mapped_column(BigInteger,
                                        ForeignKey("users.id", ondelete="SET NULL"),
                                        nullable=True)
    scanned_at: Mapped[datetime] = mapped_column(DateTime(timezone=True),
                                        server_default=func.now(), nullable=False)
    __table_args__ = (
        UniqueConstraint("project_id", "code", name="uq_report_scans_project_code"),
        CheckConstraint("kind IN ('km','sscc')", name="ck_report_scans_kind"),
        Index("ix_report_scans_project_time", "project_id", "scanned_at"),
    )


class AslCompany(Base):
    """Saved ASL credentials for one company — name + INN + Business User API
    key. Lets operators pick a saved company in the auth step instead of
    retyping. Stored server-side because scanning/queries reuse the key."""
    __tablename__ = "asl_companies"
    id:         Mapped[int]      = mapped_column(BigInteger, primary_key=True)
    name:       Mapped[str]      = mapped_column(Text, nullable=False)
    inn:        Mapped[str]      = mapped_column(Text, nullable=False, default="")
    api_key:    Mapped[str]      = mapped_column(Text, nullable=False, default="")
    created_by: Mapped[Optional[int]] = mapped_column(BigInteger,
                                        ForeignKey("users.id", ondelete="SET NULL"),
                                        nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True),
                                        server_default=func.now(), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True),
                                        server_default=func.now(), nullable=False)
    __table_args__ = (
        UniqueConstraint("name", name="uq_asl_companies_name"),
    )


class AslOwnershipCheck(Base):
    """Cache of ASL 9.3 owner-check verdicts, one row per (project, code).

    Inventory ASL-gate mode calls owner-check once per new code; the verdict
    is cached here so a re-scan is answered locally ("allaqachon tekshirilgan")
    and we stay well under ASL's 100-req/min limit. Only decisive verdicts are
    stored — a transient network/technical failure is never cached, so it
    retries on the next scan.
    """
    __tablename__ = "asl_ownership_checks"
    id:         Mapped[int]      = mapped_column(BigInteger, primary_key=True)
    project_id: Mapped[int]      = mapped_column(BigInteger,
                                        ForeignKey("projects.id", ondelete="CASCADE"),
                                        nullable=False)
    km_code:    Mapped[str]      = mapped_column(Text, nullable=False)  # canonical 31 chars
    verdict:    Mapped[str]      = mapped_column(Text, nullable=False)  # owned|forbidden|missing
    checked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True),
                                        server_default=func.now(), nullable=False)
    __table_args__ = (
        UniqueConstraint("project_id", "km_code", name="uq_asl_checks_project_code"),
        CheckConstraint("verdict IN ('owned','forbidden','missing')",
                        name="ck_asl_checks_verdict"),
        Index("ix_asl_checks_project", "project_id"),
    )


class BoxCheck(Base):
    """One "box audit" session — operator scanned an SSCC, ASL returned its
    expected KM list, and the operator is now scanning KMs to verify the
    physical contents. Rows survive reloads so an operator can walk away
    mid-audit and pick it up. Status transitions: active → closed_ok
    (matched == expected, no extras) / closed_mismatch (anything else) /
    abandoned (admin discard).
    """
    __tablename__ = "box_checks"
    id:             Mapped[int]      = mapped_column(BigInteger, primary_key=True)
    project_id:     Mapped[Optional[int]] = mapped_column(BigInteger,
                                        ForeignKey("projects.id", ondelete="CASCADE"),
                                        nullable=True)
    created_by:     Mapped[Optional[int]] = mapped_column(BigInteger,
                                        ForeignKey("users.id", ondelete="SET NULL"),
                                        nullable=True)
    company_name:   Mapped[str]      = mapped_column(Text, nullable=False, default="")
    owner_inn:      Mapped[str]      = mapped_column(Text, nullable=False, default="")
    api_key:        Mapped[str]      = mapped_column(Text, nullable=False, default="")
    sscc:           Mapped[str]      = mapped_column(Text, nullable=False)
    # JSONB list of canonical 31-char KM codes ASL says are in this box.
    expected_json:  Mapped[list]     = mapped_column(JSONB, nullable=False, default=list)
    expected_count: Mapped[int]      = mapped_column(Integer, nullable=False, default=0)
    product_name:   Mapped[str]      = mapped_column(Text, nullable=False, default="")
    gtin:           Mapped[str]      = mapped_column(Text, nullable=False, default="")
    package_type:   Mapped[str]      = mapped_column(Text, nullable=False, default="")
    status:         Mapped[str]      = mapped_column(Text, nullable=False, default="active")
    opened_at:      Mapped[datetime] = mapped_column(DateTime(timezone=True),
                                        server_default=func.now(), nullable=False)
    closed_at:      Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True),
                                        nullable=True)
    __table_args__ = (
        CheckConstraint(
            "status IN ('active','closed_ok','closed_mismatch','abandoned')",
            name="ck_box_checks_status",
        ),
        Index("ix_box_checks_created_by", "created_by", "opened_at"),
    )


class BoxCheckScan(Base):
    """Append-only audit row for every KM the operator scans against a
    box_check. The verdict is decided at scan time against the expected
    set — match / duplicate / extra / unknown."""
    __tablename__ = "box_check_scans"
    id:           Mapped[int]      = mapped_column(BigInteger, primary_key=True)
    box_check_id: Mapped[int]      = mapped_column(BigInteger,
                                        ForeignKey("box_checks.id", ondelete="CASCADE"),
                                        nullable=False)
    code:         Mapped[str]      = mapped_column(Text, nullable=False)   # 31-char canonical
    verdict:      Mapped[str]      = mapped_column(Text, nullable=False)
    raw:          Mapped[str]      = mapped_column(Text, nullable=False, default="")
    scanned_by:   Mapped[Optional[int]] = mapped_column(BigInteger,
                                        ForeignKey("users.id", ondelete="SET NULL"),
                                        nullable=True)
    scanned_at:   Mapped[datetime] = mapped_column(DateTime(timezone=True),
                                        server_default=func.now(), nullable=False)
    __table_args__ = (
        CheckConstraint(
            "verdict IN ('match','duplicate','extra','unknown')",
            name="ck_box_check_scans_verdict",
        ),
        Index("ix_box_check_scans_check", "box_check_id", "scanned_at"),
    )


class CertificationProject(Base):
    """Certificate-lab act and the marking codes received with it."""
    __tablename__ = "certification_projects"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    product_name: Mapped[str] = mapped_column(Text, nullable=False)
    act_filename: Mapped[str] = mapped_column(Text, nullable=False, default="")
    act_content_type: Mapped[str] = mapped_column(Text, nullable=False, default="application/octet-stream")
    act_data: Mapped[bytes] = mapped_column(LargeBinary, nullable=False, default=b"")
    created_by: Mapped[Optional[int]] = mapped_column(BigInteger, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class CertificationSeries(Base):
    __tablename__ = "certification_series"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    project_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("certification_projects.id", ondelete="CASCADE"), nullable=False)
    series: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    __table_args__ = (UniqueConstraint("project_id", "series", name="uq_certification_series"),)


class CertificationCode(Base):
    __tablename__ = "certification_codes"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    series_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("certification_series.id", ondelete="CASCADE"), nullable=False)
    code: Mapped[str] = mapped_column(Text, nullable=False)
    raw: Mapped[str] = mapped_column(Text, nullable=False, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    __table_args__ = (
        UniqueConstraint("series_id", "code", name="uq_certification_code"),
        Index("ix_certification_codes_series", "series_id"),
    )


class Submission(Base):
    """One row per ASL report request. Written BEFORE the network call for
    crash-safety, updated after."""
    __tablename__ = "submissions"
    id:            Mapped[int]      = mapped_column(BigInteger, primary_key=True)
    project_id:    Mapped[int]      = mapped_column(BigInteger,
                                        ForeignKey("projects.id", ondelete="CASCADE"),
                                        nullable=False)
    report_index:  Mapped[int]      = mapped_column(Integer, nullable=False)
    unit_count:    Mapped[int]      = mapped_column(Integer, nullable=False)
    code_count:    Mapped[int]      = mapped_column(Integer, nullable=False)
    http_status:   Mapped[Optional[int]]  = mapped_column(Integer, nullable=True)
    document_id:   Mapped[Optional[str]]  = mapped_column(Text,    nullable=True)
    ok:            Mapped[bool]     = mapped_column(Boolean, nullable=False, default=False)
    error:         Mapped[Optional[str]]  = mapped_column(Text, nullable=True)
    document_body: Mapped[Optional[str]]  = mapped_column(Text, nullable=True)
    submitted_by:  Mapped[Optional[int]]  = mapped_column(BigInteger,
                                        ForeignKey("users.id"), nullable=True)
    created_at:    Mapped[datetime] = mapped_column(DateTime(timezone=True),
                                        server_default=func.now(), nullable=False)
    __table_args__ = (
        UniqueConstraint("project_id", "report_index", name="uq_submissions_project_report"),
    )
