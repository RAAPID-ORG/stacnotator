"""Liveness protocol for background runs.

Long-running background work executes on daemon threads inside web workers -
and web workers are disposable: gunicorn recycles them after --max-requests,
and the platform can kill them any time (deploy, scale, OOM). A killed worker
takes its threads with it, which would leave the run's status column stuck at
"registering" forever.

This module is mechanism only; it knows nothing about which runs exist. A
domain that owns background work declares a ``StatusField`` (the table its
status, heartbeat and errors columns live on, plus the user-facing message
shown when a dead run is swept) and drives it with:

- ``begin_status_run``: status = "registering" plus a fresh heartbeat, in the
  caller's transaction, committed before the spawn.
- ``run_status_run``: executes the work with its own session, refreshes the
  heartbeat while it runs, and flips the status to ready/failed via
  ``finish_status_run`` when it completes; ``spawn_status_run`` does that on a
  daemon thread.
- ``claim_pending_runs``: a run left owed ("pending", by a migration that dropped
  what the run makes) is claimed by exactly one booting worker, which starts it.
- ``fail_stale_status_runs``: the recovery sweep - a run still "registering"
  whose heartbeat stopped belongs to a dead worker and is flipped to "failed".
- ``requeue_stale_runs``: the boot-time sweep for a run that can simply start
  again - it goes back to "pending" for the worker to claim instead.
  Liveness is judged by the absence of writes, so recovery needs no
  cooperation from the dead process; a run wrongly flipped during a long DB
  outage self-corrects when its finish_status_run overwrites the status.
"""

import json
import logging
import threading
from collections.abc import Callable, Iterable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass

from sqlalchemy import func, text
from sqlalchemy.orm import DeclarativeBase, Session

from src.database import SessionLocal

logger = logging.getLogger(__name__)

HEARTBEAT_INTERVAL_SECONDS = 30.0
# Six missed beats. Generous enough that a slow beat write never trips it,
# small enough that a user watching the polling UI is unblocked quickly.
STALE_AFTER_SECONDS = 180.0


@dataclass(frozen=True)
class StatusField:
    """One kind of background run: where its status lives and what a swept run says.

    Table and column names cannot be bound as query parameters, so this module's
    statements interpolate them. Construction therefore checks every name against
    the real mapped table: a StatusField that could carry anything else into SQL
    simply cannot be built. Every instance is a module-level constant, so a bad
    name is a startup failure rather than something a background thread discovers
    at 3am.
    """

    model: type[DeclarativeBase]
    status_column: str
    heartbeat_column: str
    errors_column: str
    interrupted_error: str
    active_status: str = "registering"

    def __post_init__(self) -> None:
        columns = self.model.__table__.columns.keys()
        for name in (self.status_column, self.heartbeat_column, self.errors_column):
            if name not in columns:
                raise ValueError(f"{name!r} is not a column on {self.table}")

    @property
    def table(self) -> str:
        """Schema-qualified, which is what a Table renders as."""
        return str(self.model.__table__)


def begin_status_run(row, field: StatusField) -> None:
    """Mark a run as starting: status = "registering" plus a fresh heartbeat.

    Must happen in the caller's transaction, committed before spawn_status_run,
    so no observer can ever see "registering" without a heartbeat to judge it by.
    """
    setattr(row, field.status_column, field.active_status)
    setattr(row, field.heartbeat_column, func.now())


def _stamp_heartbeat(row_id: int, field: StatusField) -> None:
    """One beat, on its own short-lived connection so the pool is never held."""
    db = SessionLocal()
    try:
        db.execute(
            text(f"UPDATE {field.table} SET {field.heartbeat_column} = now() WHERE id = :id"),
            {"id": row_id},
        )
        db.commit()
    except Exception:
        logger.warning("Heartbeat write failed for %s %d", field.table, row_id, exc_info=True)
    finally:
        db.close()


@contextmanager
def heartbeat(row_id: int, field: StatusField) -> Iterator[None]:
    """Keep the run's heartbeat fresh for as long as the with-block executes.

    Stamps once on entry, then every HEARTBEAT_INTERVAL_SECONDS from a side
    thread. The side thread is a daemon: if the worker dies, the beat stops
    with it - that silence is exactly what fail_stale_status_runs detects.
    """
    stop = threading.Event()

    def _beat() -> None:
        while not stop.wait(HEARTBEAT_INTERVAL_SECONDS):
            _stamp_heartbeat(row_id, field)

    _stamp_heartbeat(row_id, field)
    thread = threading.Thread(
        target=_beat, daemon=True, name=f"heartbeat-{field.status_column}-{row_id}"
    )
    thread.start()
    try:
        yield
    finally:
        stop.set()
        thread.join(timeout=5)


def finish_status_run(
    db: Session,
    row_id: int,
    *,
    field: StatusField,
    status: str,
    errors: list[dict],
) -> None:
    """Atomically flip a run's status column and append to its errors column.

    Two runs can finish the same row around the same time. A read-modify-write
    on the errors column (read the list, append in Python, write the whole list
    back) lets whichever thread commits second silently overwrite the other's
    errors. This does the append inside the UPDATE itself, so both threads'
    errors survive no matter which commits first - the single writer of that
    column is this statement.

    Does not commit; the caller commits alongside whatever else it writes in
    the same transaction.
    """
    # SessionLocal runs with autoflush=False: flush any ORM writes already staged
    # on this session, or this Core statement could run without seeing them.
    db.flush()
    db.execute(
        text(
            f"UPDATE {field.table} "
            f"SET {field.errors_column} = coalesce({field.errors_column}, '[]'::jsonb) "
            "        || cast(:new_errors AS jsonb), "
            # A retry may cover only one source and leave other errors unresolved.
            f"    {field.status_column} = CASE WHEN {field.errors_column} -> 0 IS NOT NULL "
            "        THEN 'failed' ELSE :status END "
            "WHERE id = :row_id"
        ),
        {
            "new_errors": json.dumps(errors),
            "status": status,
            "row_id": row_id,
        },
    )


def spawn_status_run(
    row_id: int,
    field: StatusField,
    *,
    name: str,
    work: Callable[[Session], list[dict] | None],
    sanitize_error: Callable[[Exception], str],
) -> None:
    """``run_status_run`` on a daemon thread. The caller must have committed
    begin_status_run first."""
    threading.Thread(
        target=run_status_run,
        args=(row_id, field),
        kwargs={"name": name, "work": work, "sanitize_error": sanitize_error},
        daemon=True,
    ).start()


def run_status_run(
    row_id: int,
    field: StatusField,
    *,
    name: str,
    work: Callable[[Session], list[dict] | None],
    sanitize_error: Callable[[Exception], str],
) -> None:
    """Run ``work`` with its own session and heartbeat, then record how it ended.

    ``work`` returns a list of error dicts for partial failures (empty/None =
    success) and raises for a total failure; either way the status column ends
    at ready/failed via finish_status_run. ``sanitize_error`` turns a raised
    exception into the user-facing registration_errors message.
    """
    db = SessionLocal()
    try:
        logger.info("Background %s started for %s %d", name, field.table, row_id)
        with heartbeat(row_id, field):
            errors = work(db) or []
        finish_status_run(
            db,
            row_id,
            field=field,
            status="failed" if errors else "ready",
            errors=errors,
        )
        db.commit()
        if errors:
            logger.warning(
                "Background %s for %s %d finished with %d errors",
                name,
                field.table,
                row_id,
                len(errors),
            )
        else:
            logger.info("Background %s completed for %s %d", name, field.table, row_id)
    except Exception as exc:
        logger.exception("Background %s failed for %s %d", name, field.table, row_id)
        db.rollback()
        try:
            finish_status_run(
                db,
                row_id,
                field=field,
                status="failed",
                errors=[{"error": sanitize_error(exc)}],
            )
            db.commit()
        except Exception:
            logger.warning("Failed to persist %s failure status", name, exc_info=True)
    finally:
        db.close()


def claim_pending_runs(db: Session, field: StatusField) -> list[int]:
    """Move every "pending" run to "registering" with a fresh heartbeat and return
    their ids, for the caller to commit and then spawn. The status guard is inside
    the UPDATE, so of several workers booting at once each run goes to one."""
    return list(
        db.execute(
            text(
                f"UPDATE {field.table} "
                f"SET {field.status_column} = 'registering', "
                f"    {field.heartbeat_column} = now(), "
                f"    {field.errors_column} = NULL "
                f"WHERE {field.status_column} = 'pending' RETURNING id"
            )
        ).scalars()
    )


def _stale(field: StatusField) -> str:
    return (
        f"{field.status_column} = :active_status "
        f"AND ({field.heartbeat_column} IS NULL "
        f"     OR {field.heartbeat_column} < now() - make_interval(secs => :stale))"
    )


def requeue_stale_runs(db: Session, fields: Iterable[StatusField]) -> int:
    """Put dead runs back to "pending", for runs that only do what is still owed
    (registering a missing search), so an interrupted one loses nothing by
    starting over. Called at boot, before the pending runs are claimed; the
    caller commits."""
    requeued = 0
    for field in fields:
        swept = (
            db.execute(
                text(
                    f"UPDATE {field.table} SET {field.status_column} = 'pending' "  # noqa: S608
                    f"WHERE {_stale(field)} RETURNING id"
                ),
                {"stale": STALE_AFTER_SECONDS, "active_status": field.active_status},
            )
            .scalars()
            .all()
        )
        if swept:
            logger.warning(
                "Requeued interrupted %s run(s) for %s %s",
                field.status_column,
                field.table,
                list(swept),
            )
        requeued += len(swept)
    return requeued


def fail_stale_status_runs(
    db: Session, fields: Iterable[StatusField], row_id: int | None = None
) -> int:
    """Flip dead runs ("registering" with a stale or missing heartbeat) to
    "failed" with the field's retry hint appended to its errors column.

    The status guard is inside the UPDATE itself, so concurrent sweeps (several
    workers booting, or a sweep racing the poll endpoint) cannot double-append.
    Returns the number of runs flipped; the caller commits.
    """
    flipped = 0
    for field in fields:
        sql = (
            f"UPDATE {field.table} "
            f"SET {field.errors_column} = coalesce({field.errors_column}, '[]'::jsonb) "
            "        || cast(:interrupted AS jsonb), "
            f"    {field.status_column} = 'failed' "
            f"WHERE {_stale(field)}"
        )
        params: dict = {
            "interrupted": json.dumps([{"error": field.interrupted_error}]),
            "active_status": field.active_status,
            "stale": STALE_AFTER_SECONDS,
        }
        if row_id is not None:
            sql += " AND id = :row_id"
            params["row_id"] = row_id
        swept = db.execute(text(sql + " RETURNING id"), params).scalars().all()
        if swept:
            logger.warning(
                "Swept dead %s run(s) to 'failed' for %s %s",
                field.status_column,
                field.table,
                list(swept),
            )
        flipped += len(swept)
    return flipped
