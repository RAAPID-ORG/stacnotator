"""Validation of the partial area fraction breakdown submitted with a task answer."""

import pytest
from pydantic import ValidationError

from src.annotation.schemas import LabelFraction, TaskAnswerCreate, normalize_label_fractions


def _fraction(label_id: int, fraction: float, lon: float = 10.0, lat: float = 50.0):
    return LabelFraction(label_id=label_id, fraction=fraction, probe={"lon": lon, "lat": lat})


def test_none_or_empty_stores_nothing():
    assert normalize_label_fractions(None, 1) is None
    assert normalize_label_fractions([], 1) is None


def test_valid_mix_is_stored_largest_first():
    stored = normalize_label_fractions([_fraction(2, 0.3), _fraction(1, 0.7)], 1)
    assert [f["label_id"] for f in stored] == [1, 2]
    assert stored[0]["probe"] == {"lon": 10.0, "lat": 50.0}


def test_rounding_slack_is_accepted():
    assert normalize_label_fractions(
        [_fraction(1, 0.34), _fraction(2, 0.33), _fraction(3, 0.33)], 1
    )
    assert normalize_label_fractions([_fraction(1, 0.335), _fraction(2, 0.67)], 2)


@pytest.mark.parametrize(
    ("fractions", "label_id", "message"),
    [
        ([_fraction(1, 1.0)], 1, "at least two"),
        ([_fraction(1, 0.5), _fraction(1, 0.5)], 1, "only once"),
        ([_fraction(1, 0.5), _fraction(2, 0.2)], 1, "add up to 1"),
        ([_fraction(1, 0.7), _fraction(2, 0.3)], 2, "largest fraction"),
        ([_fraction(1, 0.7), _fraction(2, 0.3)], None, "dominant"),
    ],
)
def test_inconsistent_breakdowns_are_rejected(fractions, label_id, message):
    with pytest.raises(ValueError, match=message):
        normalize_label_fractions(fractions, label_id)


def test_tie_accepts_either_label():
    for label_id in (1, 2):
        assert normalize_label_fractions([_fraction(1, 0.5), _fraction(2, 0.5)], label_id)


def test_probe_coordinates_are_range_checked():
    with pytest.raises(ValidationError):
        _fraction(1, 0.5, lon=200)
    with pytest.raises(ValidationError):
        LabelFraction(label_id=1, fraction=1.5, probe={"lon": 0, "lat": 0})


def test_task_answer_accepts_fractions():
    answer = TaskAnswerCreate(
        label_id=1,
        label_fractions=[
            {"label_id": 1, "fraction": 0.6, "probe": {"lon": 1, "lat": 2}, "distance": 0.1},
            {"label_id": 2, "fraction": 0.4, "probe": {"lon": 3, "lat": 4}, "distance": 0.15},
        ],
    )
    assert len(answer.label_fractions) == 2
