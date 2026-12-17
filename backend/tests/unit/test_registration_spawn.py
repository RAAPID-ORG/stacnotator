"""Registration registers what is missing: the mosaics a source's STAC slices need on
the providers their visualizations route to, and nothing a slice already has. The run's
wiring into the background-run protocol is covered in test_background_runs.py."""

from datetime import UTC, datetime
from unittest.mock import MagicMock

import httpx
import pytest

from src.config import TilerCfg
from src.imagery import registration, router
from src.imagery.models import (
    CollectionVisualization,
    ImageryCollection,
    ImagerySlice,
    ImagerySource,
    SliceMosaic,
    SliceTemplate,
    Visualization,
)
from src.layers import LayerOwner
from src.tilers.registry import MPC_STAC_URL


@pytest.fixture()
def spawn(monkeypatch):
    spawn = MagicMock()
    monkeypatch.setattr(registration.background, "spawn_status_run", spawn)
    return spawn


def test_spawns_the_owners_status_run_and_prefixes_its_errors(spawn):
    registration.spawn_background_registration(LayerOwner(campaign_id=1), [0, 0, 1, 1])

    args, kwargs = spawn.call_args
    assert args == (1, registration.REGISTRATION_RUN)
    sanitized = kwargs["sanitize_error"](ValueError("Unknown tiler 'bogus'"))
    assert sanitized == "Imagery registration: Unknown tiler 'bogus'"


def _source() -> ImagerySource:
    rgb, median = Visualization(id=1, name="RGB"), Visualization(id=2, name="Median")
    stac = ImageryCollection(
        name="January",
        has_dedicated_cover=True,
        cover_slice_index=0,
        catalog_url=MPC_STAC_URL,
        stac_collection_id="sentinel-2-l2a",
        tiler="test-tiler",
        search_query={"collections": ["sentinel-2-l2a"], "limit": 10},
        cover_search_query={"collections": ["sentinel-2-l2a"], "limit": 20},
        internal_storage=True,
        visualizations=[
            CollectionVisualization(
                visualization_id=1,
                params={"assets": ["B04", "B03", "B02"]},
                cover_params={"assets": ["visual"]},
            ),
            CollectionVisualization(
                visualization_id=2, params={"assets": ["B04"], "compositing": "median"}
            ),
        ],
        slices=[
            ImagerySlice(id=11, name="Cover", start_date="2024-01-01", end_date="2024-01-31"),
            ImagerySlice(id=12, name="Week", start_date="2024-01-01", end_date="2024-01-07"),
        ],
    )
    manual = ImageryCollection(
        name="Manual",
        slices=[
            ImagerySlice(
                id=13,
                start_date="2024-01-01",
                end_date="2024-01-31",
                templates=[
                    SliceTemplate(visualization_id=1, url="https://manual.test/{z}/{x}/{y}")
                ],
            )
        ],
    )
    return ImagerySource(
        id=4, campaign_id=1, visualizations=[rgb, median], collections=[stac, manual]
    )


def test_every_stac_slice_needs_a_mosaic_per_provider_its_renderings_route_to():
    orders = registration.missing_mosaics([_source()])

    assert {(o.slice_id, o.provider) for o in orders} == {
        (11, "mpc"),
        (11, "test-tiler"),
        (12, "mpc"),
        (12, "test-tiler"),
    }
    queries = {o.slice_id: o.search_query["limit"] for o in orders}
    assert queries == {11: 20, 12: 10}


def test_mixed_refresh_replaces_only_successful_mpc_searches_and_ingests_hosted_slices(
    spawn, monkeypatch
):
    source = _source()
    collection = source.collections[0]
    for sl in collection.slices:
        sl.mosaics = [
            SliceMosaic(provider="test-tiler", mosaic_id="existing"),
            SliceMosaic(provider="mpc", mosaic_id="pc1.4000000000.old"),
        ]
    db = MagicMock()
    db.scalars.return_value = [source]
    tiler = TilerCfg(url="https://tiler.test", allows_ingest=True)
    monkeypatch.setattr(
        registration.tiles, "get_settings", lambda: MagicMock(TILERS={"test-tiler": tiler})
    )
    monkeypatch.setattr(registration.providers, "resolve_tiler", lambda name: tiler)
    ingest = MagicMock()
    monkeypatch.setattr(registration.providers, "ingest_on_tiler", ingest)
    monkeypatch.setattr(registration.time, "sleep", lambda seconds: None)

    def post(url, *, json, timeout):
        if json["limit"] == 20:
            raise ValueError("Catalog unavailable")
        response = MagicMock()
        response.json.return_value = {"id": "pc1.4000000000.new"}
        return response

    monkeypatch.setattr(registration.httpx, "post", post)
    registration.spawn_background_source_refresh(1, 4, [0, 0, 1, 1])
    errors = spawn.call_args.kwargs["work"](db)

    assert ingest.call_count == 2
    db.merge.assert_called_once()
    saved = db.merge.call_args.args[0]
    assert (saved.slice_id, saved.provider, saved.mosaic_id) == (12, "mpc", "pc1.4000000000.new")
    assert errors == [
        {
            "collection": "January",
            "layer": "source:4",
            "provider": "mpc",
            "slice": "Cover",
            "datetime": "2024-01-01T00:00:00Z/2024-01-31T23:59:59Z",
            "error": "Catalog unavailable",
            "refresh_source_id": 4,
        }
    ]
    assert collection.slices[0].mosaics[1].mosaic_id == "pc1.4000000000.old"


def test_refresh_accepts_mpc_even_without_a_saved_id_or_an_ingest_capable_hosted_mosaic(
    monkeypatch,
):
    source = _source()
    db = MagicMock()
    db.get.return_value = source
    collection = source.collections[0]
    assert source.refreshable
    registration.require_refreshable_source(db, source.id, source.campaign_id)
    collection.visualizations.pop(0)
    sl = collection.slices[0]
    assert not source.refreshable
    with pytest.raises(registration.HTTPException, match="no imagery"):
        registration.require_refreshable_source(db, source.id, source.campaign_id)
    sl.mosaics.append(SliceMosaic(provider="test-tiler", mosaic_id="search"))
    tiler = TilerCfg(url="https://tiler.test", allows_ingest=True)
    monkeypatch.setattr(
        registration.tiles, "get_settings", lambda: MagicMock(TILERS={"test-tiler": tiler})
    )
    assert source.refreshable
    registration.require_refreshable_source(db, source.id, source.campaign_id)
    collection.visualizations.clear()
    assert not source.refreshable


def test_refresh_retries_mpc_registration_without_clearing_unrelated_errors(spawn):
    db = MagicMock()
    db.get.return_value = _source()
    campaign = MagicMock(id=1, registration_status="failed", bbox=[0, 0, 1, 1])
    unrelated = [
        {"layer": "source:5", "provider": "mpc"},
        {"layer": "source:4", "provider": "test-tiler"},
    ]
    campaign.registration_errors = [
        {"layer": "source:4", "provider": "mpc"},
        {"refresh_source_id": 4},
        *unrelated,
    ]
    router.refresh_source_imagery(1, 4, db, campaign)
    assert campaign.registration_errors == unrelated
    spawn.assert_called_once()


def test_interrupted_refresh_does_not_match_the_registration_requeue(spawn):
    registration.spawn_background_source_refresh(1, 4, [0, 0, 1, 1])
    _, refresh = spawn.call_args.args
    db = MagicMock()
    registration.background.requeue_stale_runs(db, (registration.REGISTRATION_RUN,))
    requeued_status = db.execute.call_args.args[1]["active_status"]
    registration.background.fail_stale_status_runs(db, (refresh,))
    assert db.execute.call_args.args[1]["active_status"] == refresh.active_status != requeued_status


def test_a_slice_with_its_mosaics_needs_nothing_and_a_moved_area_drops_them():
    source = _source()
    for sl in source.collections[0].slices:
        sl.mosaics = [
            SliceMosaic(provider="mpc", mosaic_id="pc1.4000000000.m"),
            SliceMosaic(provider="test-tiler", mosaic_id="h"),
        ]
    assert registration.missing_mosaics([source]) == []

    registration.drop_mosaics([source])
    assert len(registration.missing_mosaics([source])) == 4
    assert source.collections[1].slices[0].templates


@pytest.mark.parametrize("hosted_fails", [False, True])
def test_registers_the_missing_mosaics_without_holding_a_transaction(monkeypatch, hosted_fails):
    source = _source()
    db = MagicMock()
    db.scalars.return_value = [11, 12]
    monkeypatch.setattr(registration, "_owner_sources", lambda db, owner: [source])
    bbox = [10, 20, 11, 21]
    tiler = TilerCfg(url="https://tiler.test", allows_ingest=True)
    monkeypatch.setattr(registration.providers, "resolve_tiler", lambda name: tiler)
    monkeypatch.setattr(registration.time, "sleep", lambda seconds: None)

    def post(url, *, json, timeout):
        db.commit.assert_called_once()
        assert json["bbox"] == bbox
        assert json["datetime"].startswith("2024-01-01T00:00:00Z/")
        response = MagicMock()
        response.json.return_value = {"id": f"mpc-{json['limit']}"}
        return response

    def ingest(tiler, catalog, collection_id, new_bbox, *args, **kwargs):
        db.commit.assert_called_once()
        assert new_bbox == bbox
        if hosted_fails:
            raise ValueError("Catalog unavailable")

    def register(tiler, body, owner, layer, **kwargs):
        assert (owner, layer) == ("1", "source:4")
        assert kwargs["internal_storage"] is True
        return f"hosted-{body['limit']}"

    monkeypatch.setattr(registration.httpx, "post", post)
    monkeypatch.setattr(registration.providers, "ingest_on_tiler", ingest)
    monkeypatch.setattr(registration.providers, "register_on_tiler", register)

    errors = registration.register_missing(db, LayerOwner(campaign_id=1), bbox)

    stored = {(m.slice_id, m.provider): m.mosaic_id for (m,), _ in db.merge.call_args_list}
    expected = {(11, "mpc"): "mpc-20", (12, "mpc"): "mpc-10"}
    if hosted_fails:
        assert [e["error"] for e in errors] == ["Catalog unavailable"] * 2
    else:
        assert errors == []
        expected |= {(11, "test-tiler"): "hosted-20", (12, "test-tiler"): "hosted-10"}
    assert stored == expected


def test_a_search_edited_while_its_registration_was_out_is_not_kept(monkeypatch):
    registered, edited = _source(), _source()
    for collection in edited.collections:
        if collection.search_query:
            collection.search_query = {**collection.search_query, "limit": 99}
    reads = iter([[registered], [edited]])
    monkeypatch.setattr(registration, "_owner_sources", lambda db, owner: next(reads))
    response = MagicMock()
    response.json.return_value = {"id": "mpc-old"}
    monkeypatch.setattr(registration.httpx, "post", lambda *a, **k: response)
    monkeypatch.setattr(registration.providers, "resolve_tiler", lambda name: None)
    monkeypatch.setattr(registration, "_register_hosted", lambda *a: "hosted-old")
    db = MagicMock()

    registration.register_missing(db, LayerOwner(campaign_id=1), [10, 20, 11, 21])

    # The edit changed the regular slices' query; the cover keeps its own and its result.
    assert {m.slice_id for (m,), _ in db.merge.call_args_list} == {11}


@pytest.mark.parametrize(("status", "attempts"), [(400, 1), (503, 3)])
def test_a_refused_search_is_not_retried(monkeypatch, status, attempts):
    source = _source()
    monkeypatch.setattr(registration, "_owner_sources", lambda db, owner: [source])
    monkeypatch.setattr(registration.providers, "resolve_tiler", lambda name: None)
    monkeypatch.setattr(registration.time, "sleep", lambda seconds: None)
    calls: list[int] = []

    def post(url, *, json, timeout):
        calls.append(json["limit"])
        request = httpx.Request("POST", url)
        return httpx.Response(status, json={"detail": "Invalid filter"}, request=request)

    monkeypatch.setattr(registration.httpx, "post", post)

    db = MagicMock()
    db.scalars.return_value = [11, 12]
    errors = registration.register_missing(db, LayerOwner(campaign_id=1), [10, 20, 11, 21])

    # Two slices, each on MPC and the hosted tiler, all through the one post here.
    assert len(calls) == 4 * attempts
    assert {e["error"] for e in errors} == {f"HTTP {status}: Invalid filter"}


@pytest.fixture()
def renewal(monkeypatch):
    monkeypatch.setattr(registration.time, "time", lambda: 1_000_000)
    register = MagicMock()
    monkeypatch.setattr(registration, "commit_and_register", register)
    source = _source()
    for sl in source.collections[0].slices:
        sl.mosaics = [
            SliceMosaic(provider="mpc", mosaic_id=f"pc1.1050000.{sl.id}"),
            SliceMosaic(provider="test-tiler", mosaic_id=f"hosted-{sl.id}"),
        ]
    monkeypatch.setattr(registration, "_owner_sources", lambda db, owner: [source])
    owner = MagicMock(registration_status="ready", layer_owner=LayerOwner(campaign_id=7))

    def renew(*mosaic_ids, dropped=()):
        asked = []
        monkeypatch.setattr(registration, "_mpc_dropped", lambda m: asked.append(m) or m in dropped)
        db = MagicMock()
        db.scalars.return_value.all.return_value = list(mosaic_ids)
        return registration.renew_expiring_mpc_mosaics(db, owner), asked

    return renew, register, source


def test_an_open_map_rechecks_mpc_renewal_after_a_hosted_refresh():
    db = MagicMock()
    owner = MagicMock(registration_status="refreshing")
    now = datetime.now(UTC)
    assert registration.renew_expiring_mpc_mosaics(db, owner) > now
    db.scalars.assert_not_called()


def test_mpc_imagery_about_to_expire_is_registered_again(renewal):
    renew, register, source = renewal

    assert renew("pc1.1100000.cd34", "pc1.1003600.ab12") == (None, [])
    register.assert_called_once()
    assert {m.provider for sl in source.collections[0].slices for m in sl.mosaics} == {"test-tiler"}


def test_an_open_map_reads_lasting_mpc_imagery_again_just_before_it_expires(renewal):
    renew, register, _ = renewal

    renew_at, asked = renew("pc1.1100000.cd34", "pc1.1050000.ef56")

    assert asked == ["pc1.1050000.ef56"]
    assert renew_at == datetime.fromtimestamp(1_050_000 - 4 * 3600, UTC)
    register.assert_not_called()


def test_mpc_dropping_the_oldest_search_early_registers_all_mpc_imagery_again(renewal):
    renew, register, source = renewal

    assert renew("pc1.1100000.cd34", "pc1.1050000.ef56", dropped={"pc1.1050000.ef56"})[0] is None

    register.assert_called_once()
    assert [m.provider for sl in source.collections[0].slices for m in sl.mosaics] == [
        "test-tiler",
        "test-tiler",
    ]
