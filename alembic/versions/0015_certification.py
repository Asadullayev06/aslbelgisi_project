"""Certificate-lab act archive and per-series marking codes."""
from alembic import op
import sqlalchemy as sa

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "certification_projects",
        sa.Column("id", sa.BigInteger, primary_key=True),
        sa.Column("product_name", sa.Text, nullable=False),
        sa.Column("act_filename", sa.Text, nullable=False, server_default=""),
        sa.Column("act_content_type", sa.Text, nullable=False, server_default="application/octet-stream"),
        sa.Column("act_data", sa.LargeBinary, nullable=False, server_default=sa.text("'\\x'::bytea")),
        sa.Column("created_by", sa.BigInteger, sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
    )
    op.create_table(
        "certification_series",
        sa.Column("id", sa.BigInteger, primary_key=True),
        sa.Column("project_id", sa.BigInteger, sa.ForeignKey("certification_projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("series", sa.Text, nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.UniqueConstraint("project_id", "series", name="uq_certification_series"),
    )
    op.create_table(
        "certification_codes",
        sa.Column("id", sa.BigInteger, primary_key=True),
        sa.Column("series_id", sa.BigInteger, sa.ForeignKey("certification_series.id", ondelete="CASCADE"), nullable=False),
        sa.Column("code", sa.Text, nullable=False),
        sa.Column("raw", sa.Text, nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.UniqueConstraint("series_id", "code", name="uq_certification_code"),
    )
    op.create_index("ix_certification_codes_series", "certification_codes", ["series_id"])


def downgrade() -> None:
    op.drop_index("ix_certification_codes_series", table_name="certification_codes")
    op.drop_table("certification_codes")
    op.drop_table("certification_series")
    op.drop_table("certification_projects")
