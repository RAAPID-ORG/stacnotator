import os
from uuid import uuid4

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from src.auth.models import User
from src.campaigns.models import Campaign
from src.database import engine
from src.geometry import ewkt
from src.organizations.models import Organization
from src.projects.models import Project, ProjectUser
from src.tasks.assignments import assign_tasks_to_users
from src.tasks.models import Task, TaskAssignment, TaskSet
from src.tasks.schemas import AssignTasksToUsersRequest

pytestmark = pytest.mark.skipif(
    os.environ.get("AGENT_DATABASE_TESTS") != "1",
    reason="Set AGENT_DATABASE_TESTS=1 against a migrated PostgreSQL database",
)


def test_assigning_selected_tasks_adds_reviewers_where_an_assignee_exists():
    with engine.connect() as connection, connection.begin() as transaction:
        with Session(bind=connection, join_transaction_mode="create_savepoint") as db:
            organization = Organization(name=f"Assign test {uuid4()}", status="approved")
            db.add(organization)
            db.flush()
            project = Project(name="Assign test", organization_id=organization.id)
            db.add(project)
            db.flush()
            campaign = Campaign(
                project_id=project.id,
                name="Assign test",
                bbox_west=0,
                bbox_south=0,
                bbox_east=10,
                bbox_north=10,
                labels=[{"id": 1, "name": "L1", "geometry_type": "point"}],
            )
            annotator, newcomer = (
                User(issuer="assign-test", external_uid=str(uuid4()), email=f"{uuid4().hex}@x.test")
                for _ in range(2)
            )
            db.add_all([campaign, annotator, newcomer])
            db.flush()
            task_set = TaskSet(campaign_id=campaign.id, name="Set")
            db.add(task_set)
            db.flush()
            db.add(ProjectUser(user_id=newcomer.id, project_id=project.id, is_admin=False))
            tasks = [
                Task(
                    campaign_id=campaign.id,
                    task_set_id=task_set.id,
                    annotation_number=n,
                    geometry=ewkt(f"POINT({n} {n})"),
                    raw_source_data={"id": n},
                )
                for n in (1, 2)
            ]
            db.add_all(tasks)
            db.flush()
            db.add(TaskAssignment(task_id=tasks[0].id, user_id=annotator.id, is_review=False))
            db.flush()

            result = assign_tasks_to_users(
                db,
                campaign.id,
                AssignTasksToUsersRequest(
                    strategy="explicit",
                    task_assignments={task.id: [newcomer.id] for task in tasks},
                    assigned_tasks_role="reviewer",
                ),
            )

            roles = dict(
                db.execute(
                    select(TaskAssignment.task_id, TaskAssignment.is_review).where(
                        TaskAssignment.user_id == newcomer.id
                    )
                ).all()
            )
            assert roles == {tasks[0].id: True, tasks[1].id: False}
            assert (result.total_assigned, result.reviewers_assigned) == (2, 1)
        transaction.rollback()
