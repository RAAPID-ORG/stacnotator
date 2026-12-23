from datetime import UTC, datetime, timedelta

import pytest
from pydantic import ValidationError

from src.announcements.schedule import is_live
from src.announcements.schemas import AnnouncementIn

NOW = datetime(2026, 12, 21, 12, tzinfo=UTC)
HOUR = timedelta(hours=1)


@pytest.mark.parametrize(
    ("starts_at", "ends_at", "live"),
    [
        (None, None, True),
        (NOW - HOUR, None, True),
        (NOW + HOUR, None, False),
        (None, NOW + HOUR, True),
        (None, NOW, False),
        (NOW - HOUR, NOW + HOUR, True),
    ],
)
def test_an_announcement_is_live_from_its_start_until_its_end(starts_at, ends_at, live):
    assert is_live(starts_at, ends_at, NOW) is live


def test_an_announcement_must_start_before_it_ends():
    with pytest.raises(ValidationError, match="start before it ends"):
        AnnouncementIn(message="Maintenance", starts_at=NOW, ends_at=NOW - HOUR)


def test_a_blank_message_is_rejected():
    with pytest.raises(ValidationError):
        AnnouncementIn(message="   ")
