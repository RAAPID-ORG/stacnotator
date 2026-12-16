from collections.abc import Iterable, Sequence
from datetime import datetime

from sqlalchemy import delete, func, insert, select, update
from sqlalchemy.orm import Session

from src.annotation.constants import CHANGES_OVERLAP, DELETION_RETENTION
from src.annotation.models import DeletedAnnotation
from src.tasks.models import Task


def record_annotation_deletions(
    db: Session, campaign_id: int, annotation_ids: Sequence[int]
) -> None:
    """Tombstone deleted annotations so the changes poll can report them.

    A deletion is the one change that leaves no row for the poll to read, so it
    gets a record of its own in the same transaction as the delete.
    Remove tombstones outside the polling window at the same time.
    """
    if not annotation_ids:
        return
    db.execute(
        insert(DeletedAnnotation),
        [
            {"annotation_id": annotation_id, "campaign_id": campaign_id}
            for annotation_id in annotation_ids
        ],
    )
    db.execute(
        delete(DeletedAnnotation).where(
            DeletedAnnotation.campaign_id == campaign_id,
            DeletedAnnotation.deleted_at < func.now() - DELETION_RETENTION,
        )
    )


def deletion_cursor_expired(since: datetime, now: datetime) -> bool:
    """Whether deletions since ``since`` can still be answered from tombstones."""
    return now - since > DELETION_RETENTION


def get_deleted_annotation_ids(db: Session, campaign_id: int, since: datetime) -> list[int]:
    """Ids tombstoned since ``since``, for the changes poll.

    Reads back a little further than asked for the same reason the changes query
    does: a row is stamped when its transaction runs, not when it commits.
    """
    rows = db.scalars(
        select(DeletedAnnotation.annotation_id).where(
            DeletedAnnotation.campaign_id == campaign_id,
            DeletedAnnotation.deleted_at >= since - CHANGES_OVERLAP,
        )
    ).all()
    return list(rows)


def touch_tasks(db: Session, task_ids: Iterable[int]) -> None:
    """Stamp tasks the task poll should re-read for a change no annotation row
    shows: an assignment added, moved or removed, or an answer deleted."""
    ids = sorted(set(task_ids))
    if ids:
        db.execute(update(Task).where(Task.id.in_(ids)).values(changed_at=func.now()))
