import io
import json
import logging
from datetime import datetime
from typing import Annotated
from uuid import UUID

from fastapi import (
    APIRouter,
    Depends,
    File,
    HTTPException,
    Query,
    Response,
    UploadFile,
)
from fastapi.responses import StreamingResponse
from fastapi.security import HTTPBearer
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload

from src.annotation import export, history, ingest, service, spatial, sync
from src.annotation.models import Annotation
from src.annotation.schemas import (
    AnnotationActionOut,
    AnnotationActionRequest,
    AnnotationChangeOut,
    AnnotationChangesOut,
    AnnotationCreate,
    AnnotationDensityCell,
    AnnotationFacetsOut,
    AnnotationLabelDensityCell,
    AnnotationOut,
    AnnotationsExtentOut,
    AnnotationSort,
    AnnotationsPageOut,
    AnnotationUpdate,
    BatchCreateAnnotationsRequest,
    BatchCreateAnnotationsResponse,
    BatchDeleteAnnotationsRequest,
    BatchDeleteAnnotationsResponse,
    TaskAnswerCreate,
)
from src.annotation.tiles import InvalidBBoxError, InvalidTileError, parse_bbox
from src.auth.dependencies import require_authenticated_user
from src.auth.models import User
from src.campaigns.dependencies import require_campaign_access, require_campaign_admin
from src.campaigns.models import Campaign
from src.database import get_db
from src.routing import attachment_headers
from src.tasks.completion import attach_counts_toward_completion
from src.tasks.models import Task
from src.tasks.schemas import TaskStatusOut, TaskSubmitResponse
from src.tile_bulkhead import tile_slot

bearer = HTTPBearer()  # Using only for adding bearer scheme to Swagger OpenAPI
auth_dependencies = [Depends(bearer), Depends(require_authenticated_user)]
router = APIRouter(tags=["Annotations"], dependencies=auth_dependencies)
# Router dependencies run before route dependencies, including DB-backed auth.
tile_router = APIRouter(
    tags=["Annotations"],
    dependencies=[Depends(tile_slot), *auth_dependencies],
)

logger = logging.getLogger(__name__)


@router.post(
    "/campaigns/{campaign_id}/annotation-actions/{action_id}",
    response_model=AnnotationActionOut,
)
def replay_annotation_action(
    action_id: UUID,
    request: AnnotationActionRequest,
    db: Session = Depends(get_db),
    user: User = Depends(require_authenticated_user),
    campaign: Campaign = Depends(require_campaign_access),
) -> AnnotationActionOut:
    ids, deleted = history.replay(db, campaign, user.id, action_id, undo=request.undo)
    annotations = list(
        db.scalars(
            select(Annotation)
            .where(Annotation.id.in_(ids), Annotation.campaign_id == campaign.id)
            .options(
                joinedload(Annotation.creator),
                joinedload(Annotation.task).selectinload(Task.assignments),
            )
            .order_by(Annotation.id)
        ).all()
    )
    attach_counts_toward_completion(db, campaign, annotations)
    return AnnotationActionOut(
        annotations=annotations,
        deleted_ids=deleted,
    )


# ============================================================================
# Task-Based Annotation
# ============================================================================


@router.post(
    "/campaigns/{campaign_id}/tasks/{task_id}/annotate",
    response_model=TaskSubmitResponse,
)
def annotate_task(
    campaign_id: int,
    task_id: int,
    annotation: TaskAnswerCreate,
    db: Session = Depends(get_db),
    user: User = Depends(require_authenticated_user),
    campaign: Campaign = Depends(require_campaign_access),
) -> TaskSubmitResponse:
    return service.submit_task_annotation(
        db=db,
        campaign=campaign,
        task_id=task_id,
        annotation_create=annotation,
        user_id=user.id,
    )


@router.post("/campaigns/{campaign_id}/ingest-annotations-geojson")
def ingest_annotations_from_geojson(
    db: Session = Depends(get_db),
    campaign: Campaign = Depends(require_campaign_admin),
    user: User = Depends(require_authenticated_user),
    file: UploadFile = File(...),
    repair_invalid: bool = False,
):
    """
    Bulk-import existing features as standalone annotations (no task assignment).

    Each feature becomes one annotation owned by the uploading admin. The label
    is read from the ``stacnotator_label_id`` property and must be a label of
    the campaign; otherwise the whole import is rejected.
    """
    fname = (file.filename or "").lower()
    if not (fname.endswith(".geojson") or fname.endswith(".json")):
        raise HTTPException(status_code=400, detail="File must be a .geojson or .json file")

    contents = file.file.read()
    num_created = ingest.create_annotations_from_geojson(
        db, campaign, contents, user.id, repair_invalid=repair_invalid
    )
    return {"num_annotations_created": num_created}


# ============================================================================
# Annotations outside a task's own row (Explore, and shapes drawn for a task)
# ============================================================================


@router.post(
    "/campaigns/{campaign_id}/annotations",
    response_model=AnnotationOut,
    dependencies=[Depends(history.track_history)],
)
def create_annotation(
    campaign_id: int,
    annotation: AnnotationCreate,
    db: Session = Depends(get_db),
    user: User = Depends(require_authenticated_user),
    campaign: Campaign = Depends(require_campaign_access),
) -> Annotation:
    return service.create_annotation(
        db=db,
        campaign=campaign,
        annotation_create=annotation,
        user_id=user.id,
    )


@router.post(
    "/campaigns/{campaign_id}/annotations/batch-create",
    response_model=BatchCreateAnnotationsResponse,
    dependencies=[Depends(history.track_history)],
)
def batch_create_annotations(
    campaign_id: int,
    req: BatchCreateAnnotationsRequest,
    db: Session = Depends(get_db),
    user: User = Depends(require_authenticated_user),
    campaign: Campaign = Depends(require_campaign_access),
) -> BatchCreateAnnotationsResponse:
    """
    Create many standalone annotations in one call (e.g. labelling many vector
    features at once), in a single transaction.
    """
    created = service.create_annotations(
        db=db,
        campaign=campaign,
        annotations_create=req.annotations,
        user_id=user.id,
    )
    return BatchCreateAnnotationsResponse(created_count=len(created))


@router.put(
    "/campaigns/{campaign_id}/annotations/{annotation_id}",
    response_model=AnnotationOut,
    dependencies=[Depends(history.track_history)],
)
def update_annotation(
    annotation_id: int,
    annotation_update: AnnotationUpdate,
    expected_updated_at: datetime,
    db: Session = Depends(get_db),
    user: User = Depends(require_authenticated_user),
    campaign: Campaign = Depends(require_campaign_access),
) -> Annotation:
    return service.update_annotation(
        db=db,
        annotation_id=annotation_id,
        annotation_update=annotation_update,
        expected_updated_at=expected_updated_at,
        user_id=user.id,
        campaign=campaign,
    )


# ============================================================================
# Any annotation
# ============================================================================


@router.delete(
    "/campaigns/{campaign_id}/annotations/{annotation_id}",
    response_model=TaskStatusOut | None,
    dependencies=[Depends(history.track_history)],
)
def delete_annotation(
    campaign_id: int,
    annotation_id: int,
    expected_updated_at: datetime,
    db: Session = Depends(get_db),
    user: User = Depends(require_authenticated_user),
    campaign: Campaign = Depends(require_campaign_access),
):
    """
    Delete a specific annotation from a campaign.

    If the annotation is linked to a task, returns updated task_status and
    assignment_status. Otherwise returns null.
    """
    return service.delete_annotation_with_status(
        db=db,
        annotation_id=annotation_id,
        expected_updated_at=expected_updated_at,
        campaign=campaign,
        user_id=user.id,
    )


@router.post(
    "/campaigns/{campaign_id}/annotations/batch-delete",
    response_model=BatchDeleteAnnotationsResponse,
    dependencies=[Depends(history.track_history)],
)
def batch_delete_annotations(
    campaign_id: int,
    req: BatchDeleteAnnotationsRequest,
    db: Session = Depends(get_db),
    user: User = Depends(require_authenticated_user),
    campaign: Campaign = Depends(require_campaign_access),
) -> BatchDeleteAnnotationsResponse:
    """
    Delete multiple annotations from a campaign in one call.

    Public campaigns: non-admins may only delete their own annotations.
    Task-linked annotations have their per-user assignment reset to 'pending'.
    """
    deleted = service.delete_annotations(
        db=db,
        annotation_ids=req.annotation_ids,
        expected_updated_at=req.expected_updated_at,
        campaign=campaign,
        user_id=user.id,
    )
    return BatchDeleteAnnotationsResponse(deleted_count=deleted)


@router.get("/campaigns/{campaign_id}/export-annotations")
def export_annotations(
    merge_on_agreement: bool = False,
    db: Session = Depends(get_db),
    campaign: Campaign = Depends(require_campaign_access),
):
    """Export campaign annotations as CSV.

    With ``merge_on_agreement``, the lowest-ID annotation supporting the
    resolved answer supplies geometry, form fields and imagery. Comments
    are combined. Tasks without counting answers keep separate rows.
    Resolve conflicting tasks first or the request fails with HTTP 400.
    """
    annotations_df = export.build_annotations_export(
        db, campaign, merge_on_agreement=merge_on_agreement
    )
    buffer = io.StringIO()
    annotations_df.to_csv(buffer, index=False)
    buffer.seek(0)
    return StreamingResponse(
        buffer,
        media_type="text/csv",
        headers=attachment_headers(f"campaign_{campaign.name}_annotations", "csv"),
    )


@router.get("/campaigns/{campaign_id}/export-annotations-geojson")
def export_annotations_geojson(
    merge_on_agreement: bool = False,
    db: Session = Depends(get_db),
    campaign: Campaign = Depends(require_campaign_access),
):
    """Export all annotations for a campaign as a GeoJSON FeatureCollection file.

    See ``export_annotations`` for the meaning of ``merge_on_agreement``.
    """
    geojson = export.build_annotations_geojson_export(
        db, campaign, merge_on_agreement=merge_on_agreement
    )
    buffer = io.StringIO(json.dumps(geojson))
    return StreamingResponse(
        buffer,
        media_type="application/geo+json",
        headers=attachment_headers(f"campaign_{campaign.name}_annotations", "geojson"),
    )


@router.get("/campaigns/{campaign_id}/annotations", response_model=AnnotationsPageOut)
def list_annotations_for_campaign(
    campaign_id: int,
    limit: int = Query(50, ge=1, le=service.MAX_ANNOTATION_PAGE),
    offset: int = Query(0, ge=0),
    user_ids: Annotated[list[UUID] | None, Query()] = None,
    label_ids: Annotated[list[int] | None, Query()] = None,
    confidences: Annotated[list[int] | None, Query()] = None,
    flagged_only: bool = False,
    search: str | None = None,
    sort: AnnotationSort = "default",
    db: Session = Depends(get_db),
    campaign: Campaign = Depends(require_campaign_access),
) -> AnnotationsPageOut:
    """One page of a campaign's annotations, filtered and sorted server-side.

    Paged and geometry-free by necessity rather than taste: returning every annotation
    with its geometry measured 10.2s and 70.5 MB on a campaign holding 100k of them,
    which is one worker and one pooled connection occupied for ten seconds by a single
    page load. The map beside the table reads the density grid instead, which is already
    aggregated.
    """
    return service.list_annotations_page(
        db,
        campaign,
        limit=limit,
        offset=offset,
        user_ids=user_ids,
        label_ids=label_ids,
        confidences=confidences,
        flagged_only=flagged_only,
        search=search,
        sort=sort,
    )


# ============================================================================
# Map reads: vector tiles, density, extent, and the changes poll
# ============================================================================


@router.get(
    "/campaigns/{campaign_id}/annotations/density-by-label",
    response_model=list[AnnotationLabelDensityCell],
)
def get_annotation_density_by_label(
    campaign_id: int,
    include_tasks: bool = True,
    bbox: str | None = None,
    target_cells: int = Query(48, ge=4, le=256),
    db: Session = Depends(get_db),
    campaign: Campaign = Depends(require_campaign_access),
) -> list[AnnotationLabelDensityCell]:
    """The campaign's class distribution as a grid.

    Separate from ``/density``, which the minimap uses and which knows only where
    annotations are. This one answers where each class is, independent of whatever the
    annotations table happens to be showing.

    Pass ``bbox`` as ``minx,miny,maxx,maxy`` to follow a viewport: the grid is then
    sized from that window, so zooming in shrinks the cells until each holds a single
    annotation and the map resolves to individual points. Omit it for the whole
    campaign at a fixed resolution.
    """
    try:
        window = parse_bbox(bbox) if bbox else None
    except InvalidBBoxError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    cells = spatial.get_annotation_density_by_label(
        db,
        campaign.id,
        target_cells=target_cells,
        include_tasks=include_tasks,
        bbox=window,
    )
    return [AnnotationLabelDensityCell(**cell) for cell in cells]


@router.get("/campaigns/{campaign_id}/annotations/facets", response_model=AnnotationFacetsOut)
def get_annotation_facets(
    campaign_id: int,
    db: Session = Depends(get_db),
    campaign: Campaign = Depends(require_campaign_access),
) -> AnnotationFacetsOut:
    """Campaign-wide counts for the annotations page's filters, legend and totals.

    Separate from the page itself because it does not change as the reader pages, and
    because deriving it in the browser is only possible if the browser has every
    annotation - which is exactly what the paged endpoint stopped shipping.
    """
    return service.get_annotation_facets(db, campaign)


@tile_router.get("/campaigns/{campaign_id}/annotations/tiles/{z}/{x}/{y}.pbf")
def get_annotation_tile(
    campaign_id: int,
    z: int,
    x: int,
    y: int,
    include_tasks: bool = True,
    db: Session = Depends(get_db),
    campaign: Campaign = Depends(require_campaign_access),
) -> Response:
    """Return one Mapbox Vector Tile of a campaign's annotations.

    Each feature carries only ``annotation_id`` and ``label_id``; the frontend
    styles by label and fetches full geometry by id when a feature is edited.
    ``include_tasks=false`` leaves out annotations made from a task; it is part
    of the URL, so the two variants never share a cache entry.
    """
    try:
        tile = spatial.render_annotation_tile(db, campaign.id, z, x, y, include_tasks=include_tasks)
    except InvalidTileError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return Response(
        content=tile,
        media_type="application/vnd.mapbox-vector-tile",
        headers={"Cache-Control": "private, max-age=3600"},
    )


@router.get("/campaigns/{campaign_id}/annotations/ids", response_model=dict[int, datetime])
def get_annotation_ids_in_bbox(
    campaign_id: int,
    bbox: str,
    include_tasks: bool = True,
    db: Session = Depends(get_db),
    campaign: Campaign = Depends(require_campaign_access),
) -> dict[int, datetime]:
    """Return ids and revisions of annotations intersecting ``bbox`` (``minx,miny,maxx,maxy``
    in EPSG:4326). Backs box/multi-select against the tiled display."""
    try:
        minx, miny, maxx, maxy = parse_bbox(bbox)
    except InvalidBBoxError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return spatial.get_annotation_ids_in_bbox(
        db, campaign.id, minx, miny, maxx, maxy, include_tasks=include_tasks
    )


@router.get(
    "/campaigns/{campaign_id}/annotations/changes",
    response_model=AnnotationChangesOut,
)
def get_annotation_changes(
    campaign_id: int,
    since: datetime | None = None,
    include_tasks: bool = True,
    db: Session = Depends(get_db),
    campaign: Campaign = Depends(require_campaign_access),
) -> AnnotationChangesOut:
    """What happened to this campaign's annotations since ``since``.

    Lets one annotator pick up another's work without either refetching tiles:
    creates and edits as rows, deletions as ids. Without ``since`` it only hands
    back the cursor to poll with next, which is what an arriving client does -
    everything before it is already in the tiles it just loaded.
    """
    now = spatial.server_now(db)
    if since is None:
        return AnnotationChangesOut(server_time=now, changes=[])
    # Older than tombstones are kept: what was deleted in between cannot be
    # named any more, so the tiles are the only honest way to catch up.
    if sync.deletion_cursor_expired(since, now):
        return AnnotationChangesOut(server_time=now, changes=[], truncated=True)
    rows, truncated = spatial.get_annotation_changes(
        db, campaign.id, since, include_tasks=include_tasks
    )
    return AnnotationChangesOut(
        server_time=now,
        changes=[AnnotationChangeOut(**row) for row in rows],
        deleted=sync.get_deleted_annotation_ids(db, campaign.id, since),
        truncated=truncated,
    )


@router.get(
    "/campaigns/{campaign_id}/annotations/extent",
    response_model=AnnotationsExtentOut,
)
def get_annotations_extent(
    campaign_id: int,
    include_tasks: bool = True,
    db: Session = Depends(get_db),
    campaign: Campaign = Depends(require_campaign_access),
) -> AnnotationsExtentOut:
    """Return the bounding box of a campaign's annotations for fit-to-bounds."""
    bbox = spatial.get_campaign_annotations_extent(db, campaign.id, include_tasks=include_tasks)
    return AnnotationsExtentOut(bbox=bbox)


@router.get(
    "/campaigns/{campaign_id}/annotations/density",
    response_model=list[AnnotationDensityCell],
)
def get_annotation_density(
    campaign_id: int,
    include_tasks: bool = True,
    db: Session = Depends(get_db),
    campaign: Campaign = Depends(require_campaign_access),
) -> list[AnnotationDensityCell]:
    """Return a coarse grid of annotation counts for the minimap overview."""
    cells = spatial.get_annotation_density(db, campaign.id, include_tasks=include_tasks)
    return [AnnotationDensityCell(**cell) for cell in cells]


@router.get(
    "/campaigns/{campaign_id}/annotations/{annotation_id}",
    response_model=AnnotationOut,
)
def get_annotation(
    campaign_id: int,
    annotation_id: int,
    db: Session = Depends(get_db),
    campaign: Campaign = Depends(require_campaign_access),
) -> Annotation:
    """Fetch one annotation's full-resolution geometry for click-to-edit."""
    annotation = service.get_annotation_by_id(db, annotation_id, campaign)
    if annotation is None:
        raise HTTPException(status_code=404, detail="Annotation not found in this campaign")
    return annotation
