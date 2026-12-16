import sqlalchemy as sa

from alembic import op

revision = "avStilekey"
down_revision = "avRcustomidx"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.drop_column("campaigns", "annotations_version", schema="data")


def downgrade() -> None:
    # Restored campaigns must not reuse cached pre-migration tile URLs.
    op.add_column(
        "campaigns",
        sa.Column(
            "annotations_version", sa.Integer(), server_default="-2147483648", nullable=False
        ),
        schema="data",
    )
    op.alter_column("campaigns", "annotations_version", server_default="0", schema="data")
