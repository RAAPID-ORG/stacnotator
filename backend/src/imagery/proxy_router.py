"""Backend tile proxy: fetch provider tiles server-side with the decrypted API key attached.

Browser tile requests (OpenLayers ``<img>``) carry no ``Authorization`` header, so these
endpoints authenticate via the owner-scoped tile session HttpOnly cookie instead of the
usual Firebase bearer. The provider key is decrypted here and never reaches the client.

This is a separate router (not ``imagery.router``) precisely so it is *not* under that
router's ``require_authenticated_user`` bearer dependency.

Two things bound this path, and they are deliberately different sizes. The database
lookup holds a tile *DB* slot, because connections are scarce - but it almost never runs,
since a tile's upstream target changes only when an admin edits the layer and is cached
here for a minute. The provider fetch holds a tile *upstream* slot instead, which is far
larger, because a proxied tile spends its life waiting on someone else's server while
holding no connection of ours. Holding the DB budget across that wait, as this module
used to, capped the whole proxy at roughly sixty tiles a second.
"""

import asyncio
import time
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import dataclass

import httpx
import jwt
from fastapi import APIRouter, Depends, HTTPException, Path, Request, Response
from sqlalchemy import select
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from src import net_guard
from src.config import get_settings
from src.crypto import DecryptionError, decrypt
from src.database import SessionLocal
from src.imagery.models import (
    Basemap,
    ImageryCollection,
    ImagerySlice,
    ImagerySource,
    ProviderKey,
    SliceTemplate,
)
from src.imagery.proxy import build_upstream_tile_url
from src.layers import LayerOwner
from src.planet import tiles as planet_tiles
from src.tile_bulkhead import tile_db_slot, tile_upstream_slot
from src.tilers import tokens
from src.visualizers.models import VisualizerImagery

router = APIRouter(tags=["Imagery Tiles"])

# Guarded: the template is a stored, campaign-admin-supplied URL, so the fetch is
# only as trustworthy as whatever that admin typed.
#
# Many small pools rather than one large one: httpcore rescans a pool on every request
# start and finish at a cost quadratic in its size. The bulkhead semaphore caps the total.
_POOL_CONNECTIONS = 16
_settings = get_settings()
_clients = [
    net_guard.guarded_async_client(
        timeout=15.0,
        limits=httpx.Limits(
            max_connections=_POOL_CONNECTIONS, max_keepalive_connections=_POOL_CONNECTIONS
        ),
    )
    for _ in range(max(1, -(-_settings.TILE_UPSTREAM_MAX_CONCURRENCY // _POOL_CONNECTIONS)))
]
_in_flight = [0] * len(_clients)


async def _fetch(url: httpx.URL) -> httpx.Response:
    # Least busy, first on a tie: light traffic stays on one pool's warm connections,
    # load spreads evenly, and a pool stuck on a slow host is passed over.
    i = min(range(len(_clients)), key=_in_flight.__getitem__)
    _in_flight[i] += 1
    try:
        return await _clients[i].get(url)
    finally:
        _in_flight[i] -= 1


@dataclass(frozen=True)
class TileTarget:
    """Where one layer's tiles come from: the URL template, and the key to spend."""

    url: str
    key: ProviderKey | None


# Resolved tile targets, keyed by what identifies the layer. One query and one pool
# checkout per tile is the difference between a proxy that scales and one that does not,
# and the value changes only when an admin edits the layer - so it is cached for
# TILE_TARGET_CACHE_TTL and the edit shows up within that. Only successes are stored: a
# 404 stays uncached so a newly created layer works immediately.
_targets: OrderedDict[tuple, tuple[float, TileTarget]] = OrderedDict()
_pending_targets: dict[tuple, asyncio.Task[TileTarget]] = {}


def _cache_get(key: tuple) -> TileTarget | None:
    entry = _targets.get(key)
    if entry is None:
        return None
    expires, value = entry
    if expires <= time.monotonic():
        _targets.pop(key, None)
        return None
    _targets.move_to_end(key)
    return value


def _cache_put(key: tuple, value: TileTarget) -> None:
    settings = get_settings()
    _targets[key] = (time.monotonic() + settings.TILE_TARGET_CACHE_TTL, value)
    _targets.move_to_end(key)
    while len(_targets) > settings.TILE_TARGET_CACHE_SIZE:
        _targets.popitem(last=False)


def reset_target_cache() -> None:
    _targets.clear()


async def _resolve(key: tuple, lookup: Callable[[Session], TileTarget]) -> TileTarget:
    """The tile's upstream target, from cache when possible.

    Concurrent misses for the same scoped layer share one lookup per worker. Its DB
    slot is released before each tile makes its own provider request.
    """
    hit = _cache_get(key)
    if hit is not None:
        return hit

    task = _pending_targets.get(key)
    if task is None or task.done():
        task = asyncio.create_task(_load_target(key, lookup))
        _pending_targets[key] = task
        task.add_done_callback(lambda done: _target_done(key, done))
    # Cancelling any one tile must not cancel the lookup for the rest of the viewport.
    return await asyncio.shield(task)


def _target_done(key: tuple, task: asyncio.Task[TileTarget]) -> None:
    if _pending_targets.get(key) is task:
        del _pending_targets[key]
    if not task.cancelled():
        task.exception()  # Observe failures even if every waiter disconnected.


async def _load_target(key: tuple, lookup: Callable[[Session], TileTarget]) -> TileTarget:
    async with tile_db_slot():
        value = await run_in_threadpool(_with_session, lookup)
    _cache_put(key, value)
    return value


def _with_session[T](lookup: Callable[[Session], T]) -> T:
    db = SessionLocal()
    try:
        return lookup(db)
    finally:
        db.close()


def _assert_scope(request: Request, owner: LayerOwner) -> None:
    """Authorize a tile request from the tile session cookie for one owner.

    The cookie is set on this owner's routes only and names that owner; a
    campaign's scope is its bare id and a visualizer's is prefixed, so the two
    can never be mistaken for one another (see ``layers.LayerOwner``). A
    visualizer's session names only the visualizer, so it reaches the
    visualizer's routes, which serve what it publishes, and never a campaign's.
    """
    token = request.cookies.get(tokens.TILE_SESSION_COOKIE)
    if not token:
        raise HTTPException(status_code=401, detail="Missing tiler session")
    try:
        claims = tokens.verify(token)
    except jwt.InvalidTokenError:
        raise HTTPException(status_code=401, detail="Invalid tiler session") from None
    if owner.tile_scope not in claims.get("owners", []):
        raise HTTPException(status_code=403, detail="No access to this imagery")


# Async: the check is pure CPU, and a sync dependency would take a threadpool slot the
# sync API routes need.
async def require_tile_access(request: Request, campaign_id: int = Path(...)) -> None:
    _assert_scope(request, LayerOwner(campaign_id=campaign_id))


async def require_visualizer_tile_access(request: Request, visualizer_id: int = Path(...)) -> None:
    _assert_scope(request, LayerOwner(visualizer_id=visualizer_id))


async def _proxy(target: TileTarget, z: int, x: int, y: int) -> Response:
    if target.key is None:
        raise HTTPException(status_code=404, detail="Provider API key not configured")
    try:
        api_key = decrypt(target.key.ciphertext)
    except DecryptionError as e:
        raise HTTPException(status_code=500, detail="Provider API key could not be read") from e
    # httpx's own parse, and the object the request is then made with: the host that is
    # checked here is by construction the host the key is sent to, with no second parse
    # in between for a hostile URL to exploit.
    url = httpx.URL(build_upstream_tile_url(target.url, z, x, y, api_key))
    allowed_host = target.key.allowed_host
    # The template is written by a campaign admin and the shared key belongs to the
    # organization, so this is the line between "an admin chose where these tiles come
    # from" and "an admin chose where this secret goes". Checked after the URL is built,
    # because a {a-c} subdomain range only resolves there.
    if allowed_host is not None and not net_guard.host_is_within(url.host, allowed_host):
        raise HTTPException(
            status_code=502,
            detail=f"This provider key may only be sent to {allowed_host}",
        )
    try:
        async with tile_upstream_slot():
            resp = await _fetch(url)
        resp.raise_for_status()
    except net_guard.UnsafeUrlError as e:
        raise HTTPException(status_code=502, detail=f"Upstream tile URL rejected: {e}") from e
    except httpx.HTTPError as e:
        raise HTTPException(status_code=502, detail="Upstream tile fetch failed") from e
    return Response(
        content=resp.content,
        media_type=_image_media_type(resp.headers.get("content-type")),
        headers={
            "Cache-Control": "public, max-age=86400",
            "Content-Security-Policy": "sandbox; default-src 'none'",
        },
    )


def _image_media_type(upstream: str | None) -> str:
    if upstream:
        media_type = upstream.split(";", 1)[0].strip().lower()
        if media_type in {"image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"}:
            return media_type
    return "application/octet-stream"


@router.get(
    "/campaigns/{campaign_id}/imagery/basemaps/{basemap_id}/tiles/{z}/{x}/{y}",
    dependencies=[Depends(require_tile_access)],
)
async def proxy_basemap_tile(
    campaign_id: int,
    basemap_id: int,
    z: int,
    x: int,
    y: int,
) -> Response:
    owner = LayerOwner(campaign_id=campaign_id)
    target = await _resolve(
        ("basemap", owner.tile_scope, basemap_id), _basemap_lookup(basemap_id, owner)
    )
    return await _proxy(target, z, x, y)


def _basemap_lookup(basemap_id: int, owner: LayerOwner):
    """Resolve one basemap's upstream template and key, scoped to its owner."""

    def lookup(db: Session) -> TileTarget:
        basemap = db.get(Basemap, basemap_id)
        if basemap is None or basemap.owner != owner:
            raise HTTPException(status_code=404, detail="Basemap not found")
        return TileTarget(basemap.url, basemap.provider_key)

    return lookup


def _serves(db: Session, source: ImagerySource, owner: LayerOwner) -> bool:
    """Whether this owner's tile routes may serve that source.

    A visualizer serves its own imagery and whatever it links from the project's
    campaigns. The link is the grant: it is what lets a shared link render one
    source of a campaign without being able to ask for the rest of it.
    """
    if source.owner == owner:
        return True
    if owner.visualizer_id is None:
        return False
    return (
        db.scalar(
            select(VisualizerImagery.id).where(
                VisualizerImagery.visualizer_id == owner.visualizer_id,
                VisualizerImagery.source_id == source.id,
            )
        )
        is not None
    )


def _slice_lookup(slice_id: int, visualization_id: int, owner: LayerOwner):
    """Resolve one slice's upstream template and key, scoped to its owner."""

    def lookup(db: Session) -> TileTarget:
        source = db.execute(
            select(ImagerySource)
            .join(ImageryCollection, ImageryCollection.source_id == ImagerySource.id)
            .join(ImagerySlice, ImagerySlice.collection_id == ImageryCollection.id)
            .where(ImagerySlice.id == slice_id)
        ).scalar_one_or_none()
        if source is None or not _serves(db, source, owner):
            raise HTTPException(status_code=404, detail="Slice not found")
        template = db.get(SliceTemplate, (slice_id, visualization_id))
        if template is None:
            raise HTTPException(status_code=404, detail="Tile template not found")
        return TileTarget(template.url, source.provider_key)

    return lookup


@router.get(
    "/campaigns/{campaign_id}/imagery/slices/{slice_id}/tiles/{visualization_id}/{z}/{x}/{y}",
    dependencies=[Depends(require_tile_access)],
)
async def proxy_slice_tile(
    campaign_id: int,
    slice_id: int,
    visualization_id: int,
    z: int,
    x: int,
    y: int,
) -> Response:
    owner = LayerOwner(campaign_id=campaign_id)
    target = await _resolve(
        ("slice", owner.tile_scope, slice_id, visualization_id),
        _slice_lookup(slice_id, visualization_id, owner),
    )
    return await _proxy(target, z, x, y)


def _planet_source_lookup(source_id: int, owner: LayerOwner):
    """Resolve a Planet source to the key its minted layers are fetched with.

    Keyed by source rather than layer, since scene layers are minted per place looked at
    and would rarely share a cache entry. The layer id comes from the client because
    nothing about a viewport search is stored. That is safe but not free: it lets a
    viewer of this campaign render any layer the campaign's own Planet key can see, which
    is that organization's own imagery. It cannot reach the key, another organization's
    layers, or anything but Planet's tile host, since the template is built here rather
    than sent in.
    """

    def lookup(db: Session) -> TileTarget:
        source = db.get(ImagerySource, source_id)
        if source is None or source.owner != owner:
            raise HTTPException(status_code=404, detail="Imagery source not found")
        return TileTarget("", source.provider_key)

    return lookup


@router.get(
    "/campaigns/{campaign_id}/imagery/sources/{source_id}/planet-layers/{layer_id}/tiles/{z}/{x}/{y}",
    dependencies=[Depends(require_tile_access)],
)
async def proxy_planet_layer_tile(
    campaign_id: int,
    source_id: int,
    layer_id: str,
    z: int,
    x: int,
    y: int,
) -> Response:
    try:
        template = planet_tiles.layer_template(layer_id)
    except planet_tiles.UnexpectedTileLink as e:
        raise HTTPException(status_code=400, detail="Not a Planet layer id") from e
    owner = LayerOwner(campaign_id=campaign_id)
    source = await _resolve(
        ("planet-source", owner.tile_scope, source_id),
        _planet_source_lookup(source_id, owner),
    )
    return await _proxy(TileTarget(template, source.key), z, x, y)


@router.get(
    "/visualizers/{visualizer_id}/imagery/basemaps/{basemap_id}/tiles/{z}/{x}/{y}",
    dependencies=[Depends(require_visualizer_tile_access)],
)
async def proxy_visualizer_basemap_tile(
    visualizer_id: int,
    basemap_id: int,
    z: int,
    x: int,
    y: int,
) -> Response:
    owner = LayerOwner(visualizer_id=visualizer_id)
    target = await _resolve(
        ("basemap", owner.tile_scope, basemap_id), _basemap_lookup(basemap_id, owner)
    )
    return await _proxy(target, z, x, y)


@router.get(
    "/visualizers/{visualizer_id}/imagery/slices/{slice_id}/tiles/{visualization_id}/{z}/{x}/{y}",
    dependencies=[Depends(require_visualizer_tile_access)],
)
async def proxy_visualizer_slice_tile(
    visualizer_id: int,
    slice_id: int,
    visualization_id: int,
    z: int,
    x: int,
    y: int,
) -> Response:
    owner = LayerOwner(visualizer_id=visualizer_id)
    target = await _resolve(
        ("slice", owner.tile_scope, slice_id, visualization_id),
        _slice_lookup(slice_id, visualization_id, owner),
    )
    return await _proxy(target, z, x, y)
