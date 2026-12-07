import os
from uuid import uuid4

import pytest
from geoalchemy2.shape import to_shape
from sqlalchemy import select
from sqlalchemy.orm import Session

from src.auth.models import User
from src.campaigns.models import Campaign
from src.database import engine
from src.geometry import ewkt
from src.organizations.models import Organization
from src.projects.models import Project
from src.tasks.models import Task, TaskAssignment, TaskSet
from src.tasks.task_sets import duplicate_tasks_to_set

pytestmark = pytest.mark.skipif(
    os.environ.get("AGENT_DATABASE_TESTS") != "1",
    reason="Set AGENT_DATABASE_TESTS=1 against a migrated PostgreSQL database",
)


@pytest.fixture
def campaign_with_tasks():
    with engine.connect() as connection, connection.begin() as transaction:
        with Session(bind=connection, join_transaction_mode="create_savepoint") as db:
            organization = Organization(name=f"Duplicate test {uuid4()}", status="approved")
            db.add(organization)
            db.flush()
            project = Project(name="Duplicate test", organization_id=organization.id)
            db.add(project)
            db.flush()
            campaign = Campaign(
                project_id=project.id,
                name="Duplicate test",
                bbox_west=0,
                bbox_south=0,
                bbox_east=10,
                bbox_north=10,
                labels=[{"id": 1, "name": "L1", "geometry_type": "point"}],
            )
            db.add(campaign)
            db.flush()
            first, second = (
                TaskSet(campaign_id=campaign.id, name="First"),
                TaskSet(campaign_id=campaign.id, name="Second"),
            )
            db.add_all([first, second])
            db.flush()
            annotator, reviewer = (
                User(issuer="dup-test", external_uid=str(uuid4()), email=f"{uuid4().hex}@x.test")
                for _ in range(2)
            )
            db.add_all([annotator, reviewer])
            db.flush()
            tasks = [
                Task(
                    campaign_id=campaign.id,
                    task_set_id=first.id,
                    annotation_number=n,
                    geometry=ewkt(f"POINT({n} {n})"),
                    embedding=[float(n)] * 64,
                    raw_source_data={"id": n},
                )
                for n in (5, 7)
            ]
            db.add_all(tasks)
            db.flush()
            db.add_all(
                [
                    TaskAssignment(task_id=tasks[0].id, user_id=annotator.id, is_review=False),
                    TaskAssignment(task_id=tasks[0].id, user_id=reviewer.id, is_review=True),
                ]
            )
            db.flush()
            yield db, campaign, second, tasks
        transaction.rollback()


def _copies(db: Session, task_set: TaskSet) -> list[Task]:
    return list(
        db.scalars(
            select(Task).where(Task.task_set_id == task_set.id).order_by(Task.annotation_number)
        )
    )


def test_copies_locations_under_new_numbers_without_assignments(campaign_with_tasks):
    db, campaign, target, tasks = campaign_with_tasks

    assert duplicate_tasks_to_set(db, campaign, target.id, [t.id for t in tasks], False) == 2

    copies = _copies(db, target)
    assert [c.annotation_number for c in copies] == [8, 9]
    assert [to_shape(c.geometry).x for c in copies] == [5, 7]
    assert [c.raw_source_data for c in copies] == [{"id": 5}, {"id": 7}]
    assert [list(c.embedding)[0] for c in copies] == [5.0, 7.0]
    assert not db.scalars(
        select(TaskAssignment).where(TaskAssignment.task_id.in_([c.id for c in copies]))
    ).all()


def test_copies_assignments_and_review_flags_when_asked(campaign_with_tasks):
    db, campaign, target, tasks = campaign_with_tasks

    duplicate_tasks_to_set(db, campaign, target.id, [tasks[0].id], True)

    copy = _copies(db, target)[0]
    copied = db.execute(
        select(TaskAssignment.user_id, TaskAssignment.is_review).where(
            TaskAssignment.task_id == copy.id
        )
    ).all()
    original = db.execute(
        select(TaskAssignment.user_id, TaskAssignment.is_review).where(
            TaskAssignment.task_id == tasks[0].id
        )
    ).all()
    assert sorted(copied) == sorted(original)
