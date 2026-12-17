import logging
from collections.abc import Sequence
from datetime import datetime
from uuid import UUID

from fastapi import HTTPException
from geoalchemy2.shape import to_shape
from shapely import from_wkt
from sqlalchemy import String, exists, func, select, tuple_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, aliased, joinedload

from src.annotation import history
from src.annotation.forms import (
    FormValidationError,
    campaign_form_fields,
    validate_form_values,
)
from src.annotation.models import Annotation
from src.annotation.schemas import (
    AnnotationCreate,
    AnnotationFacetsOut,
    AnnotationListItemOut,
    AnnotationSort,
    AnnotationsPageOut,
    AnnotationUpdate,
    AnnotatorFacet,
    ConfidenceFacet,
    LabelFacet,
    SliceComment,
    TaskAnswerCreate,
    normalize_slice_comments,
)
from src.annotation.sync import record_annotation_deletions, touch_tasks
from src.auth.models import User
from src.campaigns.models import Campaign
from src.campaigns.policy import (
    build_policy_context,
    counts_toward_completion,
    get_labelling_policy,
    is_allowed,
)
from src.geometry import ewkt
from src.imagery.models import ImageryCollection, ImagerySlice, ImagerySource
from src.tasks.completion import (
    attach_counts_toward_completion,
)
from src.tasks.models import Task
from src.tasks.schemas import TaskStatusOut, TaskSubmitResponse
from src.tasks.service import (
    assignment_status_of,
    read_task,
    require_task_access,
    task_for_annotating,
)
from src.tasks.status import (
    resolve_task_outcome,
)

logger = logging.getLogger(__name__)


def _revision_conflict() -> HTTPException:
    return HTTPException(
        status_code=409, detail="This annotation has changed. Reload before editing it again."
    )


def _check_revision(annotation: Annotation | None, expected: datetime | None) -> None:
    if (annotation.updated_at if annotation else None) != expected:
        raise _revision_conflict()


def _require_own_annotations(
    db: Session,
    annotations: list[Annotation],
    campaign: Campaign,
    user_id: UUID,
    verb: str,
) -> None:
    """Someone else's annotation is theirs unless the campaign says otherwise.

    Its author may always change it. Who else may is the ``modify_others``
    axis of the labelling policy, which defaults to campaign admins: being a
    member is permission to add work, not automatically to undo other
    people's, but a campaign that wants a shared canvas can say so.
    """
    not_owned = [a.id for a in annotations if a.created_by_user_id != user_id]
    if not not_owned:
        return
    policy = get_labelling_policy(campaign)
    if is_allowed(policy.modify_others, build_policy_context(db, campaign, user_id)):
        return
    raise HTTPException(
        status_code=403,
        detail=f"You can only {verb} your own annotations: {sorted(not_owned)}",
    )


def validate_label_id(campaign: Campaign, label_id: int) -> None:
    """Raise HTTP 400 if label_id is not a key in the campaign's label set."""
    if label_id not in campaign.label_names:
        raise HTTPException(
            status_code=400,
            detail=f"label_id {label_id} is not a label of this campaign",
        )


_SHAPE_TYPES = {
    "Point": "point",
    "MultiPoint": "point",
    "LineString": "line",
    "MultiLineString": "line",
    "Polygon": "polygon",
    "MultiPolygon": "polygon",
}


def validate_shape_label(
    campaign: Campaign,
    label_id: int,
    geometry_type: str,
    *,
    status_code: int = 400,
    previous_drawing_type: str | None = None,
) -> None:
    label = next((label for label in campaign.labels if label["id"] == label_id), None)
    if label is None:
        raise HTTPException(
            status_code=status_code, detail=f"label_id {label_id} is not a label of this campaign"
        )
    expected = label.get("geometry_type", "polygon")
    if expected != previous_drawing_type and _SHAPE_TYPES.get(geometry_type) != expected:
        raise HTTPException(
            status_code=status_code,
            detail=f"Label {label_id} requires {expected} geometry, got {geometry_type}",
        )


def validate_annotation_form_values(
    campaign: Campaign, form_values: dict | None, *, enforce_required: bool
) -> dict | None:
    """Validate/normalize submitted form values against the campaign's field
    definitions, raising HTTP 400 on any FormValidationError."""
    fields = campaign_form_fields(campaign)
    try:
        return validate_form_values(fields, form_values, enforce_required=enforce_required)
    except FormValidationError as exc:
        raise HTTPException(status_code=400, detail=exc.message) from exc


def _require_explore_access(db: Session, campaign: Campaign, user_id: UUID) -> None:
    """Raise HTTP 403 unless the user may do explorative (standalone,
    free-drawn) labelling in this campaign, per the `explore` policy axis."""
    policy = get_labelling_policy(campaign)
    ctx = build_policy_context(db, campaign, user_id)
    if not is_allowed(policy.explore, ctx):
        raise HTTPException(
            status_code=403,
            detail="You are not allowed to create standalone annotations in this campaign",
        )


# ============================================================================
# Annotation Creation
# ============================================================================


def _flag_comment_for(flagged_for_review: bool | None, flag_comment: str | None) -> str | None:
    """Enforce the flag invariant: `flag_comment` may only survive when
    `flagged_for_review` is true (mirrors the DB CheckConstraint
    `annotations_flag_comment_requires_flag`). The single place this rule is
    expressed in Python - every write path below routes through it.
    """
    return flag_comment if flagged_for_review else None


def annotation_values(
    *,
    label_id: int | None,
    comment: str | None,
    confidence: int | None,
    flagged_for_review: bool | None,
    flag_comment: str | None,
    slice_comments: list[SliceComment] | None = None,
    form_values: dict | None = None,
    is_authoritative: bool | None = None,
) -> dict:
    """Column values shared by every annotation write path (fresh creates and
    the resubmit-in-place update in `add_annotation_for_task`).

    `is_authoritative` is omitted from the result when None rather than
    defaulted to False, so a caller doing a partial update (an already
    existing annotation) can apply this dict via `setattr` in a loop without
    resetting a field the request didn't touch.
    """
    flagged = flagged_for_review or False
    values: dict = {
        "label_id": label_id,
        "comment": comment,
        "confidence": confidence,
        "flagged_for_review": flagged,
        "flag_comment": _flag_comment_for(flagged, flag_comment),
        "slice_comments": normalize_slice_comments(slice_comments),
        "form_values": form_values,
    }
    if is_authoritative is not None:
        values["is_authoritative"] = is_authoritative
    return values


def _validate_origin_tasks(db: Session, campaign: Campaign, items: list[AnnotationCreate]) -> None:
    """Reject origin tasks that are not in this campaign (one query for the batch)."""
    ids = {a.origin_task_id for a in items if a.origin_task_id is not None}
    if not ids:
        return
    found = set(
        db.execute(
            select(Task.id).where(Task.campaign_id == campaign.id, Task.id.in_(ids))
        ).scalars()
    )
    if found != ids:
        raise HTTPException(status_code=400, detail="Origin task not found in this campaign")


def _require_drawing_access(
    db: Session, campaign: Campaign, user_id: UUID, output_task_ids: set[int | None]
) -> None:
    """Raise unless the user may save shapes with these draw-task links, None
    standing for a shape that answers no task. A draw task's shapes need the
    right to work that task; every other shape needs the explore axis."""
    if None in output_task_ids:
        _require_explore_access(db, campaign, user_id)
    task_ids = output_task_ids - {None}
    if not task_ids:
        return
    if campaign.task_output != "draw":
        raise HTTPException(status_code=400, detail="This campaign's tasks take no shapes")
    tasks = (
        db.scalars(
            select(Task)
            .where(Task.campaign_id == campaign.id, Task.id.in_(task_ids))
            .options(joinedload(Task.assignments))
        )
        .unique()
        .all()
    )
    if len(tasks) != len(task_ids):
        raise HTTPException(status_code=400, detail="Task not found in this campaign")
    for task in tasks:
        require_task_access(db, campaign, task, user_id)


_NOTHING_VIEWED = dict.fromkeys(
    ("imagery_slice_id", "imagery_source_name", "imagery_start_date", "imagery_end_date")
)


def viewed_imagery(db: Session, campaign: Campaign, slice_ids: set[int | None]) -> dict:
    """slice id -> the ``Annotation.imagery_*`` columns recording it, read from the
    slice so a client cannot misstate them. A slice of another campaign is refused."""
    wanted = {i for i in slice_ids if i is not None}
    rows = (
        db.execute(
            select(ImagerySlice, ImagerySource.name)
            .join(ImageryCollection, ImageryCollection.id == ImagerySlice.collection_id)
            .join(ImagerySource, ImagerySource.id == ImageryCollection.source_id)
            .where(ImagerySlice.id.in_(wanted), ImagerySource.campaign_id == campaign.id)
        ).all()
        if wanted
        else []
    )
    found: dict[int | None, dict] = {
        sl.id: {
            "imagery_slice_id": sl.id,
            "imagery_source_name": source_name,
            "imagery_start_date": sl.start_date,
            "imagery_end_date": sl.end_date,
        }
        for sl, source_name in rows
    }
    if missing := wanted - found.keys():
        raise HTTPException(
            status_code=400, detail=f"Imagery slices not in this campaign: {sorted(missing)}"
        )
    return {None: _NOTHING_VIEWED, **found}


def _standalone_annotation(
    campaign: Campaign,
    user_id: UUID,
    item: AnnotationCreate,
    form_values: dict | None,
    imagery: dict,
) -> Annotation:
    return Annotation(
        geometry=ewkt(item.geometry_wkt),
        campaign_id=campaign.id,
        created_by_user_id=user_id,
        task_id=None,
        origin_task_id=item.origin_task_id,
        output_of_task_id=item.output_of_task_id,
        **imagery[item.imagery_slice_id],
        **annotation_values(
            label_id=item.label_id,
            comment=item.comment,
            confidence=item.confidence,
            flagged_for_review=item.flagged_for_review,
            flag_comment=item.flag_comment,
            slice_comments=item.slice_comments,
            form_values=form_values,
        ),
    )


def _sync_task_answers(db: Session, campaign: Campaign, rows: Sequence[Annotation]) -> None:
    # The timestamp UPDATE also serializes shape changes with submissions, even
    # when there is no answer row yet. Read the resulting state after that lock.
    touch_tasks(
        db,
        (
            task_id
            for row in rows
            if (task_id := row.task_id or row.output_of_task_id or row.origin_task_id) is not None
        ),
    )
    if campaign.task_output != "draw":
        return
    pairs = {
        (task_id, row.created_by_user_id)
        for row in rows
        if (task_id := row.output_of_task_id or row.task_id) is not None
    }
    if not pairs:
        return
    db.flush()
    shape = aliased(Annotation)
    has_shapes = exists().where(
        shape.output_of_task_id == Annotation.task_id,
        shape.created_by_user_id == Annotation.created_by_user_id,
    )
    inconsistent = db.scalar(
        select(Annotation.id)
        .where(
            tuple_(Annotation.task_id, Annotation.created_by_user_id).in_(pairs),
            Annotation.outcome.in_(("drawn", "none_found")),
            (Annotation.outcome == "drawn") != has_shapes,
        )
        .limit(1)
    )
    if inconsistent is not None:
        raise HTTPException(
            status_code=409,
            detail="This change conflicts with a submitted drawing answer. Reopen the task first.",
        )


def add_annotation_for_task(
    db: Session,
    task: Task,
    annotation_create: TaskAnswerCreate,
    user_id: UUID,
) -> Annotation:
    """
    Create or update this user's annotation on a task.

    One row per (task, user), created or updated in place. A submission with
    no label is a skip and is stored as a label-less annotation rather than
    left out: it is the only record that the user acted, and what the task's
    status and the annotator's time are read from.

    Args:
        db: Database session
        task: Task item being annotated
        annotation_create: Annotation data from user
        user_id: ID of user creating the annotation
    """

    campaign = db.get(Campaign, task.campaign_id)
    if campaign is None:
        raise HTTPException(status_code=404, detail="Campaign not found")

    policy = get_labelling_policy(campaign)
    has_assignments = bool(task.assignments)
    ctx = require_task_access(db, campaign, task, user_id)

    if annotation_create.is_authoritative and not ctx.is_authoritative:
        raise HTTPException(
            status_code=403,
            detail="Only campaign admins or authoritative reviewers can submit authoritative annotations",
        )

    try:
        outcome = resolve_task_outcome(
            campaign.task_output, annotation_create.label_id, annotation_create.outcome
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    # Take the answer lock before the task lock, as deletion and replay do.
    existing_annotation = db.execute(
        select(Annotation)
        .where(
            Annotation.task_id == task.id,
            Annotation.created_by_user_id == user_id,
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if outcome in ("drawn", "none_found"):
        db.execute(select(Task.id).where(Task.id == task.id).with_for_update(key_share=True))
        has_shapes = db.scalar(
            select(
                exists().where(
                    Annotation.output_of_task_id == task.id,
                    Annotation.created_by_user_id == user_id,
                )
            )
        )
        if outcome == "drawn" and not has_shapes:
            raise HTTPException(
                status_code=400,
                detail="Draw at least one shape for this task, or mark it as nothing here",
            )
        if outcome == "none_found" and has_shapes:
            raise HTTPException(
                status_code=400,
                detail="You drew shapes for this task: press Done, or delete them first",
            )

    if annotation_create.label_id is not None:
        validate_label_id(campaign, annotation_create.label_id)

    normalized_form_values = validate_annotation_form_values(
        campaign,
        annotation_create.form_values,
        enforce_required=outcome == "labelled",
    )

    values = annotation_values(
        label_id=annotation_create.label_id,
        comment=annotation_create.comment,
        confidence=annotation_create.confidence,
        flagged_for_review=annotation_create.flagged_for_review,
        flag_comment=annotation_create.flag_comment,
        slice_comments=annotation_create.slice_comments,
        form_values=normalized_form_values,
        is_authoritative=annotation_create.is_authoritative,
    )
    values["outcome"] = outcome
    # A classification may use many views; the last visible slice is not its evidence.
    if campaign.task_output == "draw":
        slice_id = annotation_create.imagery_slice_id
        values.update(viewed_imagery(db, campaign, {slice_id})[slice_id])
    elif existing_annotation and existing_annotation.label_id != annotation_create.label_id:
        values.update(_NOTHING_VIEWED)

    # An identical first submission can be retried after a lost response.
    # Never count its active time twice or turn a retry into an edit.
    if existing_annotation and annotation_create.expected_updated_at is None:
        if not all(getattr(existing_annotation, key) == value for key, value in values.items()):
            raise _revision_conflict()
        existing_annotation.counts_toward_completion = counts_toward_completion(
            policy, has_assignments, ctx
        )
        return existing_annotation
    _check_revision(existing_annotation, annotation_create.expected_updated_at)

    # A skip takes the same path: its row is the only record that this user
    # acted on the task.
    if existing_annotation:
        for field, value in values.items():
            setattr(existing_annotation, field, value)
        annotation = existing_annotation
    else:
        annotation = Annotation(
            geometry=task.geometry,
            task_id=task.id,
            campaign_id=task.campaign_id,
            created_by_user_id=user_id,
            **values,
        )
        db.add(annotation)

    if annotation_create.active_ms:
        annotation.active_seconds = (annotation.active_seconds or 0) + round(
            annotation_create.active_ms / 1000
        )

    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        # Two first submissions can both see no row to lock.
        if (
            getattr(getattr(exc.orig, "diag", None), "constraint_name", None)
            == "uq_annotations_task_user"
        ):
            raise _revision_conflict() from exc
        raise
    db.refresh(annotation)
    annotation.counts_toward_completion = counts_toward_completion(policy, has_assignments, ctx)
    return annotation


def submit_task_annotation(
    db: Session,
    campaign: Campaign,
    task_id: int,
    annotation_create: TaskAnswerCreate,
    user_id: UUID,
) -> TaskSubmitResponse:
    """Submit (or skip) a task annotation and report the task's resulting status.

    Composes `add_annotation_for_task` with a single post-commit fetch of the
    task's full decorated tree, used to compute `task_status` and
    `assignment_status` - the one fetch that matters is the one reflecting
    what was just committed.
    """
    task = task_for_annotating(db, task_id, campaign)
    if task is None:
        raise HTTPException(
            status_code=404,
            detail="Annotation task not found in this campaign",
        )

    annotation = add_annotation_for_task(
        db=db,
        task=task,
        annotation_create=annotation_create,
        user_id=user_id,
    )

    task_out = read_task(db, campaign, task_id, with_email=False)
    if task_out is None:
        raise HTTPException(status_code=404, detail="Annotation task not found in this campaign")
    return TaskSubmitResponse(
        annotation=annotation,
        task_status=task_out.task_status,
        assignment_status=assignment_status_of(task_out, user_id),
    )


def create_annotation(
    db: Session,
    campaign: Campaign,
    annotation_create: AnnotationCreate,
    user_id: UUID,
) -> Annotation:
    """Create one standalone annotation (no task row of its own)."""
    (annotation,) = create_annotations(db, campaign, [annotation_create], user_id)
    db.refresh(annotation)
    return annotation


def create_annotations(
    db: Session,
    campaign: Campaign,
    annotations_create: list[AnnotationCreate],
    user_id: UUID,
) -> list[Annotation]:
    if not annotations_create:
        return []

    _require_drawing_access(
        db, campaign, user_id, {a.output_of_task_id for a in annotations_create}
    )
    _validate_origin_tasks(db, campaign, annotations_create)
    for item in annotations_create:
        validate_shape_label(campaign, item.label_id, from_wkt(item.geometry_wkt).geom_type)

    fields = campaign_form_fields(campaign)
    try:
        normalized_form_values = [
            validate_form_values(fields, a.form_values, enforce_required=True)
            for a in annotations_create
        ]
    except FormValidationError as exc:
        raise HTTPException(status_code=400, detail=exc.message) from exc

    imagery = viewed_imagery(db, campaign, {a.imagery_slice_id for a in annotations_create})
    before = history.capture(db, campaign, [])
    try:
        annotations = [
            _standalone_annotation(campaign, user_id, a, form_values, imagery)
            for a, form_values in zip(annotations_create, normalized_form_values, strict=True)
        ]
        db.add_all(annotations)
        _sync_task_answers(db, campaign, annotations)
        history.record(db, campaign.id, user_id, before, annotations)
        db.commit()
        return annotations

    except HTTPException:
        db.rollback()
        raise
    except Exception as e:
        db.rollback()
        logger.exception("Failed to create annotations")
        raise HTTPException(status_code=400, detail="Failed to create annotations") from e


def update_annotation(
    db: Session,
    annotation_id: int,
    annotation_update: AnnotationUpdate,
    user_id: UUID,
    campaign: Campaign,
    expected_updated_at: datetime | None = None,
) -> Annotation:
    """Apply the fields the update carries. Somebody else's annotation needs the
    campaign's modify_others axis."""
    # Scoped to the campaign - without this, an annotation from any campaign
    # platform-wide would be editable through this endpoint, and the policy /
    # ownership checks below would evaluate against the wrong campaign.
    query = (
        select(Annotation)
        .where(Annotation.id == annotation_id, Annotation.campaign_id == campaign.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    annotation = db.execute(query).scalar_one_or_none()

    if annotation is None:
        raise HTTPException(status_code=404, detail="Annotation not found")

    if annotation.task_id is not None:
        # An answer is edited by whoever may work its task, Explore or not.
        task = db.scalars(
            select(Task).where(Task.id == annotation.task_id).options(joinedload(Task.assignments))
        ).first()
        if task is not None:
            require_task_access(db, campaign, task, user_id)
    else:
        _require_drawing_access(db, campaign, user_id, {annotation.output_of_task_id})

    _require_own_annotations(db, [annotation], campaign, user_id, "edit")
    if expected_updated_at is not None:
        _check_revision(annotation, expected_updated_at)
    before = history.capture(db, campaign, [annotation])

    try:
        # Update geometry if provided
        if annotation_update.geometry_wkt is not None:
            annotation.geometry = ewkt(annotation_update.geometry_wkt)

        relabelled = (
            annotation_update.label_id is not None
            and annotation_update.label_id != annotation.label_id
        )
        if annotation_update.geometry_wkt is not None or (
            annotation.task_id is not None and relabelled
        ):
            slice_id = annotation_update.imagery_slice_id if annotation.task_id is None else None
            for column, value in viewed_imagery(db, campaign, {slice_id})[slice_id].items():
                setattr(annotation, column, value)

        # Update label if provided
        if annotation_update.label_id is not None:
            if annotation.task_id is not None:
                validate_label_id(campaign, annotation_update.label_id)
                if campaign.task_output != "classify":
                    raise HTTPException(
                        status_code=400,
                        detail="A draw task's answer has no label; label its shapes instead",
                    )
                # Labelling a skipped task turns the skip into an answer.
                annotation.outcome = "labelled"
            annotation.label_id = annotation_update.label_id

        if (
            annotation.task_id is None
            and annotation.label_id is not None
            and (relabelled or annotation_update.geometry_wkt is not None)
        ):
            validate_shape_label(
                campaign, annotation.label_id, to_shape(annotation.geometry).geom_type
            )

        # Patch semantics like every other field: omitting form_values keeps
        # the stored answers, sending {} clears them (normalizes to None).
        # A label edit revalidates the stored answers too, so labelling an
        # annotation cannot slip past required fields by omitting form_values.
        # Edits that touch neither are left alone: annotations predating a new
        # required field stay editable.
        if annotation_update.form_values is not None or annotation_update.label_id is not None:
            incoming = annotation_update.form_values
            annotation.form_values = validate_annotation_form_values(
                campaign,
                incoming if incoming is not None else annotation.form_values,
                enforce_required=annotation.label_id is not None,
            )

        # Update comment if provided (allow empty string to clear)
        if annotation_update.comment is not None:
            annotation.comment = annotation_update.comment

        # Patch semantics: omitting the list keeps the stored notes, sending one
        # replaces them wholesale (an empty list clears them).
        if annotation_update.slice_comments is not None:
            annotation.slice_comments = normalize_slice_comments(annotation_update.slice_comments)

        # Update confidence if provided
        if annotation_update.confidence is not None:
            annotation.confidence = annotation_update.confidence

        if annotation_update.flagged_for_review is not None:
            annotation.flagged_for_review = annotation_update.flagged_for_review
            annotation.flag_comment = _flag_comment_for(
                annotation.flagged_for_review, annotation.flag_comment
            )
        if annotation_update.flag_comment is not None and annotation.flagged_for_review:
            annotation.flag_comment = annotation_update.flag_comment

        history.record(db, campaign.id, user_id, before, [annotation])
        db.commit()
        db.refresh(annotation)

        return annotation

    except HTTPException:
        db.rollback()
        raise
    except Exception as e:
        db.rollback()
        logger.exception("Failed to update annotation")
        raise HTTPException(status_code=400, detail="Failed to update annotation") from e


# ============================================================================
# Annotation Retrieval
# ============================================================================


# One page of the annotations table. Bounded because the unbounded version of this
# endpoint measured 10.2s and 70.5 MB on a campaign with 100k annotations, which is one
# worker and one connection held for ten seconds by a single page load.
MAX_ANNOTATION_PAGE = 200

_SORTS = {
    "id-asc": (Annotation.id.asc(),),
    "id-desc": (Annotation.id.desc(),),
    # NULL confidence sorts last either way: "unrated" is not "least confident".
    "confidence-asc": (Annotation.confidence.asc().nulls_last(), Annotation.id.asc()),
    "confidence-desc": (Annotation.confidence.desc().nulls_last(), Annotation.id.asc()),
    "time-asc": (Annotation.created_at.asc(), Annotation.id.asc()),
    "time-desc": (Annotation.created_at.desc(), Annotation.id.asc()),
    "default": (Annotation.id.asc(),),
}


def get_annotation_facets(db: Session, campaign: Campaign) -> AnnotationFacetsOut:
    """Campaign-wide counts for the annotations page's filters, legend and totals.

    Four grouped queries instead of shipping every annotation and counting in the
    browser. Each one is covered by the campaign_id index and returns at most a handful
    of rows, so the cost does not grow with the number of annotations.
    """
    where = Annotation.campaign_id == campaign.id

    total, with_confidence = db.execute(
        select(
            func.count(),
            func.count().filter(Annotation.confidence.isnot(None)),
        ).where(where)
    ).one()

    annotators = db.execute(
        select(
            Annotation.created_by_user_id,
            User.email,
            User.display_name,
            func.count().label("count"),
        )
        .select_from(Annotation)
        .outerjoin(User, User.id == Annotation.created_by_user_id)
        .where(where)
        .group_by(Annotation.created_by_user_id, User.email, User.display_name)
        .order_by(func.count().desc())
    ).all()

    labels = db.execute(
        select(Annotation.label_id, func.count()).where(where).group_by(Annotation.label_id)
    ).all()

    confidences = db.execute(
        select(Annotation.confidence, func.count())
        .where(where)
        .group_by(Annotation.confidence)
        .order_by(Annotation.confidence.asc().nulls_last())
    ).all()

    return AnnotationFacetsOut(
        total=total,
        with_confidence=with_confidence,
        annotators=[
            AnnotatorFacet(user_id=r[0], email=r[1], display_name=r[2], count=r[3])
            for r in annotators
        ],
        labels=[LabelFacet(label_id=r[0], count=r[1]) for r in labels],
        confidences=[ConfidenceFacet(confidence=r[0], count=r[1]) for r in confidences],
    )


def list_annotations_page(
    db: Session,
    campaign: Campaign,
    *,
    limit: int,
    offset: int,
    user_ids: list[UUID] | None = None,
    label_ids: list[int] | None = None,
    confidences: list[int] | None = None,
    flagged_only: bool = False,
    search: str | None = None,
    sort: AnnotationSort = "default",
) -> AnnotationsPageOut:
    """One filtered, ordered page of a campaign's annotations, without geometry.

    Every filter the annotations page offers is applied here rather than in the browser,
    because filtering client-side requires shipping everything first - which is the cost
    this endpoint exists to avoid.
    """
    limit = max(1, min(limit, MAX_ANNOTATION_PAGE))
    offset = max(0, offset)

    conditions = [Annotation.campaign_id == campaign.id]
    if user_ids:
        conditions.append(Annotation.created_by_user_id.in_(user_ids))
    if label_ids:
        conditions.append(Annotation.label_id.in_(label_ids))
    if confidences:
        conditions.append(Annotation.confidence.in_(confidences))
    if flagged_only:
        conditions.append(Annotation.flagged_for_review.is_(True))
    if search:
        # The table's search box matches on annotation id, as a substring.
        conditions.append(func.cast(Annotation.id, String).like(f"%{search}%"))

    total = db.execute(select(func.count()).select_from(Annotation).where(*conditions)).scalar_one()

    centroid = func.ST_Centroid(Annotation.geometry)
    rows = db.execute(
        select(
            Annotation.id,
            Annotation.label_id,
            Annotation.confidence,
            Annotation.flagged_for_review,
            Annotation.flag_comment,
            Annotation.comment,
            Annotation.task_id,
            Annotation.created_at,
            Annotation.created_by_user_id,
            User.email,
            User.display_name,
            func.ST_Y(centroid),
            func.ST_X(centroid),
            Annotation.form_values,
            Annotation.updated_at,
        )
        .select_from(Annotation)
        .outerjoin(User, User.id == Annotation.created_by_user_id)
        .where(*conditions)
        .order_by(*_SORTS[sort])
        .limit(limit)
        .offset(offset)
    ).all()

    return AnnotationsPageOut(
        items=[
            AnnotationListItemOut(
                id=r[0],
                label_id=r[1],
                confidence=r[2],
                flagged_for_review=r[3],
                flag_comment=r[4],
                comment=r[5],
                task_id=r[6],
                created_at=r[7],
                created_by_user_id=r[8],
                created_by_user_email=r[9],
                created_by_user_display_name=r[10],
                centroid_lat=r[11],
                centroid_lon=r[12],
                form_values=r[13],
                updated_at=r[14],
            )
            for r in rows
        ],
        total=total,
        limit=limit,
        offset=offset,
    )


def get_annotation_by_id(
    db: Session,
    annotation_id: int,
    campaign: Campaign,
) -> Annotation | None:
    """Fetch one annotation (with geometry + creator) scoped to a campaign.

    Used by the tiled annotation view to pull a single annotation's full-
    resolution geometry when the user clicks a tile feature to edit it.
    """
    stmt = (
        select(Annotation)
        .where(
            Annotation.id == annotation_id,
            Annotation.campaign_id == campaign.id,
        )
        .options(
            joinedload(Annotation.creator),
            joinedload(Annotation.task).selectinload(Task.assignments),
        )
    )
    annotation = db.scalars(stmt).unique().first()
    if annotation is not None:
        attach_counts_toward_completion(db, campaign, [annotation])
    return annotation


def delete_annotation_with_status(
    db: Session,
    annotation_id: int,
    campaign: Campaign,
    user_id: UUID,
    expected_updated_at: datetime,
) -> TaskStatusOut | None:
    """Delete an annotation and, when it was a task's row, report where that
    task now stands; None otherwise."""
    task_id = db.scalar(
        select(Annotation.task_id).where(
            Annotation.id == annotation_id, Annotation.campaign_id == campaign.id
        )
    )
    delete_annotations(db, [annotation_id], campaign, user_id, {annotation_id: expected_updated_at})
    if task_id is None:
        return None

    task = read_task(db, campaign, task_id, with_email=False)
    if task is None:
        return None
    return TaskStatusOut(
        task_status=task.task_status,
        assignment_status=assignment_status_of(task, user_id),
    )


def delete_annotations(
    db: Session,
    annotation_ids: list[int],
    campaign: Campaign,
    user_id: UUID,
    expected_updated_at: dict[int, datetime] | None = None,
) -> int:
    """
    Delete annotations of a campaign in one transaction. Somebody else's need
    the campaign's modify_others axis. Deleting a task's row puts its author
    back to pending on that task, since the row was the record of their work.
    """
    if not annotation_ids:
        return 0

    annotations = db.scalars(
        select(Annotation)
        .where(
            Annotation.id.in_(annotation_ids),
            Annotation.campaign_id == campaign.id,
        )
        .order_by(Annotation.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).all()

    found_ids = {a.id for a in annotations}
    missing = set(annotation_ids) - found_ids
    if missing:
        raise HTTPException(
            status_code=404,
            detail=f"Annotations not found in campaign: {sorted(missing)}",
        )

    _require_own_annotations(db, list(annotations), campaign, user_id, "delete")
    if expected_updated_at is not None:
        for annotation in annotations:
            _check_revision(annotation, expected_updated_at.get(annotation.id))
    before = history.capture(db, campaign, list(annotations))
    try:
        for annotation in annotations:
            db.delete(annotation)
        _sync_task_answers(db, campaign, annotations)
        history.record(db, campaign.id, user_id, before, [])
        record_annotation_deletions(db, campaign.id, sorted(found_ids))
        db.commit()
        return len(annotations)

    except HTTPException:
        db.rollback()
        raise
    except Exception as e:
        db.rollback()
        logger.exception("Failed to delete annotations")
        raise HTTPException(status_code=500, detail="Failed to delete annotations") from e
