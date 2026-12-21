"""Validation and normalization of submitted form values.

Functional core: no DB, no HTTP. Callers translate FormValidationError
into a 400 response.
"""

import math
from datetime import date

from pydantic import TypeAdapter

from src.campaigns.form_fields import (
    CategoryFormField,
    DateFormField,
    FieldExtra,
    FormField,
    NumberFormField,
    TextFormField,
    TimelineFormField,
)
from src.campaigns.models import Campaign

MAX_TIMELINE_ENTRIES = 200
MAX_FIELD_COMMENT_LENGTH = 2000
FIELD_CONFIDENCE_RANGE = range(1, 6)


def extra_key(field_id: int, extra: FieldExtra) -> str:
    """Where a field's comment or confidence sits in the form values: beside
    the field's own answer, under its id and the extra's name."""
    return f"{field_id}:{extra}"


FORM_FIELDS_ADAPTER: TypeAdapter[list[FormField]] = TypeAdapter(list[FormField])


def campaign_form_fields(campaign: Campaign) -> list[FormField]:
    return FORM_FIELDS_ADAPTER.validate_python(campaign.form_fields)


class FormValidationError(ValueError):
    def __init__(self, message: str):
        super().__init__(message)
        self.message = message


def _parse_iso_date(raw: object, field_title: str) -> str:
    if not isinstance(raw, str):
        raise FormValidationError(f"'{field_title}' expects an ISO date string")
    try:
        return date.fromisoformat(raw).isoformat()
    except ValueError as exc:
        raise FormValidationError(f"'{field_title}' has an invalid date: {raw}") from exc


def _parse_date_range(raw: object, field_title: str) -> tuple[str, str]:
    if not isinstance(raw, dict) or not {"start", "end"} <= set(raw):
        raise FormValidationError(f"'{field_title}' expects {{start, end}}")
    start = _parse_iso_date(raw["start"], field_title)
    end = _parse_iso_date(raw["end"], field_title)
    if start > end:
        raise FormValidationError(f"'{field_title}' start must not be after end")
    return start, end


def _validate_timeline(field: TimelineFormField, raw: object) -> list[dict] | None:
    """Entries come back ordered by date with repeats dropped, so two annotators
    who marked the same things store the same value."""
    if not isinstance(raw, list) or len(raw) > MAX_TIMELINE_ENTRIES:
        raise FormValidationError(
            f"'{field.title}' expects a list of at most {MAX_TIMELINE_ENTRIES} entries"
        )
    option_ids = {option.id for option in field.options}
    entries: set[tuple[str, str, int]] = set()
    for item in raw:
        if not isinstance(item, dict) or set(item) != {"start", "end", "option"}:
            raise FormValidationError(f"'{field.title}' entries expect {{start, end, option}}")
        option = item["option"]
        if isinstance(option, bool) or not isinstance(option, int) or option not in option_ids:
            raise FormValidationError(f"'{field.title}' has an unknown option: {option}")
        entries.add((*_parse_date_range(item, field.title), option))
    if field.period_spans is not None:
        _check_period_answers(field, field.period_spans, entries)
    return [
        {"start": start, "end": end, "option": option} for start, end, option in sorted(entries)
    ] or None


def _check_period_answers(
    field: TimelineFormField, spans: set[tuple[str, str]], entries: set[tuple[str, str, int]]
) -> None:
    answered = [(start, end) for start, end, _ in entries]
    if not spans.issuperset(answered):
        raise FormValidationError(f"'{field.title}' only takes answers for its own periods")
    if len(set(answered)) != len(answered):
        raise FormValidationError(f"'{field.title}' takes one answer per period")


def _is_answered(field: FormField, value: object) -> bool:
    """A timeline with fixed periods is answered once every period is."""
    if isinstance(field, TimelineFormField) and field.periods is not None:
        return isinstance(value, list) and len(value) == len(field.periods)
    return value is not None


def _validate_number(field: NumberFormField, raw: object) -> int | float | None:
    if isinstance(raw, bool) or not isinstance(raw, int | float):
        raise FormValidationError(f"'{field.title}' expects a number")
    if not math.isfinite(raw):
        raise FormValidationError(f"'{field.title}' must be a finite number")
    if field.number_type == "int":
        if isinstance(raw, float):
            if not raw.is_integer():
                raise FormValidationError(f"'{field.title}' expects an integer")
            raw = int(raw)
    else:
        raw = float(raw)
    if (field.min is not None and raw < field.min) or (field.max is not None and raw > field.max):
        raise FormValidationError(f"'{field.title}' is out of range")
    return raw


def _validate_category(field: CategoryFormField, raw: object) -> int | list[int] | None:
    option_ids = {option.id for option in field.options}
    if field.type == "category":
        if isinstance(raw, bool) or not isinstance(raw, int):
            raise FormValidationError(f"'{field.title}' expects an option id")
        if raw not in option_ids:
            raise FormValidationError(f"'{field.title}' has an unknown option: {raw}")
        return raw
    if not isinstance(raw, list) or any(isinstance(v, bool) or not isinstance(v, int) for v in raw):
        raise FormValidationError(f"'{field.title}' expects a list of option ids")
    if len(raw) != len(set(raw)):
        raise FormValidationError(f"'{field.title}' contains duplicate options")
    unknown = [v for v in raw if v not in option_ids]
    if unknown:
        raise FormValidationError(f"'{field.title}' has unknown options: {unknown}")
    return sorted(raw) if raw else None


def _validate_one(field: FormField, raw: object) -> object | None:
    if isinstance(field, CategoryFormField):
        return _validate_category(field, raw)
    if isinstance(field, TimelineFormField):
        return _validate_timeline(field, raw)
    if isinstance(field, NumberFormField):
        return _validate_number(field, raw)
    if isinstance(field, TextFormField):
        if not isinstance(raw, str):
            raise FormValidationError(f"'{field.title}' expects text")
        stripped = raw.strip()
        max_length = 5000 if field.multiline else 500
        if len(stripped) > max_length:
            raise FormValidationError(f"'{field.title}' is too long (max {max_length} characters)")
        return stripped or None
    if isinstance(field, DateFormField) and field.type == "date":
        return _parse_iso_date(raw, field.title)
    if not isinstance(raw, dict) or set(raw) != {"start", "end"}:
        raise FormValidationError(f"'{field.title}' expects {{start, end}}")
    start, end = _parse_date_range(raw, field.title)
    return {"start": start, "end": end}


def _validate_extra(field: FormField, extra: str, raw: object) -> object | None:
    if extra == "comment":
        if not isinstance(raw, str):
            raise FormValidationError(f"The comment on '{field.title}' expects text")
        stripped = raw.strip()
        if len(stripped) > MAX_FIELD_COMMENT_LENGTH:
            raise FormValidationError(
                f"The comment on '{field.title}' is too long "
                f"(max {MAX_FIELD_COMMENT_LENGTH} characters)"
            )
        return stripped or None
    if isinstance(raw, bool) or not isinstance(raw, int) or raw not in FIELD_CONFIDENCE_RANGE:
        raise FormValidationError(
            f"The confidence on '{field.title}' expects a whole number from "
            f"{FIELD_CONFIDENCE_RANGE.start} to {FIELD_CONFIDENCE_RANGE.stop - 1}"
        )
    return raw


def validate_form_values(
    fields: list[FormField], form_values: dict | None, *, enforce_required: bool
) -> dict | None:
    if form_values is not None and not isinstance(form_values, dict):
        raise FormValidationError("form values must be an object")
    fields_by_key = {str(field.id): field for field in fields}
    normalized: dict = {}
    for key, raw in (form_values or {}).items():
        field_key, _, extra = str(key).partition(":")
        field = fields_by_key.get(field_key)
        if field is None or extra not in ("", "comment", "confidence"):
            raise FormValidationError(f"unknown form field id: {key}")
        if raw is None:
            continue
        value = _validate_extra(field, extra, raw) if extra else _validate_one(field, raw)
        if value is not None:
            normalized[str(key)] = value
    if enforce_required:
        missing = [
            field.title
            for field in fields
            if field.required and not _is_answered(field, normalized.get(str(field.id)))
        ]
        if missing:
            raise FormValidationError(f"required form fields missing: {', '.join(missing)}")
    return normalized or None
