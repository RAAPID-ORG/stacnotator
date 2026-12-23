from datetime import datetime
from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, StringConstraints, model_validator

AnnouncementLevel = Literal["info", "warning"]
Message = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]


class AnnouncementIn(BaseModel):
    """What an admin writes; saving one that exists replaces all of it."""

    message: Message
    level: AnnouncementLevel = "info"
    starts_at: AwareDatetime | None = None
    ends_at: AwareDatetime | None = None

    @model_validator(mode="after")
    def _starts_before_it_ends(self) -> "AnnouncementIn":
        if self.starts_at and self.ends_at and self.starts_at >= self.ends_at:
            raise ValueError("an announcement must start before it ends")
        return self


class AnnouncementOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    message: str
    level: AnnouncementLevel
    starts_at: datetime | None
    ends_at: datetime | None
    created_at: datetime
