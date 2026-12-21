"""Form-value export helpers: column naming and value formatting."""

import pytest
from pydantic import TypeAdapter

from src.annotation.export import FormExportSchema, form_export_columns, format_form_value
from src.campaigns.form_fields import FormField

_ADAPTER: TypeAdapter[list[FormField]] = TypeAdapter(list[FormField])

FIELDS = _ADAPTER.validate_python(
    [
        {
            "id": 1,
            "title": "Crop Type",
            "type": "category",
            "options": [{"id": 1, "name": "Maize"}, {"id": 2, "name": "Wheat"}],
        },
        {
            "id": 2,
            "title": "Damage",
            "type": "multicategory",
            "options": [{"id": 1, "name": "Flood"}, {"id": 2, "name": "Drought"}],
        },
        {"id": 3, "title": "Yield (t/ha)", "type": "number"},
        {"id": 6, "title": "Season", "type": "daterange"},
    ]
)


def test_columns_are_slugged_and_ordered():
    assert form_export_columns(FIELDS) == [
        "stacnotator_field_crop_type",
        "stacnotator_field_damage",
        "stacnotator_field_yield_t_ha",
        "stacnotator_field_season",
    ]


def test_category_formats_to_option_name():
    assert format_form_value(FIELDS[0], 2) == "Wheat"


def test_multicategory_joins_names():
    assert format_form_value(FIELDS[1], [1, 2]) == "Flood; Drought"


def test_daterange_formats_as_interval():
    assert (
        format_form_value(FIELDS[3], {"start": "2026-05-01", "end": "2026-09-30"})
        == "2026-05-01/2026-09-30"
    )


def test_unknown_option_falls_back_to_id():
    assert format_form_value(FIELDS[0], 99) == "99"


def test_category_with_non_int_value_raises():
    with pytest.raises(ValueError, match="Crop Type"):
        format_form_value(FIELDS[0], "Wheat")


def test_multicategory_with_non_list_value_raises():
    with pytest.raises(ValueError, match="Damage"):
        format_form_value(FIELDS[1], 1)


def test_multicategory_with_mixed_list_raises():
    with pytest.raises(ValueError, match="Damage"):
        format_form_value(FIELDS[1], [1, "Drought"])


def test_daterange_with_plain_string_raises():
    with pytest.raises(ValueError, match="Season"):
        format_form_value(FIELDS[3], "2026-05-01")


def test_daterange_with_incomplete_dict_raises():
    with pytest.raises(ValueError, match="Season"):
        format_form_value(FIELDS[3], {"start": "2026-05-01"})


def test_cells_cover_all_fields_with_none_for_unanswered():
    cells = FormExportSchema(FIELDS).cells({"1": 1, "3": 4.2})
    assert cells == {
        "stacnotator_field_crop_type": "Maize",
        "stacnotator_field_damage": None,
        "stacnotator_field_yield_t_ha": 4.2,
        "stacnotator_field_season": None,
    }


def test_cells_handle_null_form_values():
    cells = FormExportSchema(FIELDS).cells(None)
    assert set(cells.values()) == {None}


def test_timeline_lists_each_entry_with_its_option_name():
    (field,) = _ADAPTER.validate_python(
        [
            {
                "id": 7,
                "title": "Phenology",
                "type": "timeline",
                "options": [{"id": 1, "name": "Green-up"}, {"id": 2, "name": "Harvest"}],
            }
        ]
    )
    value = [
        {"start": "2026-03-01", "end": "2026-04-15", "option": 1},
        {"start": "2026-09-10", "end": "2026-09-10", "option": 2},
    ]
    assert format_form_value(field, value) == "2026-03-01/2026-04-15: Green-up; 2026-09-10: Harvest"


def test_a_field_exports_the_comment_and_confidence_it_asks_for():
    fields = _ADAPTER.validate_python(
        [
            {"id": 1, "title": "Yield", "type": "number", "ask_comment": True},
            {"id": 2, "title": "Sown", "type": "date", "ask_confidence": True},
        ]
    )
    cells = FormExportSchema(fields).cells({"1": 4.2, "1:comment": "estimated", "2:confidence": 2})
    assert cells == {
        "stacnotator_field_yield": 4.2,
        "stacnotator_field_yield_comment": "estimated",
        "stacnotator_field_sown": None,
        "stacnotator_field_sown_confidence": 2,
    }
