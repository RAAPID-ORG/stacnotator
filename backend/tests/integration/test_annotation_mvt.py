import os

import pytest
from sqlalchemy import text
from sqlalchemy.orm import Session

from src.annotation.spatial import render_annotation_tile
from src.database import engine


@pytest.mark.skipif(
    os.environ.get("AGENT_DATABASE_TESTS") != "1",
    reason="Set AGENT_DATABASE_TESTS=1 against a migrated PostgreSQL database",
)
def test_tile_returns_mvt_and_disables_jit_only_in_its_transaction():
    with engine.connect() as connection, Session(bind=connection) as db:
        original = db.scalar(text("SHOW jit"))
        db.execute(text("SET LOCAL jit = on"))
        assert render_annotation_tile(db, campaign_id=-1, z=9, x=0, y=0) == b""
        assert db.scalar(text("SHOW jit")) == "off"
        db.commit()
        assert db.scalar(text("SHOW jit")) == original
