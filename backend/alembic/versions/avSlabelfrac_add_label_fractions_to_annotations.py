"""Partial area fractions on task answers

Revision ID: avSlabelfrac
Revises: avRcustomidx
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "avSlabelfrac"
down_revision: str | Sequence[str] | None = "avRcustomidx"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "annotations",
        sa.Column("label_fractions", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        schema="data",
    )


def downgrade() -> None:
    op.drop_column("annotations", "label_fractions", schema="data")
