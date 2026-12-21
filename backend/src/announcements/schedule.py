"""When an announcement is on show. Functional core: no DB."""

from datetime import datetime


def is_live(starts_at: datetime | None, ends_at: datetime | None, now: datetime) -> bool:
    """From its start up to, not including, its end; an open side has no limit."""
    return (starts_at is None or starts_at <= now) and (ends_at is None or now < ends_at)
