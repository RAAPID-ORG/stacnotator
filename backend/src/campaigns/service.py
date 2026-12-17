import logging
from collections import Counter
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import ARRAY, Text, cast, delete, exists, func, or_, select, update
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Session, joinedload, selectinload

from src.agents.models import LabellingAgent
from src.annotation.forms import campaign_form_fields
from src.annotation.models import Annotation
from src.auth.models import User
from src.campaigns.form_fields import FormField
from src.campaigns.models import Campaign
from src.campaigns.policy import _reject_anyone_kind_if_private
from src.campaigns.schemas import (
    CampaignListItemOut,
    CampaignSettingsCreate,
    CampaignUpdate,
    LabelBase,
    LabellingPolicy,
    default_labelling_policy,
)
from src.canvas.service import new_default_main_layout
from src.custom_layers.service import revoke_campaign_private_searches
from src.imagery.models import (
    ImageryCollection,
    ImagerySlice,
    ImagerySource,
    ImageryView,
)
from src.imagery.registration import commit_and_register, drop_mosaics
from src.imagery.service import save_imagery_editor_state
from src.projects.access import VISIBILITY_PUBLIC
from src.projects.models import Project
from src.projects.viewer import ViewerStanding
from src.tasks import embeddings
from src.tasks.models import Task, TaskSet
from src.tasks.task_sets import DEFAULT_TASK_SET_NAME
from src.timeseries.service import add_timeseries

logger = logging.getLogger(__name__)


# ============================================================================
# Campaign Management
# ============================================================================


def list_campaigns_with_user_roles(db: Session, user: User) -> list[CampaignListItemOut]:
    """Every campaign the user can open, with their roles on its project."""
    campaigns = db.scalars(
        select(Campaign).options(joinedload(Campaign.project)).order_by(Campaign.created_at.desc())
    ).all()
    standing = ViewerStanding(db, user)
    items = [(campaign, standing.flags(campaign.project)) for campaign in campaigns]
    return [
        CampaignListItemOut.for_viewer(campaign, campaign.project, flags)
        for campaign, flags in items
        if flags.has_access
    ]


# Eager-load options covering every relationship that CampaignOut(+Full) serializes.
# Without these, Pydantic serialization lazy-loads each relationship one row at a
# time - on large campaigns (thousands of slices) that turns a single
# response into thousands of cross-region round-trips.
_CAMPAIGN_FULL_LOAD_OPTIONS = (
    joinedload(Campaign.project),
    selectinload(Campaign.canvas_layouts),
    selectinload(Campaign.time_series),
    selectinload(Campaign.basemaps),
    selectinload(Campaign.custom_maps),
    # Serialized by CampaignOut, so omitting it lazy-loads at serialization time
    # rather than saving a query.
    selectinload(Campaign.vector_layers),
    selectinload(Campaign.imagery_sources).options(
        selectinload(ImagerySource.visualizations),
        selectinload(ImagerySource.collections).options(
            selectinload(ImageryCollection.visualizations),
            selectinload(ImageryCollection.slices).options(
                selectinload(ImagerySlice.mosaics), selectinload(ImagerySlice.templates)
            ),
        ),
    ),
    selectinload(Campaign.imagery_views).options(
        selectinload(ImageryView.canvas_layouts), selectinload(ImageryView.sources)
    ),
)


def get_campaign_summary(db: Session, campaign_id: int) -> Campaign:
    """Load only what `CampaignSummaryOut` serializes: the row and its project.

    Deliberately not `_CAMPAIGN_FULL_LOAD_OPTIONS` - that chain walks the imagery tree
    in about a dozen sequential queries, which the pages using this never read.
    """
    campaign = db.execute(
        select(Campaign).options(joinedload(Campaign.project)).where(Campaign.id == campaign_id)
    ).scalar_one_or_none()
    if not campaign:
        raise HTTPException(status_code=404, detail="Campaign not found")
    return campaign


def get_campaign_full(db: Session, campaign_id: int) -> Campaign:
    """Load a campaign with every relationship that CampaignOut serializes."""
    campaign = (
        db.execute(
            select(Campaign).options(*_CAMPAIGN_FULL_LOAD_OPTIONS).where(Campaign.id == campaign_id)
        )
        .unique()
        .scalar_one_or_none()
    )
    if not campaign:
        raise HTTPException(status_code=404, detail="Campaign not found")
    return campaign


def create_campaign(
    db: Session,
    *,
    name: str,
    project_id: int,
    settings: CampaignSettingsCreate,
    user_id: UUID,
    imagery_editor_state=None,
    timeseries_configs: list | None = None,
    labelling_policy: LabellingPolicy | None = None,
) -> Campaign:
    """
    Create a new campaign with default layout and settings, optionally imagery/timeseries.
    Membership lives on the owning project, not the campaign.

    Args:
        db: Database session
        name: Campaign name
        project_id: Owning project; its is_public flag governs the default
            labelling policy and the 'anyone' audience check
        settings: Campaign configuration settings
        user_id: ID of the creating user (used for imagery editor state)
        imagery_editor_state: Optional imagery editor state to persist
        timeseries_configs: Optional list of timeseries configurations to create
        labelling_policy: Who may label what; defaults to default_labelling_policy()
            when omitted (matches current unified behavior)

    Returns:
        Created campaign with all relationships loaded
    """
    project = db.get(Project, project_id)
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    is_public = project.visibility == VISIBILITY_PUBLIC
    resolved_policy = labelling_policy or default_labelling_policy(is_public=is_public)
    _reject_anyone_kind_if_private(resolved_policy, is_public)

    campaign = Campaign(
        name=name,
        project_id=project_id,
        guide_markdown="# Campaign Guide\n\nWelcome! This guide helps annotators understand the campaign goals and labeling conventions.\n",
        labelling_policy=resolved_policy.model_dump(mode="json"),
        **settings.to_orm(),
    )
    db.add(campaign)
    db.flush()  # Get campaign.id

    db.add(TaskSet(campaign_id=campaign.id, name=DEFAULT_TASK_SET_NAME))
    db.add(new_default_main_layout(campaign.id))
    db.flush()
    db.refresh(campaign)

    if timeseries_configs:
        add_timeseries(db, campaign.id, timeseries_configs)
        db.refresh(campaign)

    if imagery_editor_state:
        save_imagery_editor_state(db, campaign, imagery_editor_state)
    campaign.registration_status = "ready"
    campaign.embedding_status = "ready"
    commit_and_register(db, campaign, campaign.bbox)
    embeddings.start_embedding_run(db, campaign)
    return get_campaign_full(db, campaign.id)


def update_campaign(db: Session, campaign: Campaign, changes: CampaignUpdate) -> Campaign:
    """Change what was sent and leave the rest. Labels, form fields and the task
    output each guard the annotations already made against them; a new area
    registers the imagery again, a new embedding year fetches embeddings again."""
    sent = changes.model_fields_set
    if sent & {"labels", "form_fields"}:
        db.refresh(campaign, ["labels", "form_fields", "retired_form_ids"], with_for_update=True)
    if "task_output" in sent and changes.task_output is not None:
        _check_task_output_change(db, campaign, changes.task_output)
    if "labels" in sent and changes.labels is not None:
        _check_label_changes(db, campaign, changes.labels)
        campaign.labels = [label.model_dump() for label in changes.labels]
    if "form_fields" in sent and changes.form_fields is not None:
        _apply_form_field_changes(db, campaign, changes.form_fields)
        campaign.form_fields = [field.model_dump() for field in changes.form_fields]
    if "labelling_policy" in sent and changes.labelling_policy is not None:
        _reject_anyone_kind_if_private(changes.labelling_policy, campaign.is_public)
        campaign.labelling_policy = changes.labelling_policy.model_dump(mode="json")
    for field in (
        "name",
        "guide_markdown",
        "sample_extent_meters",
        "research_sharing",
        "task_output",
    ):
        if field in sent:
            setattr(campaign, field, getattr(changes, field))

    recompute_embeddings = "embedding_year" in sent and changes.embedding_year not in (
        None,
        campaign.embedding_year,
    )
    if "embedding_year" in sent:
        campaign.embedding_year = changes.embedding_year
    if recompute_embeddings:
        db.execute(update(Task).where(Task.campaign_id == campaign.id).values(embedding=None))

    if changes.bbox is not None and changes.bbox != campaign.bbox:
        if campaign.registration_status == "registering":
            raise HTTPException(
                status_code=409,
                detail="Wait for imagery registration to finish before changing the area",
            )
        campaign.bbox_west, campaign.bbox_south, campaign.bbox_east, campaign.bbox_north = (
            changes.bbox
        )
        drop_mosaics(campaign.imagery_sources)
        commit_and_register(db, campaign, campaign.bbox)
    db.commit()
    if recompute_embeddings:
        embeddings.start_embedding_run(db, campaign)
    return get_campaign_full(db, campaign.id)


def task_output_is_locked(db: Session, campaign: Campaign) -> bool:
    worked = (Annotation.task_id.isnot(None)) | (Annotation.output_of_task_id.isnot(None))
    return bool(db.scalar(select(exists().where(Annotation.campaign_id == campaign.id, worked))))


def answered_form_field_ids(db: Session, campaign: Campaign) -> list[int]:
    answered = _answered_form_field_keys(db, campaign.id)
    return [field.id for field in campaign_form_fields(campaign) if str(field.id) in answered]


def _check_task_output_change(db: Session, campaign: Campaign, task_output: str) -> None:
    """Labelling tasks and drawing around them are locked in once any task has
    been worked, or a draw task has shapes drawn for it: the outcomes stored so far
    would change meaning, and the shapes would answer nothing."""
    if campaign.task_output != task_output and task_output_is_locked(db, campaign):
        raise HTTPException(
            status_code=409,
            detail="The task output cannot change once tasks have been annotated",
        )


def _reassigned_ids(old: dict[int, str], new: dict[int, str]) -> set[int]:
    # A rename keeps the ID. Moving another definition's name onto it is a reassignment.
    previous = {key: name.strip().casefold() for key, name in old.items() if key in new}
    names = set(previous.values())
    return {
        key
        for key, name in new.items()
        if key in previous
        and name.strip().casefold() in names
        and name.strip().casefold() != previous[key]
    }


def _check_label_changes(db: Session, campaign: Campaign, labels: list[LabelBase]) -> None:
    """Labels keep their ids for life, since annotations store them: renames and
    additions are fine, removing a label or changing the geometry of one in use
    is not."""
    existing = {label["id"]: label for label in campaign.labels}
    removed = set(existing) - {label.id for label in labels}
    if removed:
        raise HTTPException(
            status_code=400,
            detail=(
                "Removing labels is not supported (would orphan annotations). "
                f"Missing label id(s): {sorted(removed)}"
            ),
        )
    counts = Counter(label["id"] for label in campaign.labels)
    changed = {key for key, count in counts.items() if count > 1}
    if _reassigned_ids(
        {key: label["name"] for key, label in existing.items()},
        {label.id: label.name for label in labels},
    ):
        raise HTTPException(status_code=409, detail="Cannot reassign label IDs")
    changed.update(
        label.id
        for label in labels
        if label.id not in existing
        or existing[label.id].get("geometry_type", "polygon") != label.geometry_type
    )
    if changed and db.scalar(
        select(
            exists().where(Annotation.campaign_id == campaign.id, Annotation.label_id.in_(changed))
        )
    ):
        raise HTTPException(
            status_code=409,
            detail="Cannot reassign a label ID or change its geometry_type while annotations use it",
        )


def _answered_form_field_keys(db: Session, campaign_id: int) -> set[str]:
    """Field ids that at least one annotation in the campaign has an answer
    for. One scan answers it for every field, so callers stay clear of a query
    per field."""
    return set(
        db.scalars(
            select(func.distinct(func.jsonb_object_keys(Annotation.form_values))).where(
                Annotation.campaign_id == campaign_id,
                # An annotation saved without answers holds JSON null, not SQL NULL.
                func.jsonb_typeof(Annotation.form_values) == "object",
            )
        ).all()
    )


def _apply_form_field_changes(
    db: Session, campaign: Campaign, form_fields: list[FormField]
) -> None:
    """Field ids anchor the stored answers: edit = same id, add = new id. A field
    missing from the list goes with every answer stored for it (the caller confirms
    that with the user). A different field type needs a new id."""
    existing = {str(f.id): f for f in campaign_form_fields(campaign)}
    incoming = {str(field.id) for field in form_fields}
    removed = set(existing) - incoming
    added = incoming - set(existing)
    retired = set(campaign.retired_form_ids)
    if added & retired:
        raise HTTPException(status_code=409, detail="Use a new ID for a removed form field")
    if _reassigned_ids(
        {field.id: field.title for field in existing.values()},
        {field.id: field.title for field in form_fields},
    ):
        raise HTTPException(status_code=409, detail="Cannot reassign form field IDs")

    reshaped: list[tuple[FormField, str]] = []
    for field in form_fields:
        old = existing.get(str(field.id))
        if not old:
            continue
        if old.type != field.type:
            raise HTTPException(status_code=409, detail="Use a new field ID to change the type")
        old_options = {option.id: option.name for option in getattr(old, "options", [])}
        new_options = {option.id: option.name for option in getattr(field, "options", [])}
        added_options = new_options.keys() - old_options.keys()
        removed_options = old_options.keys() - new_options.keys()
        if any(f"{field.id}:{key}" in retired for key in added_options):
            raise HTTPException(status_code=409, detail="Use a new ID for a removed option")
        retired.update(f"{field.id}:{key}" for key in removed_options)
        if _reassigned_ids(old_options, new_options):
            raise HTTPException(status_code=409, detail="Cannot reassign IDs between options")
        if added_options:
            value = Annotation.form_values[str(field.id)]
            matches = or_(*(value.contains(cast(key, JSONB)) for key in added_options))
            used = exists().where(Annotation.campaign_id == campaign.id, matches)
            if db.scalar(select(used)):
                raise HTTPException(
                    status_code=409, detail="Stored answers already use this option ID"
                )
        if getattr(old, "number_type", None) != getattr(field, "number_type", None):
            reshaped.append((field, "type"))
        elif removed_options:
            reshaped.append((field, "options"))

    answered = (
        _answered_form_field_keys(db, campaign.id) if (reshaped or removed or added) else set()
    )
    if added & answered:
        raise HTTPException(status_code=409, detail="Stored answers already use this field ID")
    for field, what in reshaped:
        if str(field.id) in answered:
            raise HTTPException(
                status_code=409,
                detail=(
                    f"Cannot change the {what} of form field {field.id} "
                    f"('{field.title}'): annotations already answered it"
                ),
            )

    campaign.retired_form_ids = sorted(retired | removed)
    # Only once every reshape is accepted, so a 409 leaves stored answers alone.
    # `jsonb - text[]` drops just the removed keys.
    strip = removed & answered
    if strip:
        db.execute(
            update(Annotation)
            .where(
                Annotation.campaign_id == campaign.id,
                func.jsonb_typeof(Annotation.form_values) == "object",
            )
            .values(form_values=Annotation.form_values.op("-")(cast(sorted(strip), ARRAY(Text))))
        )


def delete_campaign(db: Session, campaign_id: int) -> None:
    delete_campaigns(db, [campaign_id])
    db.commit()


def delete_campaigns(db: Session, campaign_ids: list[int]) -> None:
    """Delete campaigns and everything hanging off them - settings, canvas
    layouts, imagery, timeseries, tasks and annotations - through the database's
    own ON DELETE CASCADE. It is issued as a Core statement on purpose: deleting
    the ORM object cascades in Python instead, loading every task and annotation
    into the session to delete them one statement at a time.

    A labelling agent is a user made for one campaign, so its user row (and with
    it its project membership) goes too, unless a copy of the campaign holds its
    annotations. Does not commit."""
    agent_ids = list(
        db.scalars(
            select(LabellingAgent.user_id).where(LabellingAgent.campaign_id.in_(campaign_ids))
        )
    )
    for campaign_id in campaign_ids:
        revoke_campaign_private_searches(db, campaign_id)
    db.execute(delete(Campaign).where(Campaign.id.in_(campaign_ids)))
    if agent_ids:
        # A copy of the campaign may hold the agent's annotations; then it stays.
        db.execute(
            delete(User).where(
                User.id.in_(agent_ids),
                ~exists().where(Annotation.created_by_user_id == User.id),
            )
        )
