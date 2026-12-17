import asyncio

import pytest
from fastapi import HTTPException

from src import tile_bulkhead
from src.imagery import proxy_router
from src.imagery.proxy_router import TileTarget


@pytest.fixture(autouse=True)
def _isolate(monkeypatch):
    proxy_router.reset_target_cache()
    tile_bulkhead.reset_for_tests()
    # The real one opens a database session; the point here is how often it is reached.
    monkeypatch.setattr(proxy_router, "_with_session", lambda lookup: lookup("session"))
    yield
    proxy_router.reset_target_cache()
    tile_bulkhead.reset_for_tests()


def _resolve(key, lookup):
    return asyncio.run(proxy_router._resolve(key, lookup))


def test_the_second_tile_of_a_layer_makes_no_query():
    """The whole point: one query per layer per TTL, not one per tile."""
    calls = []

    def lookup(_db):
        calls.append(1)
        return TileTarget("https://tiles.example/{z}/{x}/{y}?k={api_key}", None)

    first = _resolve(("basemap", 1, 42), lookup)
    second = _resolve(("basemap", 1, 42), lookup)

    assert first == second
    assert len(calls) == 1


def test_cold_tiles_share_one_lookup_even_if_the_first_tile_is_cancelled(monkeypatch):
    async def scenario():
        started = asyncio.Event()
        release = asyncio.Event()
        calls = []
        key = ("basemap", 1, 42)
        target = TileTarget("https://one.example/{z}", None)

        async def run(func, lookup):
            calls.append(lookup)
            started.set()
            await release.wait()
            return func(lookup)

        monkeypatch.setattr(proxy_router, "run_in_threadpool", run)
        first = asyncio.create_task(proxy_router._resolve(key, lambda _: target))
        await started.wait()
        first.cancel()
        with pytest.raises(asyncio.CancelledError):
            await first
        others = asyncio.gather(*(proxy_router._resolve(key, lambda _: target) for _ in range(8)))
        asyncio.get_running_loop().call_soon(release.set)
        assert await others == [target] * 8
        assert len(calls) == 1

    asyncio.run(scenario())


def test_concurrent_misses_for_different_scopes_run_independently(monkeypatch):
    async def scenario():
        both_started = asyncio.Barrier(2)

        async def run(func, lookup):
            await both_started.wait()
            return func(lookup)

        monkeypatch.setattr(proxy_router, "run_in_threadpool", run)
        monkeypatch.setattr(tile_bulkhead, "_slots", asyncio.Semaphore(2))
        async with asyncio.timeout(2):
            targets = await asyncio.gather(
                proxy_router._resolve(("basemap", 1, 42), lambda _: TileTarget("a", None)),
                proxy_router._resolve(("basemap", 2, 42), lambda _: TileTarget("b", None)),
            )
        assert [target.url for target in targets] == ["a", "b"]

    asyncio.run(scenario())


def test_concurrent_missing_tiles_share_the_failure_but_retry_on_the_next_request():
    calls = []

    def missing(_db):
        calls.append(1)
        raise HTTPException(status_code=404)

    async def scenario():
        key = ("basemap", 1, 42)
        errors = await asyncio.gather(
            *(proxy_router._resolve(key, missing) for _ in range(8)), return_exceptions=True
        )
        assert all(isinstance(e, HTTPException) and e.status_code == 404 for e in errors)
        assert len(calls) == 1
        target = TileTarget("https://tiles.example/{z}", None)
        assert await proxy_router._resolve(key, lambda _: target) == target

    asyncio.run(scenario())


def test_different_layers_do_not_share_an_entry():
    def lookup_for(url):
        return lambda _db: TileTarget(url, None)

    a = _resolve(("basemap", 1, 42), lookup_for("https://a.example/{z}"))
    b = _resolve(("basemap", 1, 43), lookup_for("https://b.example/{z}"))
    assert a != b


def test_a_campaign_cannot_read_another_campaigns_cached_target():
    """The campaign id is part of the key, so a tile URL cannot leak sideways even
    though the layer id alone would have been enough to look it up."""
    a = _resolve(("basemap", 1, 42), lambda _db: TileTarget("https://one.example/{z}", None))
    b = _resolve(("basemap", 2, 42), lambda _db: TileTarget("https://two.example/{z}", None))
    assert a.url == "https://one.example/{z}"
    assert b.url == "https://two.example/{z}"


def test_an_entry_is_dropped_once_its_ttl_passes(monkeypatch):
    calls = []

    def lookup(_db):
        calls.append(1)
        return TileTarget("https://tiles.example/{z}", None)

    now = [1000.0]
    monkeypatch.setattr(proxy_router.time, "monotonic", lambda: now[0])
    _resolve(("basemap", 1, 42), lookup)
    now[0] += proxy_router.get_settings().TILE_TARGET_CACHE_TTL + 1
    _resolve(("basemap", 1, 42), lookup)
    assert len(calls) == 2


def test_a_missing_layer_is_not_cached():
    """A 404 must stay uncached, or a layer created a second later stays broken for a
    whole TTL."""
    state = {"exists": False}

    def lookup(_db):
        if not state["exists"]:
            raise HTTPException(status_code=404, detail="Basemap not found")
        return TileTarget("https://tiles.example/{z}", None)

    with pytest.raises(HTTPException):
        _resolve(("basemap", 1, 42), lookup)
    state["exists"] = True
    assert _resolve(("basemap", 1, 42), lookup).url == "https://tiles.example/{z}"


def test_the_cache_is_bounded(monkeypatch):
    monkeypatch.setattr(proxy_router.get_settings(), "TILE_TARGET_CACHE_SIZE", 8, raising=False)
    for i in range(40):
        _resolve(("basemap", 1, i), lambda _db, n=i: TileTarget(f"https://tiles.example/{n}", None))
    assert len(proxy_router._targets) <= 8


def test_the_db_slot_is_released_before_the_provider_fetch():
    """The fix this module exists for. The database budget must not still be held while
    a tile waits on someone else's server, or the proxy's ceiling is that budget divided
    by the provider's latency - which measured out at roughly sixty tiles a second."""
    from src.config import get_settings

    async def scenario():
        await proxy_router._resolve(
            ("basemap", 1, 42), lambda _db: TileTarget("https://x/{z}", None)
        )
        # Nothing may still be checked out once the target is resolved.
        return tile_bulkhead._semaphore()._value

    free_after = asyncio.run(scenario())
    assert free_after == get_settings().TILE_DB_SLOTS


def test_a_cached_tile_takes_no_db_slot_at_all():
    async def scenario():
        await proxy_router._resolve(
            ("basemap", 1, 42), lambda _db: TileTarget("https://x/{z}", None)
        )
        held = []

        async def watched(_db):  # pragma: no cover - must never run
            held.append(1)
            return ("https://x/{z}", None)

        await proxy_router._resolve(("basemap", 1, 42), watched)
        return held

    assert asyncio.run(scenario()) == []
