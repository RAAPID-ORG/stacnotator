"""Field definitions for campaign custom forms.

A campaign's form is an ordered list of fields stored as JSONB on
data.campaigns.form_fields. The built-in label select is NOT part of this
list; it stays a separate concept (campaigns.labels).
"""

import re
import unicodedata
from datetime import date
from itertools import pairwise
from typing import Annotated, Literal

from pydantic import (
    AfterValidator,
    BaseModel,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

ShortName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]


class FormFieldOption(BaseModel):
    id: int
    name: ShortName


class FormFieldBase(BaseModel):
    id: int
    title: ShortName
    description: str | None = Field(default=None, max_length=2000)
    required: bool = False


def _validate_unique_option_ids(options: list[FormFieldOption]) -> list[FormFieldOption]:
    ids = [option.id for option in options]
    if len(ids) != len(set(ids)):
        raise ValueError("option ids must be unique")
    return options


class _OptionsFormField(FormFieldBase):
    options: list[FormFieldOption] = Field(min_length=1, max_length=200)

    _unique_options = field_validator("options")(_validate_unique_option_ids)


class CategoryFormField(_OptionsFormField):
    type: Literal["category", "multicategory"]


def _iso_day(value: str) -> str:
    return date.fromisoformat(value).isoformat()


IsoDay = Annotated[str, AfterValidator(_iso_day)]


class TimelinePeriod(BaseModel):
    start: IsoDay
    end: IsoDay
    name: str | None = Field(default=None, max_length=60)

    @model_validator(mode="after")
    def _start_before_end(self) -> "TimelinePeriod":
        if self.start > self.end:
            raise ValueError("a period must not start after it ends")
        return self


class TimelineOption(FormFieldOption):
    """What a mark on a timeline can be. An option is marked as a period unless
    it is a `single_date`, which is marked as one day."""

    single_date: bool = False


class TimelineFormField(FormFieldBase):
    """Dates and periods along time, each given one of the options. Without
    `periods` the annotator marks them freely (green-up and harvest, the
    segments of a disturbance history); with `periods` the campaign fixes them
    and each takes one answer (the land cover of every year)."""

    type: Literal["timeline"]
    options: list[TimelineOption] = Field(min_length=1, max_length=200)
    periods: list[TimelinePeriod] | None = Field(default=None, min_length=1, max_length=100)

    @property
    def period_spans(self) -> set[tuple[str, str]] | None:
        if self.periods is None:
            return None
        return {(period.start, period.end) for period in self.periods}

    _unique_options = field_validator("options")(_validate_unique_option_ids)

    @field_validator("periods")
    @classmethod
    def _periods_in_order(cls, periods: list[TimelinePeriod] | None) -> list[TimelinePeriod] | None:
        if periods is None:
            return None
        ordered = sorted(periods, key=lambda period: (period.start, period.end))
        if any(a.end >= b.start for a, b in pairwise(ordered)):
            raise ValueError("periods must not overlap")
        return ordered


class NumberFormField(FormFieldBase):
    type: Literal["number"]
    number_type: Literal["int", "float"] = "float"
    min: float | None = None
    max: float | None = None
    step: float | None = None
    slider: bool = False

    @model_validator(mode="after")
    def check_bounds(self) -> "NumberFormField":
        if self.min is not None and self.max is not None and self.min > self.max:
            raise ValueError("min must not exceed max")
        if self.slider and (self.min is None or self.max is None):
            raise ValueError("slider rendering requires both min and max")
        return self


class TextFormField(FormFieldBase):
    type: Literal["text"]
    multiline: bool = False


class DateFormField(FormFieldBase):
    type: Literal["date", "daterange"]


FormField = Annotated[
    CategoryFormField | TimelineFormField | NumberFormField | TextFormField | DateFormField,
    Field(discriminator="type"),
]


_DIACRITICS = re.compile("[\u0300-\u036f]")


def form_field_slug(title: str) -> str:
    unaccented = _DIACRITICS.sub("", unicodedata.normalize("NFKD", title.lower()))
    return re.sub(r"[\W_]+", "_", unaccented).strip("_") or "field"


def validate_form_fields(fields: list[FormField]) -> None:
    if len(fields) > 100:
        raise ValueError("a form may not have more than 100 fields")
    ids = [field.id for field in fields]
    if len(ids) != len(set(ids)):
        raise ValueError("duplicate field id in form fields")
    slugs = [form_field_slug(field.title) for field in fields]
    if len(slugs) != len(set(slugs)):
        raise ValueError("duplicate field slug in form fields")
