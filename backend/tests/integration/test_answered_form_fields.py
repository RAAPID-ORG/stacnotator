import os
from uuid import uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy.orm import Session

from src.annotation.models import Annotation
from src.auth.models import User
from src.campaigns.models import Campaign
from src.campaigns.schemas import CampaignUpdate
from src.campaigns.service import answered_form_field_ids, update_campaign
from src.database import engine
from src.geometry import ewkt
from src.organizations.models import Organization
from src.projects.models import Project

pytestmark = pytest.mark.skipif(
    os.environ.get("AGENT_DATABASE_TESTS") != "1",
    reason="Set AGENT_DATABASE_TESTS=1 against a migrated PostgreSQL database",
)


def test_annotations_without_answers_do_not_break_answered_fields():
    with engine.connect() as connection, connection.begin() as transaction:
        with Session(bind=connection, join_transaction_mode="create_savepoint") as db:
            organization = Organization(name=f"Form test {uuid4()}", status="approved")
            db.add(organization)
            db.flush()
            project = Project(name="Form test", organization_id=organization.id)
            db.add(project)
            db.flush()
            campaign = Campaign(
                project_id=project.id,
                name="Form test",
                bbox_west=0,
                bbox_south=0,
                bbox_east=10,
                bbox_north=10,
                labels=[{"id": 1, "name": "L1", "geometry_type": "point"}],
                form_fields=[
                    {"id": 1, "type": "text", "title": "Notes"},
                    {"id": 2, "type": "text", "title": "Other"},
                ],
            )
            user = User(
                issuer="form-test", external_uid=str(uuid4()), email=f"{uuid4().hex}@x.test"
            )
            db.add_all([campaign, user])
            db.flush()
            db.add_all(
                [
                    Annotation(
                        campaign_id=campaign.id,
                        created_by_user_id=user.id,
                        geometry=ewkt("POINT(1 1)"),
                        label_id=1,
                        form_values=values,
                    )
                    for values in (None, {"1": "seen"})
                ]
            )
            db.flush()

            assert answered_form_field_ids(db, campaign) == [1]

            with pytest.raises(HTTPException, match="Cannot remove"):
                update_campaign(db, campaign, CampaignUpdate(form_fields=campaign.form_fields[1:]))
            update_campaign(db, campaign, CampaignUpdate(form_fields=campaign.form_fields[:1]))
            db.expire_all()
            assert [field["id"] for field in campaign.form_fields] == [1]
            assert answered_form_field_ids(db, campaign) == [1]
        transaction.rollback()
