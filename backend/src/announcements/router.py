from fastapi import APIRouter, Depends, status
from fastapi.security import HTTPBearer
from sqlalchemy.orm import Session

from src.announcements import service
from src.announcements.schemas import AnnouncementIn, AnnouncementOut
from src.auth.dependencies import require_authenticated_user, require_platform_admin
from src.auth.models import User
from src.database import get_db

bearer = HTTPBearer()  # Using only for adding bearer scheme to Swagger OpenAPI
router = APIRouter(
    prefix="/announcements",
    tags=["Announcements"],
    dependencies=[Depends(bearer), Depends(require_authenticated_user)],
)


@router.get("", response_model=list[AnnouncementOut])
def list_live_announcements(db: Session = Depends(get_db)):
    """The announcements on show right now, for everyone signed in."""
    return service.live_announcements(db)


@router.get("/all", response_model=list[AnnouncementOut])
def list_all_announcements(
    db: Session = Depends(get_db), _: User = Depends(require_platform_admin)
):
    """Every announcement, also scheduled and ended ones (admin only)."""
    return service.list_announcements(db)


@router.post("", response_model=AnnouncementOut, status_code=status.HTTP_201_CREATED)
def create_announcement(
    body: AnnouncementIn,
    db: Session = Depends(get_db),
    user: User = Depends(require_platform_admin),
):
    return service.create_announcement(db, body, user)


@router.put("/{announcement_id}", response_model=AnnouncementOut)
def replace_announcement(
    announcement_id: int,
    body: AnnouncementIn,
    db: Session = Depends(get_db),
    _: User = Depends(require_platform_admin),
):
    return service.replace_announcement(db, announcement_id, body)


@router.delete("/{announcement_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_announcement(
    announcement_id: int,
    db: Session = Depends(get_db),
    _: User = Depends(require_platform_admin),
):
    service.delete_announcement(db, announcement_id)
