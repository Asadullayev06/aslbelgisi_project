"""Optional loyiha-level aggregation manifests."""
from alembic import op
import sqlalchemy as sa
revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None

def upgrade():
    op.create_table("shared_pools", sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("name", sa.Text(), nullable=False), sa.Column("product_name", sa.Text(), nullable=False),
        sa.UniqueConstraint("name", "product_name", name="uq_shared_pool_name_product"))
    op.create_table("shared_pool_codes", sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("pool_id", sa.BigInteger(), sa.ForeignKey("shared_pools.id", ondelete="CASCADE"), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False), sa.Column("code", sa.Text(), nullable=False),
        sa.UniqueConstraint("pool_id", "kind", "code", name="uq_shared_pool_code"),
        sa.CheckConstraint("kind IN ('km', 'sscc')", name="ck_shared_pool_kind"))
    op.add_column("projects", sa.Column("shared_pool_id", sa.BigInteger(), nullable=True))
    op.create_foreign_key("fk_projects_shared_pool", "projects", "shared_pools", ["shared_pool_id"], ["id"], ondelete="RESTRICT")
    op.create_index("ix_projects_shared_pool_id", "projects", ["shared_pool_id"])

def downgrade():
    op.drop_index("ix_projects_shared_pool_id", table_name="projects")
    op.drop_constraint("fk_projects_shared_pool", "projects", type_="foreignkey")
    op.drop_column("projects", "shared_pool_id")
    op.drop_table("shared_pool_codes")
    op.drop_table("shared_pools")
