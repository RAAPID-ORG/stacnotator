"""DB-free tests for the pure pieces of campaign duplication."""

from types import SimpleNamespace

from src.campaigns.duplication import _copied_notes, clone_row, plan_copy
from src.imagery.models import ImagerySlice, SliceMosaic
from src.tasks.models import TaskSet


def test_slice_notes_follow_each_copy_without_changing_the_original_or_losing_old_notes():
    original = {"slice_id": 5, "text": "Harvested", "start_date": "2024-01-01"}
    removed = {"slice_id": 2, "text": "Cloudy", "source_name": "Old source"}
    first = _copied_notes([original, removed], {5: 15})
    second = _copied_notes(first, {15: 25})

    assert second == [{**original, "slice_id": 25}, removed]
    assert original["slice_id"] == 5


class TestCloneRow:
    def test_copies_columns_and_applies_overrides(self):
        original = ImagerySlice(
            id=5,
            collection_id=7,
            name="Week 1",
            start_date="2024-01-01",
            end_date="2024-01-07",
            display_order=3,
        )
        copy = clone_row(original, collection_id=70)
        assert copy.id is None
        assert copy.collection_id == 70
        assert (copy.name, copy.start_date, copy.end_date, copy.display_order) == (
            "Week 1",
            "2024-01-01",
            "2024-01-07",
            3,
        )

    def test_primary_key_never_carries_over(self):
        original = TaskSet(id=9, campaign_id=1, name="Round 1")
        copy = clone_row(original, campaign_id=2)
        assert copy.id is None
        assert copy.campaign_id == 2
        assert copy.name == "Round 1"

    def test_a_composite_key_is_data_and_carries_over(self):
        original = SliceMosaic(slice_id=5, provider="mpc", mosaic_id="abc")
        copy = clone_row(original, slice_id=50)
        assert (copy.slice_id, copy.provider, copy.mosaic_id) == (50, "mpc", "abc")


class TestPlanCopy:
    def _campaign(self, project_id=1, organization_id=7):
        return SimpleNamespace(
            name="Sahel 2024",
            project_id=project_id,
            project=SimpleNamespace(id=project_id, organization_id=organization_id),
        )

    def _plan(self, target, *, name="Sahel 2024", **flags):
        campaign = self._campaign()
        campaign.name = name
        return plan_copy(
            campaign,
            target,
            **{
                "include_tasks": True,
                "include_annotations": True,
                "include_user_layouts": True,
                **flags,
            },
        )

    def test_same_project_copies_everything_asked_for(self):
        plan = self._plan(None)

        assert (plan.project_id, plan.name) == (1, "Sahel 2024 (copy)")
        assert (plan.tasks, plan.annotations, plan.assignments, plan.user_layouts) == (
            True,
            True,
            True,
            True,
        )
        assert plan.shared_api_keys is True

    def test_long_names_leave_room_for_the_copy_suffix_only_within_a_project(self):
        name = "ñ" * 255
        first = self._plan(None, name=name).name
        assert first == "ñ" * 248 + " (copy)"
        other = SimpleNamespace(id=2, organization_id=7)
        assert self._plan(other, name=name).name == name

    def test_assignments_can_be_left_behind_while_the_tasks_come_along(self):
        plan = self._plan(None, include_assignments=False)

        assert (plan.tasks, plan.assignments) == (True, False)

    def test_assignments_need_the_tasks_they_sit_on(self):
        assert self._plan(None, include_tasks=False).assignments is False

    def test_the_campaigns_own_project_as_target_is_a_plain_duplicate(self):
        plan = self._plan(SimpleNamespace(id=1, organization_id=7))

        assert (plan.project_id, plan.name) == (1, "Sahel 2024 (copy)")
        assert (plan.annotations, plan.assignments, plan.user_layouts) == (True, True, True)

    def test_another_project_drops_everything_naming_a_user(self):
        plan = self._plan(SimpleNamespace(id=2, organization_id=7))

        assert plan.project_id == 2
        assert (plan.annotations, plan.assignments, plan.user_layouts) == (False, False, False)

    def test_another_project_keeps_the_name_and_the_tasks(self):
        plan = self._plan(SimpleNamespace(id=2, organization_id=7), include_tasks=True)

        assert (plan.name, plan.tasks) == ("Sahel 2024", True)

    def test_tasks_stay_optional_across_projects(self):
        plan = self._plan(SimpleNamespace(id=2, organization_id=7), include_tasks=False)

        assert plan.tasks is False

    def test_same_organization_keeps_the_shared_api_keys(self):
        assert self._plan(SimpleNamespace(id=2, organization_id=7)).shared_api_keys is True

    def test_another_organization_drops_the_shared_api_keys(self):
        assert self._plan(SimpleNamespace(id=2, organization_id=8)).shared_api_keys is False
