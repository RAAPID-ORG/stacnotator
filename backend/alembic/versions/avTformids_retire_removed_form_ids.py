import sqlalchemy as sa

from alembic import op

revision = "avTformids"
down_revision = "avStilekey"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "campaigns",
        sa.Column("retired_form_ids", sa.ARRAY(sa.Text()), nullable=False, server_default="{}"),
        schema="data",
    )


def downgrade() -> None:
    op.drop_column("campaigns", "retired_form_ids", schema="data")
