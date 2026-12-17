import os
from datetime import timedelta
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI, HTTPException, Response
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from src.annotation import history, ingest, service
from src.annotation.models import Annotation, AnnotationAction, DeletedAnnotation
from src.annotation.router import router
from src.annotation.schemas import AnnotationCreate, AnnotationUpdate, TaskAnswerCreate
from src.auth.dependencies import require_authenticated_user
from src.auth.models import User
from src.campaigns.dependencies import require_campaign_access
from src.campaigns.models import Campaign
from src.database import engine, get_db
from src.geometry import ewkt
from src.organizations.models import Organization
from src.projects.models import Project, ProjectUser
from src.tasks import claims
from src.tasks.models import Task, TaskAssignment, TaskSet
from src.tasks.service import delete_tasks, get_changed_task_ids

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
    return service.create_annotation(
        db, campaign, AnnotationCreate(label_id=1, geometry_wkt="POINT(1 2)", **kwargs), user.id
    )


@pytest.mark.parametrize("undo_delete", [True, False])
def test_replay_cannot_restore_a_shape_after_incompatible_label_change(history_db, undo_delete):
    db, campaign, user = history_db
    shape_id = create(db, campaign, user).id
    if undo_delete:
        service.delete_annotations(db, [shape_id], campaign, user.id)
    action = action_id(db)
    if not undo_delete:
        history.replay(db, campaign, user.id, action, undo=True)
    campaign.labels = [{"id": 1, "name": "Forest", "geometry_type": "polygon"}]
    db.flush()
    with pytest.raises(HTTPException) as exc:
        history.replay(db, campaign, user.id, action, undo=undo_delete)
    assert exc.value.status_code == 409
    assert "requires polygon" in exc.value.detail
    assert db.get(Annotation, shape_id) is None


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


def test_imported_classification_survives_form_edit_and_delete_undo(history_db):
    db, campaign, user = history_db
    campaign.labels = [{"id": 1, "name": "Forest", "geometry_type": "polygon"}]
    campaign.form_fields = [{"id": 1, "title": "Notes", "type": "text"}]
    db.flush()
    contents = b"""{"type":"Feature","geometry":{"type":"Point","coordinates":[1,2]},
        "properties":{"stacnotator_label_id":1,"stacnotator_task_id":42}}"""
    ingest.create_annotations_from_geojson(db, campaign, contents, user.id)
    shape_id = db.scalar(select(Annotation.id).where(Annotation.campaign_id == campaign.id))
    update = AnnotationUpdate(label_id=1, form_values={"1": "edited"})
    service.update_annotation(db, shape_id, update, user.id, campaign)
    edit = action_id(db)
    history.replay(db, campaign, user.id, edit, undo=True)
    history.replay(db, campaign, user.id, edit, undo=False)
    service.delete_annotations(db, [shape_id], campaign, user.id)
    history.replay(db, campaign, user.id, action_id(db), undo=True)
    restored = db.get(Annotation, shape_id)
    assert restored.form_values == {"1": "edited"}
    assert restored.label_id == 1
    assert history.to_shape(restored.geometry).wkt == "POINT (1 2)"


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


def test_stale_edits_and_deletes_conflict_before_any_row_changes(history_db, client):
    db, campaign, user = history_db
    one, two = create(db, campaign, user), create(db, campaign, user)
    path = f"/api/campaigns/{campaign.id}/annotations"
    revisions = client.get(f"{path}/ids", params={"bbox": "0,0,3,4"}).json()
    params = {"expected_updated_at": revisions[str(two.id)]}
    edit = f"{path}/{two.id}"
    assert client.put(edit, params=params, json={"comment": "newer"}).status_code == 200
    assert client.put(edit, params=params, json={"label_id": 2}).status_code == 409
    assert client.delete(edit, params=params).status_code == 409
    batch = {"annotation_ids": [one.id, two.id], "expected_updated_at": revisions}
    assert client.post(f"{path}/batch-delete", json=batch).status_code == 409
    db.expire_all()
    assert [one.label_id, two.label_id] == [1, 1]
    assert two.comment == "newer"


def make_unassigned_task(db, campaign):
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
    return task


def test_claim_and_release_are_visible_to_incremental_task_reads(history_db):
    db, campaign, user = history_db
    task = make_unassigned_task(db, campaign)
    cursor = db.scalar(select(func.now()))
    task.changed_at = cursor - timedelta(minutes=1)
    db.commit()
    assert not get_changed_task_ids(db, campaign.id, cursor)[0]
    claims.claim_task(db, campaign.id, task.id, user.id)
    assert get_changed_task_ids(db, campaign.id, cursor)[0] == [task.id]
    task.changed_at = cursor - timedelta(minutes=1)
    db.flush()
    claims.release_claims_for_user(db, campaign.id, user.id)
    assert get_changed_task_ids(db, campaign.id, cursor)[0] == [task.id]


def test_retry_does_not_count_time_twice_and_detach_invalidates_revision(history_db):
    db, campaign, user = history_db
    task = make_unassigned_task(db, campaign)
    body = TaskAnswerCreate(label_id=1, active_ms=3000)
    first = service.submit_task_annotation(db, campaign, task.id, body, user.id).annotation
    retry = service.submit_task_annotation(db, campaign, task.id, body, user.id).annotation
    assert retry.updated_at == first.updated_at
    assert db.get(Annotation, first.id).active_seconds == 3
    delete_tasks(db, campaign.id, [task], delete_annotations=False)
    db.flush()
    with pytest.raises(HTTPException) as stale:
        service.delete_annotation_with_status(db, first.id, campaign, user.id, first.updated_at)
    assert stale.value.status_code == 409


def test_first_answer_and_resubmit_never_overwrite_a_newer_answer(history_db):
    db, campaign, user = history_db
    task = make_unassigned_task(db, campaign)
    first = service.submit_task_annotation(
        db, campaign, task.id, TaskAnswerCreate(label_id=1), user.id
    )
    revision = first.annotation.updated_at
    second = service.submit_task_annotation(
        db, campaign, task.id, TaskAnswerCreate(label_id=2, expected_updated_at=revision), user.id
    )
    for expected in (None, revision):
        with pytest.raises(HTTPException) as stale:
            service.submit_task_annotation(
                db, campaign, task.id, TaskAnswerCreate(expected_updated_at=expected), user.id
            )
        assert stale.value.status_code == 409
    answer = second.annotation
    assert db.get(Annotation, answer.id).label_id == 2
    service.delete_annotation_with_status(db, answer.id, campaign, user.id, answer.updated_at)
    with pytest.raises(HTTPException) as removed:
        service.submit_task_annotation(
            db, campaign, task.id, TaskAnswerCreate(expected_updated_at=answer.updated_at), user.id
        )
    assert removed.value.status_code == 409


def make_task(db, campaign, user):
    task = make_unassigned_task(db, campaign)
    db.add(TaskAssignment(task_id=task.id, user_id=user.id))
    db.commit()
    return task.id


def test_nearby_shape_and_undo_both_refresh_the_origin_task(history_db):
    db, campaign, user = history_db
    task_id = make_task(db, campaign, user)
    task = db.get(Task, task_id)
    since = task.changed_at
    task.changed_at = since - timedelta(days=1)
    db.commit()
    create(db, campaign, user, origin_task_id=task_id)
    assert get_changed_task_ids(db, campaign.id, since)[0] == [task_id]
    task.changed_at = since - timedelta(days=1)
    db.commit()
    history.replay(db, campaign, user.id, action_id(db), undo=True)
    assert get_changed_task_ids(db, campaign.id, since)[0] == [task_id]


def test_task_submissions_do_not_record_undo_history(history_db):
    db, campaign, user = history_db
    task_id = make_task(db, campaign, user)
    first = service.submit_task_annotation(
        db, campaign, task_id, TaskAnswerCreate(label_id=1, active_ms=12000), user.id
    )
    service.submit_task_annotation(
        db,
        campaign,
        task_id,
        TaskAnswerCreate(expected_updated_at=first.annotation.updated_at),
        user.id,
    )
    assert (
        db.scalar(select(AnnotationAction).where(AnnotationAction.campaign_id == campaign.id))
        is None
    )


@pytest.mark.parametrize(
    ("original", "new", "answer"),
    [
        ("classify", "draw", TaskAnswerCreate(label_id=1)),
        ("draw", "classify", TaskAnswerCreate(outcome="none_found")),
    ],
)
def test_replay_rejects_answer_after_task_output_changes(history_db, original, new, answer):
    db, campaign, user = history_db
    campaign.task_output = original
    task_id = make_task(db, campaign, user)
    answer_id = service.submit_task_annotation(db, campaign, task_id, answer, user.id).annotation.id
    service.delete_annotations(db, [answer_id], campaign, user.id)
    campaign.task_output = new
    db.commit()
    with pytest.raises(HTTPException) as conflict:
        history.replay(db, campaign, user.id, action_id(db), undo=True)
    assert conflict.value.status_code == 409
    assert db.get(Annotation, answer_id) is None


def test_last_shape_requires_explicit_reopening_of_its_authors_answer(history_db):
    db, campaign, user = history_db
    campaign.task_output = "draw"
    db.add(
        ProjectUser(
            project_id=campaign.project_id,
            user_id=user.id,
            is_admin=False,
            is_authoritative_reviewer=True,
        )
    )
    task_id = make_task(db, campaign, user)
    ids = [create(db, campaign, user, output_of_task_id=task_id).id for _ in range(2)]
    other = User(
        issuer="history-test",
        external_uid=str(uuid4()),
        email=f"{uuid4()}@example.test",
        is_platform_admin=True,
    )
    db.add(other)
    db.flush()
    create(db, campaign, other, output_of_task_id=task_id)
    other_answer = service.submit_task_annotation(
        db, campaign, task_id, TaskAnswerCreate(outcome="drawn"), other.id
    ).annotation.id
    answer_id = service.submit_task_annotation(
        db, campaign, task_id, TaskAnswerCreate(outcome="drawn", is_authoritative=True), user.id
    ).annotation.id
    service.delete_annotations(db, [ids[0]], campaign, user.id)
    assert db.get(Annotation, answer_id).is_authoritative
    with pytest.raises(HTTPException) as conflict:
        service.delete_annotations(db, [ids[1]], campaign, user.id)
    assert conflict.value.status_code == 409
    assert db.get(Annotation, ids[1]) is not None
    assert db.get(Annotation, answer_id).is_authoritative
    status = service.delete_annotation_with_status(
        db, answer_id, campaign, user.id, db.get(Annotation, answer_id).updated_at
    )
    assert status.assignment_status == "pending"
    assert service.delete_annotations(db, [ids[1]], campaign, user.id) == 1
    assert db.get(Annotation, other_answer).outcome == "drawn"


def test_bulk_drawing_cannot_silently_replace_none_found_or_remove_all_evidence(history_db):
    db, campaign, user = history_db
    campaign.task_output = "draw"
    task_id = make_task(db, campaign, user)
    answer_id = service.submit_task_annotation(
        db, campaign, task_id, TaskAnswerCreate(outcome="none_found", comment="Keep"), user.id
    ).annotation.id
    db.info.clear()
    db.autoflush = False
    batch = [
        AnnotationCreate(label_id=1, geometry_wkt=f"POINT({x} 2)", output_of_task_id=task_id)
        for x in range(2)
    ]
    with pytest.raises(HTTPException) as conflict:
        service.create_annotations(db, campaign, batch, user.id)
    assert conflict.value.status_code == 409
    assert db.get(Annotation, answer_id).comment == "Keep"
    assert db.scalar(select(Annotation).where(Annotation.output_of_task_id == task_id)) is None
    service.delete_annotations(db, [answer_id], campaign, user.id)
    shapes = service.create_annotations(db, campaign, batch, user.id)
    ids = [shape.id for shape in shapes]
    drawn = service.submit_task_annotation(
        db, campaign, task_id, TaskAnswerCreate(outcome="drawn"), user.id
    ).annotation.id
    with pytest.raises(HTTPException) as conflict:
        service.delete_annotations(db, ids, campaign, user.id)
    assert conflict.value.status_code == 409
    assert db.get(Annotation, drawn).outcome == "drawn"
    assert all(db.get(Annotation, shape_id) is not None for shape_id in ids)


def test_undo_cannot_remove_the_last_shape_after_done(history_db):
    db, campaign, user = history_db
    campaign.task_output = "draw"
    task_id = make_task(db, campaign, user)
    shape_id = create(db, campaign, user, output_of_task_id=task_id).id
    created = action_id(db)
    answer_id = service.submit_task_annotation(
        db, campaign, task_id, TaskAnswerCreate(outcome="drawn"), user.id
    ).annotation.id
    with pytest.raises(HTTPException) as conflict:
        history.replay(db, campaign, user.id, created, undo=True)
    assert conflict.value.status_code == 409
    assert db.get(Annotation, shape_id) is not None
    assert db.get(Annotation, answer_id).outcome == "drawn"


def test_replay_cannot_restore_drawn_without_shapes(history_db):
    db, campaign, user = history_db
    campaign.task_output = "draw"
    task_id = make_task(db, campaign, user)
    shape_id = create(db, campaign, user, output_of_task_id=task_id).id
    answer_id = service.submit_task_annotation(
        db, campaign, task_id, TaskAnswerCreate(outcome="drawn"), user.id
    ).annotation.id
    service.delete_annotations(db, [answer_id], campaign, user.id)
    deleted = action_id(db)
    service.delete_annotations(db, [shape_id], campaign, user.id)
    with pytest.raises(HTTPException) as conflict:
        history.replay(db, campaign, user.id, deleted, undo=True)
    assert conflict.value.status_code == 409
    assert db.get(Annotation, answer_id) is None
    assert db.get(DeletedAnnotation, answer_id) is not None


@pytest.fixture
def client(history_db):
    db, campaign, user = history_db
    app = FastAPI()
    app.include_router(router, prefix="/api")
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[require_authenticated_user] = lambda: user
    app.dependency_overrides[require_campaign_access] = lambda: campaign
    return TestClient(app, headers={"Authorization": "Bearer test"})


def test_http_history_header_and_replay_response(history_db, client):
    db, campaign, user = history_db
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
