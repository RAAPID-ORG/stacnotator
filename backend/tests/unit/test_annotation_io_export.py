"""Unit tests for the pure export core in annotation/export.py.

These exercise the public ``build_export_records`` seam - no DB session - so
the status/conflict logic that used to be reached through private helpers is
now pinned through the records it actually emits. They mirror the same
policy-aware rule the live task-list/annotate API uses
(``compute_task_status_value`` in schemas.py): exports must not regress to
pre-policy status/conflict semantics just because they take a different,
N+1-avoiding code path over already-loaded ORM objects.

DB-free per repo convention: campaign/tasks/annotations are SimpleNamespace
stand-ins.
"""

import json
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import HTTPException

from src.annotation.constants import (
    TASK_STATUS_CONFLICTING,
    TASK_STATUS_DONE,
    TASK_STATUS_PARTIAL,
)
from src.annotation.export import build_export_records


def _campaign():
    return SimpleNamespace(label_names={}, form_fields=[])


def _task(*, task_id=1, annotation_number=1, assignments=None):
    return SimpleNamespace(
        id=task_id,
        annotation_number=annotation_number,
        assignments=assignments or [],
        raw_source_data=None,
    )


def _annotation(
    *,
    label_id=None,
    outcome=None,
    created_by_user_id=None,
    is_authoritative=False,
    counts_toward_completion=None,
    task=None,
    origin_task=None,
    slice_comments=None,
    active_seconds=None,
    label_fractions=None,
):
    return SimpleNamespace(
        id=1,
        active_seconds=active_seconds,
        source_id=None,
        label_id=label_id,
        outcome=outcome or (("labelled" if label_id is not None else "skipped") if task else None),
        created_by_user_id=created_by_user_id or uuid4(),
        is_authoritative=is_authoritative,
        counts_toward_completion=counts_toward_completion,
        comment=None,
        slice_comments=slice_comments,
        label_fractions=label_fractions,
        confidence=None,
        flagged_for_review=False,
        flag_comment=None,
        created_at=None,
        form_values=None,
        imagery_source_name=None,
        imagery_start_date=None,
        imagery_end_date=None,
        geometry=None,
        task=task,
        task_id=task.id if task else None,
        origin_task=origin_task,
        output_of_task=None,
    )


def _records(annotations, *, merge_on_agreement=False):
    records, _canonical, _columns = build_export_records(
        annotations=annotations,
        campaign=_campaign(),
        user_name_map={},
        merge_on_agreement=merge_on_agreement,
        include_geometry_wkt=False,
    )
    return records


class TestTaskStatusInExportRecords:
    """``stacnotator_task_status`` on emitted records reflects the shared
    ``compute_task_status_value`` rule applied over already-loaded objects."""

    def test_standalone_annotation_has_no_task_status(self):
        record = _records([_annotation(label_id=1)])[0]
        assert record.get("stacnotator_task_status") is None

    def test_standalone_annotation_exports_its_origin_task(self):
        origin = _task(task_id=7, annotation_number=42)
        with_origin = _records([_annotation(label_id=1, origin_task=origin)])[0]
        without_origin = _records([_annotation(label_id=1)])[0]
        assert with_origin["stacnotator_origin_task_id"] == 7
        assert with_origin["stacnotator_origin_annotation_number"] == 42
        assert without_origin["stacnotator_origin_task_id"] is None

    def test_conflicting_labels_from_two_assignees_is_conflicting(self):
        user_a, user_b = uuid4(), uuid4()
        task = _task(
            assignments=[
                SimpleNamespace(user_id=user_a, is_review=False),
                SimpleNamespace(user_id=user_b, is_review=False),
            ]
        )
        anns = [
            _annotation(
                label_id=1, created_by_user_id=user_a, counts_toward_completion=True, task=task
            ),
            _annotation(
                label_id=2, created_by_user_id=user_b, counts_toward_completion=True, task=task
            ),
        ]

        record = _records(anns)[0]
        assert record["stacnotator_task_status"] == TASK_STATUS_CONFLICTING

    def test_non_counting_extra_label_does_not_manufacture_conflict(self):
        """A member's extra label on an assigned task (allowed by
        assigned_tasks but not counted per complete_assigned) must not turn an
        otherwise-resolved task into a false conflict in the export - the
        counts_toward_completion flags must reach compute_task_status_value."""
        assignee = uuid4()
        extra_labeler = uuid4()
        task = _task(assignments=[SimpleNamespace(user_id=assignee, is_review=False)])
        anns = [
            _annotation(
                label_id=1, created_by_user_id=assignee, counts_toward_completion=True, task=task
            ),
            _annotation(
                label_id=2,
                created_by_user_id=extra_labeler,
                counts_toward_completion=False,
                task=task,
            ),
        ]

        record = _records(anns)[0]
        assert record["stacnotator_task_status"] == TASK_STATUS_DONE

    def test_review_assignment_is_passed_through(self):
        """is_review must reach compute_task_status_value - dropping it would
        silently treat a review slot as an ordinary primary assignee slot."""
        primary = uuid4()
        reviewer = uuid4()
        task = _task(
            assignments=[
                SimpleNamespace(user_id=primary, is_review=False),
                SimpleNamespace(user_id=reviewer, is_review=True),
            ]
        )
        anns = [
            _annotation(
                label_id=1, created_by_user_id=primary, counts_toward_completion=True, task=task
            ),
        ]

        # Review slot unfilled -> partial, not done (would be "done" if the
        # review assignment were dropped, since there'd be only one assignee).
        record = _records(anns)[0]
        assert record["stacnotator_task_status"] == TASK_STATUS_PARTIAL


class TestMergeOnAgreementConflictGuard:
    """A merge-on-agreement export rejects tasks with disagreeing counting
    labels, listing the human-readable annotation_number in the 400 detail."""

    def test_two_distinct_counting_labels_is_rejected(self):
        user_a, user_b = uuid4(), uuid4()
        task = _task(annotation_number=42)
        anns = [
            _annotation(
                label_id=1, created_by_user_id=user_a, counts_toward_completion=True, task=task
            ),
            _annotation(
                label_id=2, created_by_user_id=user_b, counts_toward_completion=True, task=task
            ),
        ]

        with pytest.raises(HTTPException) as exc:
            _records(anns, merge_on_agreement=True)
        assert exc.value.status_code == 400
        assert "#42" in exc.value.detail

    def test_non_counting_label_excluded_from_conflict_check(self):
        """Only one of the two differing labels counts - with the non-counting
        one excluded, there's just a single counting label, so no conflict and
        the merge is allowed."""
        user_a, user_b = uuid4(), uuid4()
        task = _task(annotation_number=7)
        anns = [
            _annotation(
                label_id=1, created_by_user_id=user_a, counts_toward_completion=True, task=task
            ),
            _annotation(
                label_id=2, created_by_user_id=user_b, counts_toward_completion=False, task=task
            ),
        ]

        # Does not raise.
        assert _records(anns, merge_on_agreement=True)

    def test_unset_flag_does_not_count(self):
        """Only an explicit True counts: two disagreeing labels whose flag was
        never attached (None) cannot manufacture a conflict."""
        user_a, user_b = uuid4(), uuid4()
        task = _task(annotation_number=9)
        anns = [
            _annotation(label_id=1, created_by_user_id=user_a, task=task),
            _annotation(label_id=2, created_by_user_id=user_b, task=task),
        ]

        # Does not raise.
        assert _records(anns, merge_on_agreement=True)

    def test_authoritative_label_present_skips_conflict(self):
        user_a, user_b = uuid4(), uuid4()
        task = _task(annotation_number=3)
        anns = [
            _annotation(
                label_id=1,
                created_by_user_id=user_a,
                counts_toward_completion=True,
                is_authoritative=True,
                task=task,
            ),
            _annotation(
                label_id=2, created_by_user_id=user_b, counts_toward_completion=True, task=task
            ),
        ]

        # Authoritative label resolves the task -> no conflict, merge allowed.
        assert _records(anns, merge_on_agreement=True)

    def test_merged_row_speaks_for_the_counting_answer(self):
        """A non-counting answer listed first must not become the task's label."""
        task = _task(annotation_number=5)
        anns = [
            _annotation(label_id=2, counts_toward_completion=False, task=task),
            _annotation(label_id=1, counts_toward_completion=True, task=task),
        ]

        [record] = _records(anns, merge_on_agreement=True)
        assert record["stacnotator_label_id"] == 1

    def test_merged_row_takes_the_authoritative_answer(self):
        task = _task(annotation_number=6)
        anns = [
            _annotation(label_id=2, counts_toward_completion=True, task=task),
            _annotation(
                label_id=1, counts_toward_completion=True, is_authoritative=True, task=task
            ),
        ]

        [record] = _records(anns, merge_on_agreement=True)
        assert record["stacnotator_label_id"] == 1


class TestDrawTaskAnswers:
    """A draw task is answered by its outcome, not a label."""

    def _drawn_pair(self):
        task = _task()
        return [
            _annotation(outcome="drawn", counts_toward_completion=True, task=task),
            _annotation(outcome="drawn", counts_toward_completion=True, task=task),
        ]

    def test_two_drawn_answers_merge_into_one_row(self):
        records = _records(self._drawn_pair(), merge_on_agreement=True)
        assert len(records) == 1
        assert records[0]["stacnotator_annotator_count"] == 2
        assert records[0]["stacnotator_outcome"] == "drawn"

    def test_unmerged_rows_count_both_annotators(self):
        records = _records(self._drawn_pair())
        assert [r["stacnotator_annotator_count"] for r in records] == [2, 2]


class TestLabelFractionsExport:
    """A mixed pixel's breakdown exports as one JSON cell; a plain label has none."""

    FRACTIONS = [
        {"label_id": 1, "fraction": 0.7, "probe": {"lon": 10.0, "lat": 50.0}, "distance": 0.1},
        {"label_id": 2, "fraction": 0.3, "probe": {"lon": 10.1, "lat": 50.1}, "distance": 0.2},
    ]

    def test_plain_label_has_no_fractions(self):
        [record] = _records([_annotation(label_id=1)])
        assert record["stacnotator_label_fractions"] is None

    def test_mixed_answer_exports_each_share_with_its_probe(self):
        [record] = _records([_annotation(label_id=1, label_fractions=self.FRACTIONS)])
        cell = json.loads(record["stacnotator_label_fractions"])
        assert [(f["label_id"], f["fraction"]) for f in cell] == [(1, 0.7), (2, 0.3)]
        assert (cell[1]["probe_lon"], cell[1]["probe_lat"]) == (10.1, 50.1)
        assert cell[0]["distance"] == 0.1

    def test_merged_row_takes_the_canonical_breakdown(self):
        task = _task()
        anns = [
            _annotation(
                label_id=1,
                counts_toward_completion=True,
                task=task,
                label_fractions=self.FRACTIONS,
            ),
            _annotation(label_id=1, counts_toward_completion=True, task=task),
        ]
        records = _records(anns, merge_on_agreement=True)
        assert len(records) == 1
        assert "stacnotator_label_fractions" in records[0]
