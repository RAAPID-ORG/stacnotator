from datetime import UTC, datetime

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from src.announcements.models import Announcement
from src.announcements.schedule import is_live
from src.announcements.schemas import AnnouncementIn
from src.auth.models import User


def list_announcements(db: Session) -> list[Announcement]:
    """Every announcement, newest first. There are only ever a handful."""
    return list(db.scalars(select(Announcement).order_by(Announcement.created_at.desc())))


def live_announcements(db: Session) -> list[Announcement]:
    now = datetime.now(UTC)
    return [a for a in list_announcements(db) if is_live(a.starts_at, a.ends_at, now)]


def create_announcement(db: Session, body: AnnouncementIn, user: User) -> Announcement:
    announcement = Announcement(**body.model_dump(), created_by_user_id=user.id)
    db.add(announcement)
    db.commit()
    return announcement


def _get(db: Session, announcement_id: int) -> Announcement:
    announcement = db.get(Announcement, announcement_id)
    if announcement is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Announcement not found")
    return announcement


def replace_announcement(db: Session, announcement_id: int, body: AnnouncementIn) -> Announcement:
    announcement = _get(db, announcement_id)
    for field, value in body.model_dump().items():
        setattr(announcement, field, value)
    db.commit()
    return announcement


def delete_announcement(db: Session, announcement_id: int) -> None:
    db.delete(_get(db, announcement_id))
    db.commit()
