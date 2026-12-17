import os
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI, HTTPException, Response
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from src.annotation import history, service
from src.annotation.export import FormExportSchema
from src.annotation.forms import campaign_form_fields
from src.annotation.models import Annotation, AnnotationAction, DeletedAnnotation
from src.annotation.router import router
from src.annotation.schemas import AnnotationCreate, AnnotationUpdate, TaskAnswerCreate
from src.auth.dependencies import require_authenticated_user
from src.auth.models import User
from src.campaigns.dependencies import require_campaign_access
from src.campaigns.models import Campaign
from src.campaigns.schemas import CampaignUpdate
from src.campaigns.service import update_campaign
from src.database import engine, get_db
from src.geometry import ewkt
from src.organizations.models import Organization
from src.projects.models import Project
from src.tasks.models import Task, TaskAssignment, TaskSet

pytestmark = pytest.mark.skipif(
    os.environ.get("ANNOTATION_HISTORY_DATABASE_TESTS") != "1",
    reason="Set ANNOTATION_HISTORY_DATABASE_TESTS=1 against a migrated PostgreSQL database",
)


@pytest.fixture
def history_db():
    with engine.connect() as connection, connection.begin() as transaction:
        with Session(bind=connection, join_transaction_mode="create_savepoint") as db:
            user = User(
                issuer="history-test",
                external_uid=str(uuid4()),
                email=f"{uuid4()}@example.test",
                is_platform_admin=True,
            )
            organization = Organization(name=f"History test {uuid4()}", status="approved")
            db.add_all([user, organization])
            db.flush()
            project = Project(name="History test", organization_id=organization.id)
            db.add(project)
            db.flush()
            campaign = Campaign(
                project_id=project.id,
                name="History test",
                bbox_west=-10,
                bbox_south=-10,
                bbox_east=10,
                bbox_north=10,
                labels=[
                    {"id": 1, "name": "Forest", "geometry_type": "point"},
                    {"id": 2, "name": "Water", "geometry_type": "point"},
                ],
            )
            db.add(campaign)
            db.flush()
            db.info["annotation_history_response"] = Response()
            yield db, campaign, user
        transaction.rollback()


def action_id(db):
    return UUID(db.info["annotation_history_response"].headers[history.ACTION_HEADER])


def create(db, campaign, user, **kwargs):
    db.flush()
    return service.create_annotation(
        db, campaign, AnnotationCreate(label_id=1, geometry_wkt="POINT(1 2)", **kwargs), user.id
    )


def test_create_delete_and_repeated_replay_keep_identity_and_metadata(history_db):
    db, campaign, user = history_db
    annotation = create(
        db,
        campaign,
        user,
        comment="Keep me",
        confidence=7,
        flagged_for_review=True,
        flag_comment="Check this",
        slice_comments=[{"slice_id": 1, "text": "Cloudy"}],
    )
    saved = history.snapshot(annotation)
    created = action_id(db)
    history.replay(db, campaign, user.id, created, undo=True)
    assert db.get(Annotation, saved["id"]) is None
    assert db.get(DeletedAnnotation, saved["id"]) is not None
    history.replay(db, campaign, user.id, created, undo=False)
    assert history.comparable(
        [history.snapshot(db.get(Annotation, saved["id"]))]
    ) == history.comparable([saved])
    assert db.get(DeletedAnnotation, saved["id"]) is None
    service.delete_annotations(db, [saved["id"]], campaign, user.id)
    deleted = action_id(db)
    for _ in range(2):
        history.replay(db, campaign, user.id, deleted, undo=True)
        assert history.comparable(
            [history.snapshot(db.get(Annotation, saved["id"]))]
        ) == history.comparable([saved])
        history.replay(db, campaign, user.id, deleted, undo=False)
        assert db.get(Annotation, saved["id"]) is None


@pytest.mark.parametrize(("kind", "value"), [("category", 3), ("multicategory", [3])])
def test_new_option_cannot_reinterpret_stored_value(history_db, kind, value):
    db, campaign, user = history_db
    annotation = create(db, campaign, user)
    field = {"id": 1, "type": kind, "title": "Crop", "options": [{"id": 1, "name": "Rice"}]}
    campaign.form_fields = [field]
    annotation.form_values = {"1": value}
    db.flush()
    updated = {**field, "options": [*field["options"], {"id": 3, "name": "Maize"}]}
    with pytest.raises(HTTPException, match="option ID"):
        update_campaign(db, campaign, CampaignUpdate(form_fields=[updated]))


def test_stale_editor_cannot_rename_a_concurrently_added_field(history_db):
    db, campaign, _ = history_db
    field = {"id": 1, "title": "Crop", "type": "text"}
    update_campaign(db, campaign, CampaignUpdate(form_fields=[field], expected_form_fields=[]))
    with pytest.raises(HTTPException, match="Reload"):
        update_campaign(
            db,
            campaign,
            CampaignUpdate(form_fields=[{**field, "title": "City"}], expected_form_fields=[]),
        )
    assert campaign.form_fields[0]["title"] == "Crop"


def test_archived_number_ignores_later_bounds_on_edit_and_undo(history_db):
    db, campaign, user = history_db
    field = {"id": 1, "title": "Area", "type": "number"}
    campaign.form_fields = [field]
    original = create(db, campaign, user, form_values={"1": 10})
    annotation_id = original.id
    update_campaign(db, campaign, CampaignUpdate(form_fields=[{**field, "max": 5}]))
    update_campaign(db, campaign, CampaignUpdate(form_fields=[]))
    service.update_annotation(
        db, original.id, AnnotationUpdate(label_id=2, form_values={"1": 10}), user.id, campaign
    )
    history.replay(db, campaign, user.id, action_id(db), undo=True)
    restored = db.get(Annotation, annotation_id)
    assert restored.label_id == 1
    assert restored.form_values == {"1": 10}


def test_archived_definitions_preserve_answers_but_cannot_be_chosen_again(history_db):
    db, campaign, user = history_db
    crop = {
        "id": 1,
        "title": "Crop",
        "type": "category",
        "required": True,
        "options": [{"id": 1, "name": "Rice"}, {"id": 2, "name": "Maize"}],
    }
    campaign.form_fields = [crop, {"id": 2, "type": "text", "title": "Notes", "required": True}]
    original = create(db, campaign, user, form_values={"1": 2, "2": "Old"})
    change = CampaignUpdate(
        labels=[campaign.labels[1]],
        form_fields=[{**crop, "options": [crop["options"][0]]}],
    )
    update_campaign(db, campaign, change)
    assert campaign.label_names[original.label_id] == "Forest"
    assert campaign.labels[0]["hidden"]
    service.update_annotation(db, original.id, AnnotationUpdate(form_values={}), user.id, campaign)
    assert FormExportSchema(campaign_form_fields(campaign)).cells(original.form_values) == {
        "stacnotator_field_crop": "Maize",
        "stacnotator_field_notes": "Old",
    }
    with pytest.raises(HTTPException, match="archived"):
        create(db, campaign, user, form_values={"1": 1})
    for values in ({"1": 2}, {"1": 1, "2": "New"}):
        with pytest.raises(HTTPException, match="archived"):
            service.create_annotation(
                db,
                campaign,
                AnnotationCreate(label_id=2, geometry_wkt="POINT(1 2)", form_values=values),
                user.id,
            )
    service.create_annotation(
        db,
        campaign,
        AnnotationCreate(label_id=2, geometry_wkt="POINT(1 2)", form_values={"1": 1}),
        user.id,
    )


def test_reused_field_id_cannot_restore_crop_as_city(history_db):
    db, campaign, user = history_db
    campaign.form_fields = [{"id": 1, "type": "text", "title": "Crop"}]
    create(db, campaign, user)
    unrelated = action_id(db)
    annotation = create(db, campaign, user, form_values={"1": "Maize"})
    annotation_id = annotation.id
    created = action_id(db)
    service.delete_annotations(db, [annotation.id], campaign, user.id)
    deleted = action_id(db)

    update_campaign(db, campaign, CampaignUpdate(form_fields=[]))
    city = {"id": 1, "type": "text", "title": "City"}
    with pytest.raises(HTTPException, match="archived"):
        update_campaign(db, campaign, CampaignUpdate(form_fields=[city]))
    update_campaign(db, campaign, CampaignUpdate(form_fields=[{**city, "id": 2}]))

    history.replay(db, campaign, user.id, deleted, undo=True)
    assert db.get(Annotation, annotation_id).form_values == {"1": "Maize"}
    assert db.get(AnnotationAction, created) is not None
    history.replay(db, campaign, user.id, unrelated, undo=True)


def test_removed_option_ids_are_reserved_only_within_their_field(history_db):
    db, campaign, _ = history_db
    rice = {"id": 1, "name": "Rice"}
    maize = {"id": 2, "name": "Maize"}
    crop = {"id": 1, "type": "category", "title": "Crop", "options": [rice, maize]}
    campaign.form_fields = [crop]
    db.flush()
    reduced = {**crop, "options": [rice]}
    update_campaign(db, campaign, CampaignUpdate(form_fields=[reduced]))
    wheat = {"id": 2, "name": "Wheat"}
    other = {**crop, "id": 2, "title": "Previous crop", "options": [wheat]}
    update_campaign(db, campaign, CampaignUpdate(form_fields=[reduced, other]))
    with pytest.raises(HTTPException, match="archived"):
        update_campaign(
            db, campaign, CampaignUpdate(form_fields=[{**crop, "options": [rice, wheat]}, other])
        )


def test_updates_can_walk_back_and_forward_without_timestamp_conflicts(history_db):
    db, campaign, user = history_db
    annotation = create(db, campaign, user)
    annotation_id = annotation.id
    service.update_annotation(db, annotation_id, AnnotationUpdate(label_id=2), user.id, campaign)
    relabelled = action_id(db)
    service.update_annotation(
        db,
        annotation_id,
        AnnotationUpdate(geometry_wkt="POINT(3 4)", flagged_for_review=True),
        user.id,
        campaign,
    )
    reshaped = action_id(db)
    history.replay(db, campaign, user.id, reshaped, undo=True)
    history.replay(db, campaign, user.id, relabelled, undo=True)
    restored = db.get(Annotation, annotation_id)
    assert restored.label_id == 1
    assert not restored.flagged_for_review
    history.replay(db, campaign, user.id, relabelled, undo=False)
    history.replay(db, campaign, user.id, reshaped, undo=False)
    restored = db.get(Annotation, annotation_id)
    assert restored.label_id == 2
    assert restored.flagged_for_review
    assert history.to_shape(restored.geometry).wkt == "POINT (3 4)"


def test_changed_annotations_and_other_users_actions_are_not_overwritten(history_db):
    db, campaign, user = history_db
    annotation = create(db, campaign, user)
    created = action_id(db)
    with pytest.raises(HTTPException) as wrong_user:
        history.replay(db, campaign, uuid4(), created, undo=True)
    assert wrong_user.value.status_code == 404
    service.update_annotation(
        db, annotation.id, AnnotationUpdate(comment="Changed elsewhere"), user.id, campaign
    )
    with pytest.raises(HTTPException) as conflict:
        history.replay(db, campaign, user.id, created, undo=True)
    assert conflict.value.status_code == 409
    assert db.get(Annotation, annotation.id).comment == "Changed elsewhere"
    assert not db.get(AnnotationAction, created).undone


def test_batch_is_one_action_and_replay_preserves_original_author(history_db):
    db, campaign, user = history_db
    annotations = service.create_annotations(
        db,
        campaign,
        [AnnotationCreate(label_id=1, geometry_wkt=f"POINT({x} 2)") for x in range(3)],
        user.id,
    )
    ids = [row.id for row in annotations]
    created = action_id(db)
    history.replay(db, campaign, user.id, created, undo=True)
    assert not db.scalars(select(Annotation).where(Annotation.id.in_(ids))).all()
    history.replay(db, campaign, user.id, created, undo=False)
    other = User(issuer="history-test", external_uid=str(uuid4()), email=f"{uuid4()}@example.test")
    db.add(other)
    db.flush()
    db.get(Annotation, ids[0]).created_by_user_id = other.id
    db.commit()
    service.delete_annotations(db, ids, campaign, user.id)
    deleted = action_id(db)
    history.replay(db, campaign, user.id, deleted, undo=True)
    assert db.get(Annotation, ids[0]).created_by_user_id == other.id
    assert len(db.scalars(select(Annotation).where(Annotation.id.in_(ids))).all()) == 3


def test_task_submissions_do_not_record_undo_history(history_db):
    db, campaign, user = history_db
    task_set = TaskSet(campaign_id=campaign.id, name="Test")
    db.add(task_set)
    db.flush()
    task = Task(
        campaign_id=campaign.id,
        task_set_id=task_set.id,
        annotation_number=1,
        geometry=ewkt("POINT(1 2)"),
    )
    db.add(task)
    db.flush()
    db.add(TaskAssignment(task_id=task.id, user_id=user.id))
    db.commit()
    task_id = task.id
    service.submit_task_annotation(
        db, campaign, task_id, TaskAnswerCreate(label_id=1, active_ms=12000), user.id
    )
    service.submit_task_annotation(db, campaign, task_id, TaskAnswerCreate(), user.id)
    assert (
        db.scalar(select(AnnotationAction).where(AnnotationAction.campaign_id == campaign.id))
        is None
    )


def test_http_history_header_and_replay_response(history_db):
    db, campaign, user = history_db
    app = FastAPI()
    app.include_router(router, prefix="/api")
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[require_authenticated_user] = lambda: user
    app.dependency_overrides[require_campaign_access] = lambda: campaign
    client = TestClient(app, headers={"Authorization": "Bearer test"})
    created = client.post(
        f"/api/campaigns/{campaign.id}/annotations",
        headers={history.HISTORY_HEADER: "true"},
        json={"label_id": 1, "geometry_wkt": "POINT(1 2)"},
    )
    assert created.status_code == 200, created.text
    saved = created.json()
    action = created.headers[history.ACTION_HEADER]
    path = f"/api/campaigns/{campaign.id}/annotation-actions/{action}"
    undone = client.post(path, json={"undo": True})
    assert undone.status_code == 200, undone.text
    assert undone.json() == {"annotations": [], "deleted_ids": [saved["id"]]}
    redone = client.post(path, json={"undo": False})
    assert redone.status_code == 200, redone.text
    restored = redone.json()["annotations"][0]
    assert restored["id"] == saved["id"]
    assert restored["created_by_user_id"] == saved["created_by_user_id"]
