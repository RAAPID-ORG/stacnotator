"""MCP server that lets a model set up STACNotator campaigns and work through them as a
labelling agent.

Run `stacnotator-mcp` (or `python -m stacnotator.agent_mcp`) over stdio; the model signs in
with the `login` tool. One server process can drive many agents, so every tool after registration
takes the agent_id it acts for. Views are drawn by a headless browser page per agent that
this process runs; nothing is rendered on the server.
"""

import asyncio
import base64
import functools
import itertools
import json
import logging
import os
import secrets
import subprocess
from collections.abc import Callable
from typing import Any, Literal, cast
from urllib.parse import urlparse
from uuid import uuid4

from mcp.server.mcpserver import Image, MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp.server.runner import serve_loop
from mcp.server.stdio import stdio_server
from pydantic import ConfigDict
from requests import RequestException
from shapely.wkt import loads
from typing_extensions import Required, TypedDict

from stacnotator import _credentials
from stacnotator._http import Http
from stacnotator._recording import Recording
from stacnotator._render_browsers import ChromiumMissingError, RenderBrowsers, install_chromium
from stacnotator.campaign import Campaign
from stacnotator.client import Client
from stacnotator.client import login as sdk_login
from stacnotator.errors import NotLoggedInError, StacnotatorError

log = logging.getLogger(__name__)


class ViewCell(TypedDict, total=False):
    """Exactly one of slice_id (optionally with visualization), basemap_id or
    timeseries_ids; zoom overrides the view's zoom for this cell only. Time series cells
    take remove_cloudy (drop cloud-flagged observations) and smoothed (Savitzky-Golay line).
    center overrides the view's centre: pick a pixel of an earlier image or give lat/lon.
    """

    slice_id: int
    visualization: str
    basemap_id: int
    timeseries_ids: list[int]
    remove_cloudy: bool
    smoothed: bool
    zoom: float
    center: "ProbePoint"


class ViewSpec(TypedDict, total=False):
    """One packed image: cells in a grid, centred on the task unless center is given.
    columns 1-8 (default 4), cell_px 96-1024 (default 320), zoom 1-22 (default 15),
    at most 36 cells. center picks a pixel of an earlier image (reply, image, x, y),
    or lat/lon. A cell can override center. Cells shrink to fit the image limits."""

    cells: Required[list[ViewCell]]
    columns: int
    cell_px: int
    zoom: float
    center: "ProbePoint"


class RecipeSlice(TypedDict, total=False):
    """A date range, YYYY-MM-DD, both ends included; name defaults to the dates."""

    start: Required[str]
    end: Required[str]
    name: str


class RecipeWindow(TypedDict):
    """One collection of the source: the slices annotators step through, in order, and its
    cover, which default views show for the window: a slice index, or a dedicated date
    range composited from its least cloudy images."""

    name: str
    slices: list[RecipeSlice]
    cover: int | RecipeSlice


class PlanetSeriesRef(TypedDict):
    """A Planet basemap series from setup_options' planet list: the organization key the
    user picked, by its key_id, and a series name that key sees."""

    key_id: int
    series: str


class ImageryRecipe(TypedDict, total=False):
    """One imagery source, its windows spelled out: over a collection from setup_options,
    or over a Planet series (planet instead of collection). visualizations: names from the
    collection's list (True Color and False Color when omitted) or the series' renderings
    (all when omitted). max_cloud_cover: 0-100, default 90, not for Planet. name: defaults
    to the collection's or the series'. Planet: each slice is the one mosaic that starts
    inside it (one calendar month for a monthly series) and cover is a slice index."""

    collection: str
    planet: PlanetSeriesRef
    windows: Required[list[RecipeWindow]]
    visualizations: list[str]
    max_cloud_cover: float
    name: str


class TimeseriesSpec(TypedDict, total=False):
    """A chart sampled at each task. data_source: a source key from setup_options.
    ts_type: one of its index_keys, or a custom index name (letter first, then letters,
    digits or underscores, at most 24 characters, not a built-in name). For a custom
    index, also give expression, domain_min and domain_max; preview_custom_index checks
    them. start_ym, end_ym: YYYYMM. window_name groups charts into a named panel."""

    __pydantic_config__ = ConfigDict(extra="forbid")  # type: ignore[misc]
    name: Required[str]
    data_source: Required[str]
    ts_type: Required[str]
    start_ym: Required[str]
    end_ym: Required[str]
    window_name: str
    expression: str
    domain_min: float
    domain_max: float


class TimeseriesWindowRename(TypedDict):
    window_id: int
    name: str


class CampaignSettings(TypedDict, total=False):
    """A new campaign needs name, labels and the bbox; an edit gives only what changes.
    labels: every label, [{"id", "name", "geometry_type": "point"|"polygon"|"line"}], ids
    from 1; a label keeps its id when renamed and cannot be removed. bbox_west, _south,
    _east, _north: WGS84 degrees, all four together. guide_markdown: the guide labellers
    and agents read. task_output: classify (a label per task) or draw (shapes per task).
    sample_extent_meters: the square drawn around each task. form_fields: extra questions
    per task, in the campaign's form field schema. embedding_year: year of satellite
    embeddings for similarity search. In an edit, null clears sample_extent_meters or
    embedding_year. labelling_policy: who labels each task and how
    their answers are agreed."""

    __pydantic_config__ = ConfigDict(extra="forbid")  # type: ignore[misc]
    name: str
    labels: list[dict[str, Any]]
    bbox_west: float
    bbox_south: float
    bbox_east: float
    bbox_north: float
    guide_markdown: str
    task_output: Literal["classify", "draw"]
    sample_extent_meters: float | None
    form_fields: list[dict[str, Any]]
    embedding_year: int | None
    labelling_policy: dict[str, Any]


class SamplingSpec(TypedDict, total=False):
    """random: num_samples points. grid: a lattice spacing_km apart. Drawn across the
    campaign box; seed makes either reproducible."""

    strategy_type: Required[Literal["random", "grid"]]
    num_samples: int
    spacing_km: float
    seed: int


class ProbePoint(TypedDict, total=False):
    """Either reply, image, x and y: a pixel of an image you were shown for this task (x right,
    y down from that image's top-left corner, in its own pixels), on a map cell. Or lat and
    lon."""

    reply: int
    image: int
    x: float
    y: float
    lat: float
    lon: float


server = MCPServer(
    "stacnotator",
    instructions=(
        "Set up STACNotator campaigns and label their tasks from rendered imagery. Tools "
        "that create or change campaigns (create_campaign, add_tasks, edit_campaign, "
        "edit_imagery, edit_timeseries) are only here when the user granted them; when one "
        "you need is missing, tell the user it was not granted and never make the change "
        "another way, such as through the SDK or the API. Before any such change, follow the "
        "stacnotator-campaign-setup skill: never invent the area, the period or the labels; "
        "ask the user and make the change only once they accept your proposal. Then "
        "get_campaign until imagery is ready -> "
        "preview_campaign. To label: follow the stacnotator-labelling skill. Show the user "
        "the campaign's guide (get_campaign) and save one they give you with "
        "set_campaign_guide; plan the first look from the guide; register one agent per "
        "worker with those default_views, then loop next_task -> (get_views, "
        "probe_timeseries) -> submit_label or skip_task, always passing your own agent_id."
    ),
)

# Kept for the life of this process only: a restarted server falls back to the built-in
# default views and asks next_task for the current task again.
_agents: dict[str, dict[str, Any]] = {}
_default_views: dict[str, list[ViewSpec]] = {}
_current_tasks: dict[str, dict[str, Any]] = {}
_image_limits: dict[str, dict[str, float]] = {}
_definitions: dict[str, dict[str, Any]] = {}
# The views behind the images of each agent's recent replies, by reply number, at the size
# they were drawn and with the task they are centred on, so a probe's pixel can be turned
# back into a place.
_replies: dict[str, dict[int, tuple[int, list[ViewSpec]]]] = {}
KEPT_REPLIES = 8
# Numbers start somewhere new in each process, so a number from before a restart is refused
# rather than matched to a different image.
_reply_numbers = itertools.count(100_000 + secrets.randbelow(900_000))
# Task assignment locks the campaign's whole open pool, so a registration running alongside
# another would find every task taken and get none.
_registering = asyncio.Lock()


# The deployment the user named in this session. A login saved earlier never picks one:
# labelling on the wrong STACNotator writes real annotations there.
_session_url: str | None = None
NO_DEPLOYMENT = (
    "No STACNotator deployment chosen in this session. Ask the user for the full URL to label "
    "on (like https://stacnotator.example.org), never assume or reuse one, then call login(url)."
)


def _http() -> Http:
    if _session_url is None:
        raise ToolError(NO_DEPLOYMENT)
    return _signed_in_http()


@functools.cache
def _signed_in_http() -> Http:
    try:
        return Client()._http
    except NotLoggedInError as exc:
        raise ToolError(NO_DEPLOYMENT) from exc


def _browsers() -> RenderBrowsers:
    if _session_url is None:
        raise ToolError(NO_DEPLOYMENT)
    return _render_browsers(_session_url)


@functools.cache
def _render_browsers(app_url: str) -> RenderBrowsers:
    return RenderBrowsers(app_url, lambda: asyncio.to_thread(_http().token))


def _recording() -> Recording:
    if _session_url is None:
        raise ToolError(NO_DEPLOYMENT)
    return _recordings(_session_url)


@functools.cache
def _recordings(app_url: str) -> Recording:
    return Recording()


def _full_url(url: str) -> str:
    parsed = urlparse(url.strip())
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ToolError(
            "login needs the full URL the user gave, with http:// or https:// "
            "(like https://stacnotator.example.org). Ask the user for it."
        )
    return f"{parsed.scheme}://{parsed.netloc}{parsed.path.rstrip('/')}"


def _sign_in(url: str) -> dict[str, Any]:
    creds = _credentials.load()
    if creds is not None and creds.url == url:
        try:
            me: dict[str, Any] = Client().whoami()
            return me
        except StacnotatorError:
            pass
    result: dict[str, Any] = sdk_login(url)
    return result


async def _api(call: Callable[..., Any], *args: Any) -> Any:
    try:
        return await asyncio.to_thread(call, *args)
    except StacnotatorError as exc:
        raise ToolError(str(exc)) from exc


async def _agent(agent_id: str) -> dict[str, Any]:
    if agent_id not in _agents:
        _agents[agent_id] = await _api(_http().get, f"/agents/{agent_id}")
    return _agents[agent_id]


async def _on_page(agent_id: str, method: str, *args: Any) -> Any:
    agent = await _agent(agent_id)
    try:
        return await _browsers().call(agent_id, agent["campaign_id"], method, *args)
    except ChromiumMissingError as exc:
        raise ToolError(str(exc)) from exc
    except Exception as exc:
        raise ToolError(f"The render browser failed: {exc}") from exc


async def _views_of(agent_id: str) -> list[ViewSpec]:
    if agent_id not in _default_views:
        _default_views[agent_id] = await _on_page(agent_id, "defaultViews")
    return _default_views[agent_id]


def _limits_of(agent_id: str) -> dict[str, float]:
    if agent_id not in _image_limits:
        raise ToolError(
            "This agent's image limits are not known to this MCP server (it was registered "
            "before a restart): call set_image_limits first."
        )
    return _image_limits[agent_id]


def _limits(max_image_edge_px: int, max_image_megapixels: float) -> dict[str, float]:
    if max_image_edge_px < 96 or max_image_megapixels <= 0:
        raise ToolError("Image limits must be at least 96 px and more than 0 megapixels.")
    return {"max_edge_px": max_image_edge_px, "max_megapixels": max_image_megapixels}


def _agents_page(agent: dict[str, Any]) -> str:
    return f"{_session_url}/projects/{agent['project_id']}/campaigns/{agent['campaign_id']}/agents"


def _json(value: Any) -> str:
    return json.dumps(value, separators=(",", ":"))


def _without_none(body: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in body.items() if value is not None}


def _point_inputs(agent_id: str, task_id: int, points: list[ProbePoint]) -> list[dict[str, Any]]:
    kept = _replies.get(agent_id, {})
    inputs: list[dict[str, Any]] = []
    for point in points:
        if {"reply", "image", "x", "y"} == point.keys():
            number, image = point["reply"], point["image"]
            if number not in kept:
                raise ToolError(
                    f"Reply {number} is not one of your last {KEPT_REPLIES} replies: pick on a"
                    " recent one, or call get_views again."
                )
            reply_task, shown = kept[number]
            if reply_task != task_id:
                raise ToolError(f"Reply {number} was drawn for task {reply_task}, not {task_id}.")
            if not isinstance(image, int) or not 1 <= image <= len(shown):
                count = f"{len(shown)} image{'' if len(shown) == 1 else 's'}"
                raise ToolError(f"Reply {number} has no image {image}: it had {count}.")
            inputs.append({"view": shown[image - 1], **point})
        elif {"lat", "lon"} == point.keys():
            inputs.append(dict(point))
        else:
            raise ToolError('Each point is {"reply", "image", "x", "y"} or {"lat", "lon"}.')
    return inputs


async def _located_views(
    agent_id: str, task: dict[str, Any], views: list[ViewSpec]
) -> list[ViewSpec]:
    located: list[dict[str, Any]] = [
        {**view, "cells": [dict(cell) for cell in view["cells"]]} for view in views
    ]
    targets = [
        target for view in located for target in [view, *view["cells"]] if "center" in target
    ]
    if targets:
        points = _point_inputs(agent_id, task["task_id"], [target["center"] for target in targets])
        centers = await _on_page(agent_id, "locate", task, points)
        for target, center in zip(targets, centers, strict=True):
            target["center"] = {key: center[key] for key in ("lat", "lon", "from") if key in center}
    return cast(list[ViewSpec], located)


def _check_defaults(views: list[ViewSpec]) -> None:
    if not 1 <= len(views) <= 4:
        raise ToolError("Pass 1-4 views.")
    if any("center" in target for view in views for target in [view, *view["cells"]]):
        raise ToolError("Default views follow each task. Use center only in get_views.")


def _pack(
    summary: dict[str, Any], rendered: list[dict[str, Any]], agent_id: str | None = None
) -> tuple[dict[str, Any], list[Image]]:
    images: list[Image] = []
    views = []
    shown: list[ViewSpec] = []
    for view in rendered:
        entry: dict[str, Any] = {"view": view["view"]}
        if "image_base64" in view:
            images.append(Image(data=base64.b64decode(view["image_base64"]), format="jpeg"))
            entry["image"] = len(images)
            entry["meta"] = view["meta"]
            grid = view["meta"].get("grid", {})
            shown.append(cast(ViewSpec, {**view["view"], **grid}))
        else:
            entry["error"] = view["error"]
        views.append(entry)
    reply: dict[str, Any] = {}
    if shown and agent_id is not None:
        number = next(_reply_numbers)
        kept = _replies.setdefault(agent_id, {})
        kept[number] = (summary["task"]["task_id"], shown)
        for old in list(kept)[:-KEPT_REPLIES]:
            del kept[old]
        reply = {"reply": number}
    return {**reply, **summary, "views": views}, images


async def _bundle(
    agent_id: str,
    summary: dict[str, Any],
    rendered: list[dict[str, Any]],
    action: str,
    request: dict[str, Any],
) -> list[str | Image]:
    drawn = [view["image_base64"] for view in rendered if "image_base64" in view]
    result, images = _pack(summary, rendered, agent_id)
    error = await _record_step(agent_id, summary["task"], action, request, result, drawn)
    if error:
        result["recording_error"] = error
    try:
        await _browsers().show(_agents[agent_id]["name"], summary["task"]["task_id"], drawn)
    except Exception:
        log.exception("Could not update the agent watch window")
    return [_json(result), *images]


async def _record_step(
    agent_id: str,
    task: dict[str, Any],
    action: str,
    request: dict[str, Any],
    result: dict[str, Any],
    images: list[str] | None = None,
    error: str | None = None,
) -> str | None:
    agent = _agents.get(agent_id, {"agent_id": agent_id, "name": agent_id})
    event = {
        "agent": {key: agent[key] for key in ("agent_id", "name", "campaign_id") if key in agent},
        "task": task,
        "action": action,
        "request": request,
        "result": result,
        "images": images or [],
    }
    if error:
        event["error"] = error
    label_id = request.get("label_id")
    for label in _definitions.get(agent_id, {}).get("labels", []):
        if label["id"] == label_id:
            event["label_name"] = label["name"]
            break
    recording = _recording()
    async with recording.lock:
        try:
            await asyncio.to_thread(recording.append, event)
        except (OSError, ValueError) as exc:
            log.error("Could not save agent recording %s: %s", recording.path, exc)
            return str(exc)
    return None


@server.tool(structured_output=False)
async def login(url: str) -> str:
    """Choose the STACNotator deployment for this session and sign in to it. Required before
    any other tool. url: the full web app address the user gave you (https://...). Always
    ask the user which deployment to use; never assume one or reuse one from an earlier
    session. Opens a browser tab to sign in when needed."""
    global _session_url
    url = _full_url(url)
    _signed_in_http.cache_clear()
    try:
        me = await asyncio.to_thread(_sign_in, url)
    except StacnotatorError as exc:
        raise ToolError(str(exc)) from exc
    if url != _session_url:
        for state in (
            _agents,
            _default_views,
            _current_tasks,
            _image_limits,
            _replies,
            _definitions,
        ):
            state.clear()
    _session_url = url
    _signed_in_http.cache_clear()
    return _json({"deployment": url, "signed_in_as": me.get("display_name") or me.get("email")})


@server.tool(structured_output=False)
async def list_campaigns() -> str:
    """Campaigns you can access (id, name, your role). Use it to ask the user which one to
    label when they did not say."""
    return _json((await _api(_http().get, "/campaigns/"))["items"])


@server.tool(structured_output=False)
async def list_agents(campaign_id: int) -> str:
    """A campaign's total_tasks, open_tasks (neither assigned nor labelled: what new agents
    can be given) and your agents on it with their assigned and remaining counts."""
    return _json(await _api(_http().get, f"/campaigns/{campaign_id}/agents"))


@server.tool(structured_output=False)
async def register_agent(
    campaign_id: int,
    name: str,
    max_image_edge_px: int,
    max_image_megapixels: float,
    description: str | None = None,
    task_count: int = 10,
    task_set_id: int | None = None,
    takes_over_work: bool = False,
    default_views: list[ViewSpec] | None = None,
    watch_window: bool = True,
) -> str:
    """Create a labelling agent on a campaign and assign it task_count tasks.

    name: 1-20 chars of letters, digits, ".", "_" or "-". Register one agent per worker;
    never share an agent_id between workers.
    max_image_edge_px, max_image_megapixels: the largest image the model doing the labelling
    takes in without downscaling it, from what that model knows about itself. Every image is
    fitted to them, so no detail is lost to downscaling.
    takes_over_work: when this agent runs out of tasks, next_task moves a task over from
    your other agents on the campaign that still have work queued. Cannot be combined
    with task_set_id because take-over spans the campaign.
    default_views: up to 4 views next_task returns for every task, drawn ahead for the
    tasks after it. Plan them from the guide and labels: the dates and visualizations that
    tell the labels apart, only the time series that help, and a basemap only as a small
    close-up when it helps. Omit for a built-in overview; change later with
    set_default_views.
    watch_window: open the window showing the agents' latest views.
    On by default; pass false only when the user does not want it. Recording is independent
    of this window.

    Returns the agent (keep agent_id), the campaign context (guide, labels, form fields,
    imagery slices, basemaps, time series), the default views and agents_page, the URL to
    give the user for following progress, and recording, the local JSONL log path.
    When the render browser cannot start,
    render_browser says why instead: follow it, and never register again.
    """
    if task_set_id is not None and takes_over_work:
        raise ToolError("Task-set registration cannot use campaign-wide take-over.")
    limits = _limits(max_image_edge_px, max_image_megapixels)
    if default_views is not None:
        _check_defaults(default_views)
    async with _registering:
        agent = await _api(
            _http().post,
            f"/campaigns/{campaign_id}/agents",
            _without_none(
                {
                    "name": name,
                    "description": description,
                    "task_count": task_count,
                    "task_set_id": task_set_id,
                    "takes_over_work": takes_over_work,
                }
            ),
        )
    agent_id = agent["agent_id"]
    _agents[agent_id] = agent
    if default_views:
        _default_views[agent_id] = default_views
    _image_limits[agent_id] = limits
    page = _agents_page(agent)
    try:
        context = await _read_context(agent_id)
        views = await _views_of(agent_id)
    except ToolError as exc:
        # The agent exists either way: registering again would make a second one.
        note = f"{exc} Once that is solved, call campaign_context with this agent_id."
        return _json({"agent": agent, "agents_page": page, "render_browser": note})
    if watch_window:
        # A machine without a screen, or a user who closed the window, must not fail a run.
        try:
            await _browsers().open_watch_window(page)
        except Exception as exc:
            return _json(
                {
                    "agent": agent,
                    "agents_page": page,
                    "context": context,
                    "default_views": views,
                    "watch_error": str(exc),
                    "recording": str(_recording().path),
                }
            )
    return _json(
        {
            "agent": agent,
            "agents_page": page,
            "context": context,
            "default_views": views,
            "recording": str(_recording().path),
        }
    )


class DefinitionsChanged(ToolError):
    pass


def _definitions_of(settings: dict[str, Any]) -> dict[str, Any]:
    return {key: settings.get(key) for key in ("labels", "form_fields", "guide_markdown")}


async def _read_context(agent_id: str) -> dict[str, Any]:
    context: dict[str, Any] = await _on_page(agent_id, "context")
    _definitions[agent_id] = _definitions_of(context)
    return context


@server.tool(structured_output=False)
async def campaign_context(agent_id: str) -> str:
    """The agent's campaign: guide_markdown, labels (use their ids), form_fields, imagery
    sources with collections and slices (slice ids, dates, visualizations, max_native_zoom),
    basemaps and time series. Read it before labelling."""
    return _json(await _read_context(agent_id))


@server.tool(structured_output=False)
async def set_campaign_guide(campaign_id: int, guide_markdown: str) -> str:
    """Replace a campaign's labelling guide, which people and agents read before labelling.
    Only with a guide the user gave you (pasted, or a file they named) or approved after
    you showed it to them: show the current guide from get_campaign first, and never write
    or rewrite one unasked. Campaign admins only. Running agents must reload their
    campaign context and reconsider the task after a change."""
    if not guide_markdown.strip():
        raise ToolError("The guide is empty: pass the text the user gave you.")
    await _api(_http().patch, f"/campaigns/{campaign_id}", {"guide_markdown": guide_markdown})
    return _json({"campaign_id": campaign_id, "guide_saved": True})


@server.tool(structured_output=False)
async def set_default_views(agent_id: str, views: list[ViewSpec]) -> str:
    """Replace the agent's default views (1-4): what next_task returns for every task and
    what is drawn ahead for the tasks after it. Set them once the first tasks show what is
    worth looking at in this campaign; one-off detail belongs in get_views."""
    _check_defaults(views)
    _default_views[agent_id] = views
    return _json(views)


@server.tool(structured_output=False)
async def set_image_limits(
    agent_id: str, max_image_edge_px: int, max_image_megapixels: float
) -> str:
    """Set the largest image the agent's model takes in without downscaling it. Needed only
    for an agent registered before the MCP server restarted."""
    _image_limits[agent_id] = _limits(max_image_edge_px, max_image_megapixels)
    return _json(_image_limits[agent_id])


@server.tool(structured_output=False)
async def next_task(agent_id: str) -> list[str | Image]:
    """The agent's next open task with its default views drawn. The same views are drawn
    ahead for the tasks after it, so this is usually quick.

    Returns JSON {reply, task, remaining, views}, then the images; get_views centers and
    probe_timeseries pick pixels by reply and image number. Each view entry has its spec and
    either image (1-based position among the returned images) with meta (per-cell captions,
    zoom, meters_per_pixel, time series values) or an error. task null means every assigned
    task is done. The same task is returned until it is labelled or skipped.
    """
    result = await _api(_http().post, f"/agents/{agent_id}/next", {})
    if not result["tasks"]:
        _current_tasks.pop(agent_id, None)
        return [_json({"task": None, "remaining": 0, "note": "All assigned tasks are done."})]
    task, *upcoming = result["tasks"]
    _current_tasks[agent_id] = task
    views = await _views_of(agent_id)
    limits = _limits_of(agent_id)
    rendered = await _on_page(agent_id, "render", task, views, limits)
    await _on_page(agent_id, "preload", upcoming, views, limits)
    return await _bundle(
        agent_id,
        {"task": task, "remaining": result["remaining"]},
        rendered,
        "next_task",
        {"views": views},
    )


@server.tool(structured_output=False)
async def get_views(agent_id: str, task_id: int, views: list[ViewSpec]) -> list[str | Image]:
    """Draw more views of the agent's current task: other dates, finer slices, higher zoom,
    other visualizations or basemaps. Pack everything you need next into this one call, up
    to 8 views; same return shape as next_task.

    Request only evidence needed to resolve a specific uncertainty about the label.
    Prefer more detail or relevant dates at the same task. Nearby comparison is optional,
    not a required step: use it only when another place helps answer that question.
    Pick a relevant patch already visible, or request a wider view if needed, then set center to
    {"reply": N, "image": 1, "x": X, "y": Y} and choose the zoom needed to inspect it.
    Pixels are measured in the returned image's own size, from its top-left corner;
    meta.cells[].rect gives cell bounds. No geographic coordinates needed. A cell can
    override center, or center can be {"lat", "lon"}. Browse any dates or visualizations
    there; pick again on the resulting images to move or zoom further. Omit center to
    return to the task. The red marker always marks the original task, not the new centre.
    """
    task = _current_tasks.get(agent_id)
    if task is None or task["task_id"] != task_id:
        raise ToolError(f"Task {task_id} is not this agent's current task: call next_task.")
    if not 1 <= len(views) <= 8:
        raise ToolError("Pass 1-8 views.")
    try:
        located = await _located_views(agent_id, task, views)
        rendered = await _on_page(agent_id, "render", task, located, _limits_of(agent_id))
    except ToolError as exc:
        await _record_step(agent_id, task, "get_views", {"views": views}, {}, error=str(exc))
        raise
    return await _bundle(agent_id, {"task": task}, rendered, "get_views", {"views": views})


@server.tool(structured_output=False)
async def probe_timeseries(
    agent_id: str,
    task_id: int,
    points: list[ProbePoint],
    timeseries_ids: list[int] | None = None,
    remove_cloudy: bool = True,
    smoothed: bool = False,
) -> list[str | Image]:
    """Load the time series at 1-6 points you pick on a map, charted beside the task's own,
    to compare places that look alike (or unlike) with the task.

    points: {"reply", "image", "x", "y"} picks the pixel at x, y of image number `image`
    (1-based) of the next_task, get_views or probe_timeseries reply numbered `reply`, one of
    your last 8 for this task, measured in that image's own pixels from its top-left corner;
    meta.cells[i].rect gives each cell's [x, y, w, h]. It must fall on a map cell; the
    cell's zoom turns the pixel into a place. Or {"lat", "lon"}. timeseries_ids: default all
    of the campaign's, one chart each.

    Returns one image: each map cell a point was picked on, redrawn over the same ground (its
    size and zoom may change to fit your limits) with every point it covers marked P1, P2...
    at the exact pixel it resolved to, then the charts with a line for the task and one per
    point in its marker's colour. meta.probes gives each point's lat,
    lon, east_m and north_m from the task. Check every marker sits where you meant before
    reading the chart; pick again on this reply's image to correct one.
    """
    task = _current_tasks.get(agent_id)
    if task is None or task["task_id"] != task_id:
        raise ToolError(f"Task {task_id} is not this agent's current task: call next_task.")
    if not 1 <= len(points) <= 6:
        raise ToolError("Pass 1-6 points.")
    options = _without_none(
        {"timeseries_ids": timeseries_ids, "remove_cloudy": remove_cloudy, "smoothed": smoothed}
    )
    request = {"points": points, **options}
    try:
        probes = _point_inputs(agent_id, task_id, points)
        rendered = await _on_page(agent_id, "probe", task, probes, options, _limits_of(agent_id))
        if "error" in rendered:
            raise ToolError(rendered["error"])
    except ToolError as exc:
        await _record_step(agent_id, task, "probe_timeseries", request, {}, error=str(exc))
        raise
    return await _bundle(agent_id, {"task": task}, [rendered], "probe_timeseries", request)


@server.tool(structured_output=False)
async def submit_label(
    agent_id: str,
    task_id: int,
    label_id: int,
    confidence: int,
    comment: str,
    form_values: dict[str, Any] | None = None,
    flagged_for_review: bool = False,
    flag_comment: str | None = None,
) -> str:
    """Label a task.

    label_id: an id from the context's labels. confidence: 0-5, honest.
    comment: your reasoning for the decision: the evidence per date or view, what ruled out
    the other labels, and what stayed uncertain.
    form_values: keyed by form field id as a string; category -> option id,
    multicategory -> list of option ids, number, text, date "YYYY-MM-DD",
    daterange {"start", "end"}. Required fields must be filled.
    flagged_for_review: set when a human should check this label, with flag_comment.
    """
    if not 0 <= confidence <= 5:
        raise ToolError("confidence is 0-5.")
    return await _annotate(
        agent_id,
        task_id,
        _without_none(
            {
                "label_id": label_id,
                "confidence": confidence,
                "comment": comment,
                "form_values": form_values,
                "flagged_for_review": flagged_for_review,
                "flag_comment": flag_comment,
            }
        ),
    )


@server.tool(structured_output=False)
async def skip_task(agent_id: str, task_id: int, comment: str) -> str:
    """Skip a task that cannot be labelled with confidence (no usable imagery, clouds,
    outside the guide's classes). comment says why."""
    return await _annotate(agent_id, task_id, {"label_id": None, "comment": comment})


async def _annotate(agent_id: str, task_id: int, body: dict[str, Any]) -> str:
    # A skip is label_id None, sent as null.
    current = _current_tasks.get(agent_id)
    task = current if current and current["task_id"] == task_id else {"task_id": task_id}
    action = "skip_task" if body["label_id"] is None else "submit_label"
    try:
        if agent_id not in _definitions:
            raise ToolError("Read campaign_context before answering a task.")
        campaign_id = (await _agent(agent_id))["campaign_id"]
        summary = await _api(_http().get, f"/campaigns/{campaign_id}/summary")
        if _definitions_of(summary["settings"]) != _definitions[agent_id]:
            await _browsers().close(agent_id)
            raise DefinitionsChanged(
                "Campaign labels, form fields or guide changed. Read campaign_context "
                "and reconsider this task before answering."
            )
        result = await _api(_http().post, f"/agents/{agent_id}/tasks/{task_id}/annotate", body)
    except ToolError as exc:
        await _record_step(agent_id, task, action, body, {}, error=str(exc))
        raise
    _current_tasks.pop(agent_id, None)
    error = await _record_step(agent_id, task, action, body, result)
    if error:
        result = {**result, "recording_error": error}
    return _json(result)


@server.tool(structured_output=False)
async def release_tasks(campaign_id: int, agent_id: str | None = None) -> str:
    """Give unfinished tasks back to the campaign's open pool: those of one agent
    (agent_id), or of all your agents on the campaign. Labelled and skipped tasks are kept.
    Use it when a run is stopped before its agents finish."""
    query = f"?agent_id={agent_id}" if agent_id else ""
    return _json(
        await _api(_http().post, f"/campaigns/{campaign_id}/agents/release-tasks{query}", {})
    )


@server.tool(structured_output=False)
async def remove_agent(agent_id: str) -> str:
    """Remove one of your agents: its unfinished tasks are freed and it stops counting
    toward the limit of agents per campaign. What it labelled or skipped is kept. Use it for
    agents from a test run or a crashed one; never for an agent another worker still uses."""
    await _api(_http().delete, f"/agents/{agent_id}")
    for cache in (_agents, _default_views, _current_tasks, _image_limits, _replies, _definitions):
        cache.pop(agent_id, None)
    await _browsers().close(agent_id)
    return _json({"removed": agent_id})


async def _on_setup_page(project_id: int, method: str, *args: Any) -> Any:
    try:
        return await _browsers().setup(project_id, method, *args)
    except ChromiumMissingError as exc:
        raise ToolError(str(exc)) from exc
    except Exception as exc:
        # Only the page's own message, without Playwright's prefix and the JS stack.
        message = str(exc).split("\n    at ")[0].removeprefix("Page.evaluate: Error: ")
        raise ToolError(f"Building the imagery failed: {message}") from exc


def _campaign_url(project_id: int, campaign_id: int) -> str:
    return f"{_session_url}/projects/{project_id}/campaigns/{campaign_id}"


# Tools that create or change campaigns are served only when the user names them in
# STACNOTATOR_MCP_ALLOW (comma-separated), so a model only has the ones it was given.
_ALLOWED = {name.strip() for name in os.environ.get("STACNOTATOR_MCP_ALLOW", "").split(",")}


def _grantable_tool(fn: Callable[..., Any]) -> Callable[..., Any]:
    if fn.__name__ in _ALLOWED:
        server.tool(structured_output=False)(fn)
    return fn


@server.tool(structured_output=False)
async def list_projects() -> str:
    """Projects you can access (id, name, is_admin). A campaign is created in a project you
    are an admin of; ask the user which one when they did not say."""
    projects = (await _api(_http().get, "/projects/"))["items"]
    return _json(
        [{key: p.get(key) for key in ("id", "name", "description", "is_admin")} for p in projects]
    )


@server.tool(structured_output=False)
async def setup_options(project_id: int) -> str:
    """What imagery recipes and time series accept: imagery collections (id,
    visualizations), the organization's Planet keys (key_id, name, the series each sees;
    never the key itself), basemaps by name, and time series data sources and types.
    Never pick a Planet key yourself: offer the user these by name and use the one they
    choose."""
    options = await _on_setup_page(project_id, "options")
    options["timeseries"] = await _api(_http().get, "/timeseries/create-options")
    return _json(options)


@server.tool(structured_output=False)
async def preview_custom_index(
    name: str, expression: str, domain_min: float, domain_max: float
) -> str:
    """Validate a custom time-series index without saving it. Returns its rendered
    formula and compatible source_keys. Use setup_options for source bands. Expressions
    accept band-role names, numbers, + - * / **, parentheses, sqrt, abs, log, exp, min and
    max. The domain is the chart's minimum and maximum. To save it, set ts_type to name
    and pass expression and both domain bounds in a TimeseriesSpec."""
    return _json(
        await _api(
            _http().post,
            "/timeseries/custom-indices/preview",
            {
                "name": name,
                "expression": expression,
                "domain_min": domain_min,
                "domain_max": domain_max,
            },
        )
    )


@_grantable_tool
async def create_campaign(
    project_id: int,
    settings: CampaignSettings,
    imagery: list[ImageryRecipe],
    basemaps: list[str] | None = None,
    timeseries: list[TimeseriesSpec] | None = None,
) -> str:
    """Create a new campaign. Only call it once the user has accepted your whole proposal.
    imagery: one recipe per source, its windows, slices and covers chosen for what the
    labels need to see. basemaps: names from setup_options, all of them when omitted.
    Mosaic registration starts in the background; get_campaign says when it is done."""
    if not imagery:
        raise ToolError("Give at least one imagery recipe.")
    guide = settings.pop("guide_markdown", None)
    body = {
        "name": settings.pop("name", None),
        "project_id": project_id,
        "labelling_policy": settings.pop("labelling_policy", None),
        "settings": settings,
        "imagery_editor_state": await _on_setup_page(
            project_id, "imagery", None, imagery, basemaps
        ),
        "timeseries_configs": timeseries,
    }
    campaign = await _api(_http().post, "/campaigns/", _without_none(body))
    url = _campaign_url(project_id, campaign["id"])
    try:
        if guide is not None:
            await _api(_http().patch, f"/campaigns/{campaign['id']}", {"guide_markdown": guide})
        task_sets = await _task_sets(campaign["id"])
    except (ToolError, RequestException) as exc:
        raise ToolError(
            f"Campaign {campaign['id']} was created ({url}), but follow-up setup failed: {exc}. "
            "Do not call create_campaign again; inspect it with get_campaign and resume with "
            "edit_campaign if needed."
        ) from exc
    return _json(
        {
            "campaign_id": campaign["id"],
            "url": url,
            "registration_status": campaign.get("registration_status"),
            "task_sets": task_sets,
        }
    )


@_grantable_tool
async def edit_campaign(campaign_id: int, settings: CampaignSettings) -> str:
    """Change an existing campaign's settings. Read the current values with get_campaign
    first and agree the change with the user. Use edit_imagery for imagery and
    edit_timeseries for time series."""
    campaign = await _api(_http().patch, f"/campaigns/{campaign_id}", settings)
    return _json({"campaign_id": campaign_id, "settings": campaign["settings"]})


@_grantable_tool
async def edit_timeseries(
    campaign_id: int,
    timeseries: list[TimeseriesSpec] | None = None,
    remove: list[int] | None = None,
    rename_windows: list[TimeseriesWindowRename] | None = None,
) -> str:
    """Add or remove time series, or rename their panels. Read get_campaign first and
    agree the change with the user. timeseries: new charts, including custom indices,
    as in create_campaign; existing charts are kept. remove: existing series ids.
    To change a chart's formula, source or dates, add its replacement and remove the old
    id: replacements have new ids, so update any saved agent views using those ids.
    Additions are saved before removals. window_name joins an existing panel or creates
    one; removing a panel's last series deletes it. rename_windows: window_id and name,
    keeping each panel's id and layout. Operations are not atomic; on failure inspect
    get_campaign before retrying."""
    if not timeseries and not remove and not rename_windows:
        raise ToolError("Pass timeseries, remove or rename_windows.")
    campaign = await _api(_http().get, f"/campaigns/{campaign_id}")
    existing_ids = {ts["id"] for ts in campaign["time_series"]}
    window_ids = {ts["window_id"] for ts in campaign["time_series"]}
    if set(remove or []) - existing_ids:
        raise ToolError("Every remove id must belong to this campaign's time series.")
    if any(window["window_id"] not in window_ids for window in rename_windows or []):
        raise ToolError("Every window_id must belong to this campaign's time series.")
    added: list[dict[str, Any]] = []
    try:
        if timeseries:
            result = await _api(
                _http().post,
                f"/campaigns/{campaign_id}/timeseries",
                {"timeseries": timeseries},
            )
            added = result["new_items"]
        for window in rename_windows or []:
            await _api(
                _http().patch,
                f"/campaigns/{campaign_id}/timeseries/windows/{window['window_id']}",
                {"name": window["name"]},
            )
        for series_id in dict.fromkeys(remove or []):
            await _api(_http().delete, f"/campaigns/{campaign_id}/timeseries/{series_id}")
    except (ToolError, RequestException) as exc:
        raise ToolError(
            f"Time-series editing failed; some changes may already be saved: {exc}. "
            "Inspect get_campaign before retrying edit_timeseries."
        ) from exc
    return _json(
        {
            "campaign_id": campaign_id,
            "added": added,
            "removed": list(dict.fromkeys(remove or [])),
            "renamed_windows": rename_windows or [],
        }
    )


@_grantable_tool
async def edit_imagery(
    campaign_id: int,
    imagery: list[ImageryRecipe] | None = None,
    remove: list[str] | None = None,
    basemaps: list[str] | None = None,
) -> str:
    """Change an existing campaign's imagery. Read the current sources with get_campaign
    first and agree the change with the user.

    imagery: recipes, as in create_campaign. A recipe whose source name (its name, else
    the collection's label) matches a stored source replaces that source's windows,
    visualizations and cloud cover, so list every window it should keep; windows with
    unchanged dates keep their registration. Any other recipe is added. remove: names of sources to
    delete. Sources you do not name are kept as they are. basemaps: names from
    setup_options that replace the campaign's basemaps; omitted, they are kept. Changed
    imagery registers again in the background; get_campaign says when it is done."""
    if not imagery and not remove and basemaps is None:
        raise ToolError("Pass imagery, remove or basemaps.")
    summary = await _api(_http().get, f"/campaigns/{campaign_id}/summary")
    state = await _on_setup_page(
        summary["project_id"], "imagery", campaign_id, imagery or [], basemaps, remove
    )
    await _api(_http().put, f"/campaigns/{campaign_id}/imagery", state)
    return _json(
        {
            "campaign_id": campaign_id,
            "sources": [source["name"] for source in state["sources"]],
            "basemaps": [basemap["name"] for basemap in state["basemaps"]],
        }
    )


@_grantable_tool
async def add_tasks(
    campaign_id: int,
    task_set: str,
    geojson: dict[str, Any] | None = None,
    sampling: SamplingSpec | None = None,
) -> str:
    """Add tasks to a campaign's task set, created when no set has that name. Pass exactly
    one of geojson (a FeatureCollection of points or polygons) or sampling (points drawn
    across the campaign box). Agree the task set, the count and where they go with the
    user first."""
    if (geojson is None) == (sampling is None):
        raise ToolError("Pass exactly one of geojson or sampling.")
    campaign = Campaign(_http(), {"id": campaign_id})

    def run() -> int:
        try:
            if geojson is not None:
                return campaign.upload_tasks(geojson, task_set, create_missing=True)
            task_set_id = campaign._task_set_id(task_set, create_missing=True)
            result = _http().post(
                f"/campaigns/{campaign_id}/sampling/generate-tasks",
                data={
                    "strategy": json.dumps(sampling),
                    "task_set_id": str(task_set_id),
                    "use_campaign_bbox": "true",
                },
            )
            return int(result["num_tasks_created"])
        except ValueError as exc:
            raise ToolError(str(exc)) from exc

    created = await _api(run)
    return _json({"tasks_created": created, "task_sets": await _task_sets(campaign_id)})


async def _task_sets(campaign_id: int) -> list[dict[str, Any]]:
    sets = await _api(_http().get, f"/campaigns/{campaign_id}/task-sets")
    return [{k: s[k] for k in ("id", "name", "num_tasks", "num_done")} for s in sets]


def _imagery_summary(source: dict[str, Any]) -> dict[str, Any]:
    return {
        "name": source["name"],
        "visualizations": [v["name"] for v in source["visualizations"]],
        "organization_api_key_id": source.get("organization_api_key_id"),
        "windows": [
            {
                "name": col["name"],
                "collection": (col.get("search") or {}).get("stac_collection_id"),
                "slices": [f"{s['start_date']} to {s['end_date']}" for s in col["slices"]],
                "cover_slice_index": col["cover_slice_index"],
                "has_dedicated_cover": col["has_dedicated_cover"],
            }
            for col in source["collections"]
        ],
    }


@server.tool(structured_output=False)
async def get_campaign(campaign_id: int) -> str:
    """A campaign's settings (labels with their ids, guide, area, form fields), imagery
    sources with their windows and slices, basemaps, time series and task sets, and
    whether its imagery is registered (registration_status ready) and its embeddings
    computed, with any errors. Annotation and preview_campaign wait for registration;
    while it runs, poll every half minute or so."""
    campaign = await _api(_http().get, f"/campaigns/{campaign_id}")
    keys = (
        "id",
        "name",
        "registration_status",
        "registration_errors",
        "embedding_status",
        "embedding_errors",
        "settings",
    )
    return _json(
        {
            **{key: campaign.get(key) for key in keys},
            "url": _campaign_url(campaign["project_id"], campaign_id),
            "imagery": [_imagery_summary(source) for source in campaign["imagery_sources"]],
            "basemaps": [basemap["name"] for basemap in campaign["basemaps"]],
            "time_series": [
                {
                    k: ts.get(k)
                    for k in (
                        "id",
                        "name",
                        "window_id",
                        "window_name",
                        "data_source",
                        "ts_type",
                        "start_ym",
                        "end_ym",
                        "expression",
                        "index",
                    )
                }
                for ts in campaign["time_series"]
            ],
            "task_sets": await _task_sets(campaign_id),
        }
    )


def _preview_task(task: dict[str, Any]) -> dict[str, Any]:
    centroid = loads(task["geometry_wkt"]).centroid
    return {
        "task_id": task["id"],
        "lon": centroid.x,
        "lat": centroid.y,
        "geometry_wkt": task["geometry_wkt"],
    }


@server.tool(structured_output=False)
async def preview_campaign(
    campaign_id: int,
    max_image_edge_px: int,
    max_image_megapixels: float,
    task_count: int = 2,
) -> list[str | Image]:
    """Draw the default views of a campaign's first tasks, to check the imagery shows what
    the labels need before handing the campaign over. Needs registration to be ready and
    at least one task. Same image limits as register_agent."""
    limits = _limits(max_image_edge_px, max_image_megapixels)
    summary = await _api(_http().get, f"/campaigns/{campaign_id}/summary")
    if summary["registration_status"] != "ready":
        raise ToolError(
            f"Imagery registration is {summary['registration_status']}"
            f" ({summary.get('registration_errors')}); wait for get_campaign to say ready."
        )
    first = {"first": max(1, min(task_count, 5))}
    tasks = (await _api(_http().get, f"/campaigns/{campaign_id}/tasks/details", first))["tasks"]
    if not tasks:
        raise ToolError("The campaign has no tasks yet: add_tasks first.")
    key = f"preview:{campaign_id}:{uuid4()}"
    try:
        views = await _browsers().call(key, campaign_id, "defaultViews")
        out: list[str | Image] = []
        for task in tasks:
            agent_task = _preview_task(task)
            rendered = await _browsers().call(key, campaign_id, "render", agent_task, views, limits)
            result, images = _pack({"task": agent_task}, rendered)
            out += [_json(result), *images]
    except ChromiumMissingError as exc:
        raise ToolError(str(exc)) from exc
    except Exception as exc:
        raise ToolError(f"The render browser failed: {exc}") from exc
    finally:
        # The page reads the campaign once, so a later preview after an edit needs a new one.
        await _browsers().close(key)
    return out


@server.tool(structured_output=False)
async def watch_agents() -> str:
    """Open the window showing the agents' latest views, or bring it to the front.
    Closing the window never stops agents or recording."""
    try:
        await _browsers().open_watch_window()
    except ChromiumMissingError as exc:
        raise ToolError(str(exc)) from exc
    except Exception as exc:
        raise ToolError(f"Could not open the watch window: {exc}") from exc
    return _json({"watch": "open", "recording": str(_recording().path)})


@server.tool(structured_output=False)
async def install_render_browsers() -> str:
    """Download Chromium for the headless render pages (about 150 MB, once).

    Only call this after the user has approved the download. It can take a few minutes."""
    try:
        return await asyncio.to_thread(install_chromium)
    except (RuntimeError, OSError, subprocess.TimeoutExpired) as exc:
        raise ToolError(str(exc)) from exc


async def _run_copilot_stdio() -> None:
    # Copilot can send initialize before a slow uvx launch answers server/discover.
    # Serve the handshake protocol from the start rather than switching mid-stream.
    lowlevel = server._lowlevel_server
    async with stdio_server() as (reader, writer), lowlevel.lifespan(lowlevel) as state:
        await serve_loop(
            lowlevel,
            reader,
            writer,
            lifespan_state=state,
            init_options=lowlevel.create_initialization_options(),
        )


def main() -> None:
    if os.environ.get("COPILOT_PLUGIN_ROOT"):
        asyncio.run(_run_copilot_stdio())
    else:
        server.run()


if __name__ == "__main__":
    main()
