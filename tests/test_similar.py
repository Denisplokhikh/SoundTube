from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from pathlib import Path
from threading import Event

import pytest
import pytest_asyncio
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.api import routes
from app.config import settings
from app.core import similar
from app.core.library import LibraryTrack, invalidate_cache
from app.db import get_session
from app.models import Base


def _library_track(path: str, title: str, artist: str, album: str = "") -> LibraryTrack:
    return LibraryTrack(
        id=f"id-{path}",
        relative_path=path,
        title=title,
        artist=artist,
        album=album or None,
        duration=120,
        size=1,
        modified=datetime.now(timezone.utc),
        extension="mp3",
    )


@pytest.mark.parametrize(
    "url,expected",
    [
        ("https://www.youtube.com/watch?v=abcdefghijk", "abcdefghijk"),
        ("https://youtu.be/abcdefghijk?t=10", "abcdefghijk"),
        ("https://music.youtube.com/watch?v=abcdefghijk&list=RD", "abcdefghijk"),
        ("https://www.youtube.com/shorts/abcdefghijk", "abcdefghijk"),
        ("https://soundcloud.com/a/b", None),
    ],
)
def test_youtube_video_id(url, expected):
    assert similar.youtube_video_id(url) == expected


@pytest.mark.parametrize(
    "url,platform,expected",
    [
        ("https://www.youtube.com/watch?v=abcdefghijk", "", "youtube"),
        ("https://youtu.be/abcdefghijk", "", "youtube"),
        ("https://soundcloud.com/a/b", "", "soundcloud"),
        (None, "youtube", "youtube"),
        (None, "", None),
    ],
)
def test_provider_for(url, platform, expected):
    assert similar.provider_for(url, platform) == expected


def test_youtube_mix_skips_seed_and_invalid_entries(monkeypatch):
    def fake_extract(url, source, limit):
        assert "list=RDabcdefghijk" in url
        return [
            {"id": "abcdefghijk", "title": "Seed"},
            {
                "id": "klmnopqrstu",
                "title": "Next track",
                "uploader": "Artist",
                "duration": 200,
                "thumbnails": [{"url": "https://example.com/cover.jpg"}],
            },
            {"id": "bad", "title": "Bad id"},
            {"id": "zyxwvutsrqp", "title": ""},
        ]

    monkeypatch.setattr(similar, "_extract", fake_extract)
    rows = similar.youtube_mix("abcdefghijk", 10)
    assert [row["source_id"] for row in rows] == ["klmnopqrstu"]
    assert rows[0]["id"] == "youtube:klmnopqrstu"
    assert rows[0]["artist"] == "Artist"
    assert rows[0]["thumbnail"] == "https://example.com/cover.jpg"


@pytest.mark.parametrize("permalink_field", ["webpage_url", "url"])
def test_soundcloud_related_builds_url_and_maps(monkeypatch, permalink_field):
    def fake_extract(url, source, limit):
        assert url == "https://soundcloud.com/artist/track/recommended"
        return [
            {
                "id": 123456,
                "title": "Next",
                "uploader": "Someone",
                permalink_field: "https://soundcloud.com/someone/next",
            }
        ]

    monkeypatch.setattr(similar, "_extract", fake_extract)
    monkeypatch.setattr(similar.ytdlp, "soundcloud_track_meta", lambda ids: {})
    rows = similar.soundcloud_related("https://soundcloud.com/artist/track?si=abc", 10)
    assert rows[0]["source_id"] == "123456"
    assert rows[0]["source_url"] == "https://soundcloud.com/someone/next"


@pytest.fixture()
def isolated_dirs(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "data_dir", tmp_path / "data")
    monkeypatch.setattr(settings, "music_dir", tmp_path / "music")
    invalidate_cache()
    yield tmp_path
    invalidate_cache()


@pytest.fixture()
def api_client(isolated_dirs):
    app = FastAPI()
    app.include_router(routes.router)
    engine = create_async_engine(f"sqlite+aiosqlite:///{(isolated_dirs / 'api.db').as_posix()}")

    async def _create() -> None:
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)

    asyncio.run(_create())
    factory = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)

    async def override():
        async with factory() as session:
            yield session

    app.dependency_overrides[get_session] = override
    with TestClient(app) as client:
        yield client
    asyncio.run(engine.dispose())


@pytest_asyncio.fixture
async def session(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{(tmp_path / 'cache.db').as_posix()}")
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    factory = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
    async with factory() as db:
        yield db
    await engine.dispose()


def _track_file(root: Path, relative: str) -> None:
    path = root / relative
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"")


def test_similar_returns_platform_items_without_keys(api_client, isolated_dirs, monkeypatch):
    _track_file(isolated_dirs / "music", "Artist/Album/Song.mp3")

    async def fake_for_track(session, **kwargs):
        assert kwargs["relative_path"] == "Artist/Album/Song.mp3"
        return [
            {
                "title": "Song",
                "artist": "Artist",
                "in_library": True,
                "path": "Artist/Album/Song.mp3",
                "track": None,
            },
            {
                "title": "Next",
                "artist": "Band",
                "in_library": False,
                "path": None,
                "track": {
                    "id": "youtube:klmnopqrstu",
                    "source": "youtube",
                    "source_id": "klmnopqrstu",
                    "source_url": "https://www.youtube.com/watch?v=klmnopqrstu",
                    "title": "Next",
                    "artist": "Band",
                    "duration": 120,
                    "thumbnail": "",
                },
            },
        ], "complete"

    monkeypatch.setattr(similar, "for_track", fake_for_track)
    response = api_client.get("/api/similar", params={"path": "Artist/Album/Song.mp3"})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["items"][0]["in_library"] is True
    assert body["items"][1]["track"]["source_id"] == "klmnopqrstu"


def test_similar_returns_404_for_missing_track(api_client):
    response = api_client.get("/api/similar", params={"path": "missing.mp3"})
    assert response.status_code == 404


def test_preview_shows_local_items_without_starting_an_online_lookup(api_client, isolated_dirs, monkeypatch):
    music = isolated_dirs / "music"
    _track_file(music, "Artist/Album/Seed.mp3")
    _track_file(music, "Artist/Album/Other.mp3")

    def unexpected_search(*args, **kwargs):
        pytest.fail("A preview must not start a search")

    monkeypatch.setattr(similar.online, "search", unexpected_search)
    response = api_client.get("/api/similar", params={"path": "Artist/Album/Seed.mp3", "preview": "1"})

    assert response.status_code == 200
    assert response.json()["online_status"] == "pending"
    assert [item["path"] for item in response.json()["items"]] == ["Artist/Album/Other.mp3"]


async def test_platform_tracks_uses_cache(session, monkeypatch):
    calls = []

    def fake_mix(video_id, limit):
        calls.append(video_id)
        return [{"title": "Next", "artist": "Band", "source_id": "klmnopqrstu"}]

    monkeypatch.setattr(similar, "youtube_mix", fake_mix)
    source_url = "https://www.youtube.com/watch?v=abcdefghijk"

    first = await similar.platform_tracks(
        session,
        source_url=source_url,
        platform="youtube",
        title="Seed",
        artist="Artist",
        limit=10,
    )
    second = await similar.platform_tracks(
        session,
        source_url=source_url,
        platform="youtube",
        title="Seed",
        artist="Artist",
        limit=10,
    )
    assert first == second
    assert calls == ["abcdefghijk"]

    preview = await similar.platform_tracks(
        session,
        source_url=source_url,
        platform="youtube",
        title="Seed",
        artist="Artist",
        limit=10,
        preview=True,
    )
    assert preview == first
    assert calls == ["abcdefghijk"]

    third = await similar.platform_tracks(
        session,
        source_url=source_url,
        platform="youtube",
        title="Seed",
        artist="Artist",
        limit=10,
        refresh=True,
    )
    assert third == first
    assert calls == ["abcdefghijk", "abcdefghijk"]


async def test_platform_tracks_falls_back_to_artist_search(session, monkeypatch):
    monkeypatch.setattr(similar, "youtube_mix", lambda *_: [])

    def fake_search(source, query, *, quick):
        assert quick
        assert source == "youtube"
        if query != "Artist":
            return []
        return [
            {
                "id": "youtube:klmnopqrstu",
                "source": "youtube",
                "source_id": "klmnopqrstu",
                "source_url": "https://www.youtube.com/watch?v=klmnopqrstu",
                "title": "Other track",
                "artist": "Artist",
                "duration": 100,
                "thumbnail": "",
            }
        ]

    monkeypatch.setattr(similar.online, "search", fake_search)
    rows, status = await similar.platform_tracks(
        session,
        source_url="https://www.youtube.com/watch?v=abcdefghijk",
        platform="youtube",
        title="Seed",
        artist="Artist",
        limit=10,
    )
    assert status == "complete"
    assert [row["source_id"] for row in rows] == ["klmnopqrstu"]


async def test_platform_tracks_retries_mix_after_temporary_failure(session, monkeypatch):
    fallback = [{"title": "Other track", "source_id": "klmnopqrstu"}]
    recovered_mix = [{"title": "Mix track", "source_id": "zyxwvutsrqp"}]

    def failed_mix(video_id, limit):
        raise OSError("temporary failure")

    monkeypatch.setattr(similar, "youtube_mix", failed_mix)
    monkeypatch.setattr(similar.online, "search", lambda source, query, **_: fallback if query == "Artist" else [])
    seed = {
        "source_url": "https://www.youtube.com/watch?v=abcdefghijk",
        "platform": "youtube",
        "title": "Seed",
        "artist": "Artist",
        "limit": 10,
    }

    assert await similar.platform_tracks(session, **seed) == (fallback, "complete")
    monkeypatch.setattr(similar, "youtube_mix", lambda *_: recovered_mix)
    assert await similar.platform_tracks(session, **seed) == (recovered_mix, "complete")


async def test_slow_lookup_remains_pending_and_adds_recommendations_without_retry(session, monkeypatch):
    calls = []
    release = Event()
    tracks = [{"title": "Mixed track", "source_id": "klmnopqrstu"}]

    def slow_search(source, query, *, quick):
        calls.append(query)
        assert release.wait(timeout=3)
        return [{"title": "Seed", "artist": "Artist", "source_id": "abcdefghijk"}]

    def mix(video_id, limit):
        calls.append(video_id)
        return tracks

    monkeypatch.setattr(similar, "ONLINE_RESPONSE_WAIT", 0.1)
    monkeypatch.setattr(similar.online, "search", slow_search)
    monkeypatch.setattr(similar, "youtube_mix", mix)
    seed = {
        "source_url": None,
        "platform": "",
        "title": "Seed",
        "artist": "Artist",
        "limit": 10,
    }

    try:
        assert await similar.platform_tracks(session, **seed) == ([], "pending")
        assert await similar.platform_tracks(session, **seed, poll=True) == ([], "pending")
        assert await similar.platform_tracks(session, **seed, refresh=True) == ([], "pending")
        assert calls == ["Artist Seed"]
    finally:
        release.set()

    async with asyncio.timeout(3):
        while (result := await similar.platform_tracks(session, **seed, poll=True)) == ([], "pending"):
            pass
    assert result == (tracks, "complete")
    assert calls == ["Artist Seed", "abcdefghijk"]
    assert await similar.platform_tracks(session, **seed, preview=True) == (tracks, "complete")


async def test_poll_reads_empty_result_without_restarting_lookup(session, monkeypatch):
    searches = []

    def search(source, query, *, quick):
        searches.append(query)
        return []

    monkeypatch.setattr(similar.online, "search", search)
    seed = {"source_url": None, "platform": "", "title": "Seed", "artist": "Artist", "limit": 10}

    assert await similar.platform_tracks(session, **seed) == ([], "complete")
    assert await similar.platform_tracks(session, **seed, poll=True) == ([], "complete")
    assert searches == ["Artist Seed", "Seed Artist", "Artist"]


async def test_refresh_reuses_saved_seed_without_searching_youtube_again(session, monkeypatch):
    searches = []
    mixes = []
    tracks = [{"title": "Mixed track", "source_id": "klmnopqrstu"}]

    def search(source, query, *, quick):
        searches.append(query)
        return [{"title": "Seed", "artist": "Artist", "source_id": "abcdefghijk"}]

    def mix(video_id, limit):
        mixes.append(video_id)
        return tracks

    monkeypatch.setattr(similar.online, "search", search)
    monkeypatch.setattr(similar, "youtube_mix", mix)
    seed = {"source_url": None, "platform": "", "title": "Seed", "artist": "Artist", "limit": 10}

    assert await similar.platform_tracks(session, **seed) == (tracks, "complete")
    assert await similar.platform_tracks(session, **seed, refresh=True) == (tracks, "complete")
    assert searches == ["Artist Seed"]
    assert mixes == ["abcdefghijk", "abcdefghijk"]


async def test_for_track_merges_local_and_online(session, monkeypatch):
    library = [
        _library_track("Artist/Album/Seed.mp3", "Seed", "Artist", "Album"),
        _library_track("Artist/Album/Other.mp3", "Other", "Artist", "Album"),
        _library_track("Elsewhere/Unrelated.mp3", "Unrelated", "Nobody"),
    ]

    async def fake_platform(session, **kwargs):
        return [
            {
                "id": "youtube:klmnopqrstu",
                "source": "youtube",
                "source_id": "klmnopqrstu",
                "source_url": "https://www.youtube.com/watch?v=klmnopqrstu",
                "title": "Online",
                "artist": "Band",
                "duration": 120,
                "thumbnail": "",
            }
        ], "complete"

    monkeypatch.setattr(similar, "platform_tracks", fake_platform)
    items, status = await similar.for_track(
        session,
        relative_path="Artist/Album/Seed.mp3",
        title="Seed",
        artist="Artist",
        album="Album",
        source=None,
        sources={},
        library=library,
        limit=10,
    )
    assert status == "complete"
    assert items[0]["path"] == "Artist/Album/Other.mp3"
    assert items[-1]["title"] == "Online"
    assert items[-1]["in_library"] is False
