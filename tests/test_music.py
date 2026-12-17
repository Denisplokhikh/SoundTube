import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import music
from app.core import online


@pytest.mark.asyncio
async def test_bounded_seek_and_warm_head(monkeypatch):
    monkeypatch.setattr(online, "HEAD_SIZE", 3)
    monkeypatch.setattr(online, "BLOCK_SIZE", 4)
    calls = []

    def get(request):
        value = request.headers["Range"]
        calls.append(value)
        start, end = map(int, value[6:].split("-"))
        return httpx.Response(206, content=b"abcdefghij"[start:end+1],
                              headers={"Content-Range": f"bytes {start}-{end}/10"})

    constructor = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: constructor(transport=httpx.MockTransport(get)))
    info = {"url": "https://example.com/a", "protocol": "https",
            "head": ({"content-range": "bytes 0-2/10"}, b"abc")}
    for requested, expected in [("bytes=0-", b"abcdefghij"), ("bytes=2-7", b"cdefgh")]:
        response = await online._open_audio("youtube", info, requested, 0)
        assert int(response.headers["content-length"]) == len(expected)
        assert b"".join([chunk async for chunk in response.body_iterator]) == expected
        await response.cleanup()
    replay = await online._open_audio("youtube", info, "bytes=0-", 0)
    assert b"".join([chunk async for chunk in replay.body_iterator]) == b"abcdefghij"
    await replay.cleanup()
    online._blocks.clear()
    assert calls == ["bytes=3-6", "bytes=7-9", "bytes=2-4", "bytes=5-7"]


def test_history_is_local_and_clearable(monkeypatch, tmp_path):
    monkeypatch.setattr(music.settings, "data_dir", tmp_path)
    app = FastAPI()
    app.include_router(music.router)
    path = "/api/music/history"
    headers = {"X-SoundTube": "desktop"}
    with TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 9000)) as client:
        assert client.get(path).status_code == 403
        assert client.post(path, headers=headers, json={"id":"abc", "title":"Example"}).is_success
        assert client.get(path, headers=headers).json()[0]["title"] == "Example"
        assert client.delete(path, headers=headers).is_success
        assert not client.get(path, headers=headers).json()
    with TestClient(app, base_url="http://127.0.0.1", client=("192.168.1.7", 9000)) as client:
        assert client.get(path, headers=headers).status_code == 403


def test_catalog_filters_and_formats(monkeypatch):
    class Catalog:
        def search(self, q, filter, limit):
            assert filter == "songs"
            return [{"videoId": "wrong"}, {"videoId": "abcdefgh123", "title": "Song",
                     "artists": [{"name": "Alice"}], "thumbnails": [{"url": "https://example.org"}]}]

    monkeypatch.setattr(music, "YTMusic", lambda **kwargs: Catalog())
    music.catalogue.cache_clear()
    rows = music.catalogue("songs", "test song", 0)
    assert [(x["id"], x["artist"]) for x in rows] == [("youtube:abcdefgh123", "Alice")]
    music.catalogue.cache_clear()


def test_artist_catalog_falls_back_to_uploader_channels(monkeypatch):
    class Catalog:
        def search(self, q, filter=None, limit=15):
            if filter == "artists":
                return []
            return [
                {
                    "videoId": "4C_16B9GsJA",
                    "title": "RessyMusic- Late Summer Shore",
                    "artists": [{"name": "RessyMusic", "id": "UCwjAB3YWd9pCzDAOv5mXxoA"}],
                },
                {
                    "videoId": "other000001",
                    "title": "Other",
                    "artists": [{"name": "Someone Else", "id": "UCsomeone0000000000000"}],
                },
            ]

    monkeypatch.setattr(music, "YTMusic", lambda **kwargs: Catalog())
    music.catalogue.cache_clear()
    rows = music.catalogue("artists", "RessyMusic", 0)
    assert rows == [{
        "browse": "UCwjAB3YWd9pCzDAOv5mXxoA",
        "kind": "artist",
        "title": "RessyMusic",
        "thumbnail": "",
    }]
    music.catalogue.cache_clear()


@pytest.mark.asyncio
async def test_innertube_response_skips_delayed_backup(monkeypatch):
    async def resolve(video):
        assert video == "abcdefgh123"
        return {"url": "https://example.org/audio", "protocol": "https"}

    monkeypatch.setattr(online.innertube, "resolve", resolve)
    monkeypatch.setattr(online, "resolve_audio", lambda *_: pytest.fail("unexpected backup"))
    result = await online._race(("youtube", online.track_url("youtube", "abcdefgh123")))
    assert result["innertube"]


@pytest.mark.asyncio
@pytest.mark.parametrize("approved", [True, False])
async def test_google_return_page(monkeypatch, approved):
    import asyncio
    import re
    from urllib.parse import parse_qs, urlsplit
    from fastapi import HTTPException
    from app.core import google_music as google

    monkeypatch.setenv("SOUNDTUBE_GOOGLE_CLIENT_ID", "test.apps.googleusercontent.com")
    monkeypatch.setenv("SOUNDTUBE_GOOGLE_CLIENT_SECRET", "fake")
    links = []
    stored = []
    monkeypatch.setattr(google.webbrowser, "open", lambda url: links.append(url) or True)
    monkeypatch.setattr(google, "credentials", stored.append)
    monkeypatch.setattr(google.InstalledAppFlow, "fetch_token", lambda self, **kw: None)
    monkeypatch.setattr(google.InstalledAppFlow, "credentials", property(lambda self: type(
        "Token", (), {"to_json": lambda self: "test-token"})()))
    task = asyncio.create_task(asyncio.to_thread(google.login))
    for _ in range(100):
        if links or task.done():
            break
        await asyncio.sleep(0.02)
    params = parse_qs(urlsplit(links[0]).query)
    assert params["code_challenge_method"] == ["S256"]
    async with httpx.AsyncClient(base_url=params["redirect_uri"][0], trust_env=False) as client:
        assert (await client.get("/?state=bad")).status_code == 404
        query = {"state": params["state"][0]}
        query.update({"code": "test"} if approved else {"error": "access_denied"})
        page = await client.get("/", params=query)
        if not approved:
            with pytest.raises(HTTPException):
                await task
            assert page.status_code == 400 and not stored
            return
        await task
        assert stored == ["test-token"]
        assert "Вернуться в SoundTube" in page.text
        assert (await client.post("/return/wrong")).status_code == 404
        path = re.search('action="([^"]+)"', page.text)[1]
        assert (await client.post(path)).status_code == 200
        assert await google.wait_for_return()


def test_youtube_profile_and_likes(monkeypatch):
    from app.core import google_music as google

    def reply(request):
        resource = request.url.path.split("/")[-1]
        items = {
            "channels": [{"snippet": {"title": "Listener", "thumbnails": {"default": {"url": "https://example.org/a"}}}}],
            "playlists": [],
            "videos": [{"id": kind, "snippet": {"title": "Test", "categoryId": kind}} for kind in ("10", "22")],
        }
        return httpx.Response(200, json={"items": items[resource]})

    monkeypatch.setattr(google, "credentials", lambda: "{}")
    monkeypatch.setattr(google.Credentials, "from_authorized_user_info", lambda data: None)
    monkeypatch.setattr(google, "AuthorizedSession", lambda auth: httpx.Client(transport=httpx.MockTransport(reply)))
    google.library.cache_clear()
    user = google.library(0)
    google.library.cache_clear()
    assert user["avatar"] == "https://example.org/a"
    assert user["name"] == "Listener" and len(user["likes"]) == 1


@pytest.mark.asyncio
async def test_login_failure_is_actionable(monkeypatch):
    async def refused(key):
        raise online.yt_dlp.utils.DownloadError("Sign in to confirm you’re not a bot")
    monkeypatch.setattr(online, "_get_stream", refused)
    with pytest.raises(music.HTTPException) as exc:
        await online.stream_audio("youtube", "abcdefgh123", "bytes=0-")
    assert exc.value.status_code == 403
    assert online.playback_problem("abcdefgh123") == "login"
    online._failures.clear()


@pytest.mark.asyncio
async def test_helper_starts_once_on_first_resolve(monkeypatch, tmp_path):
    from unittest.mock import AsyncMock, Mock
    from app.core import innertube

    monkeypatch.setattr(innertube, "_lib", tmp_path)
    monkeypatch.setattr(innertube.settings, "proxy", None)
    proc = Mock()
    proc.stdout.readline = AsyncMock(return_value=b'{"url":"https://audio.example"}')
    launch = AsyncMock(return_value=proc)
    monkeypatch.setattr(innertube, "_launch", launch)
    monkeypatch.setattr(innertube, "_send", AsyncMock())
    await innertube.start()
    try:
        assert innertube.available()
        launch.assert_not_called()
        for video in ("a", "b"):
            assert await innertube.resolve(video) == {"url": "https://audio.example"}
        launch.assert_awaited_once_with()
    finally:
        await innertube.stop()
    assert not innertube.available()


@pytest.mark.asyncio
async def test_busy_player_queues_real_play(monkeypatch):
    from app.core import innertube
    monkeypatch.setattr(innertube, "_process", object())
    async with innertube._lock:
        assert innertube.available()


def test_private_session_is_youtube_only(tmp_path, monkeypatch):
    from app.core import innertube

    jar = tmp_path / "sample.txt"
    jar.write_text("# Netscape HTTP Cookie File\n"
                   ".youtube.com\tTRUE\t/\tTRUE\t2147483647\tTest\tvalid\n"
                   ".example.org\tTRUE\t/\tTRUE\t2147483647\tOther\tinvalid\n"
                   ".youtube.com\tTRUE\t/\tTRUE\t1\tExpired\tinvalid\n")
    monkeypatch.setattr(music.settings, "youtube_cookies", jar)
    assert innertube._session() == "Test=valid"
    monkeypatch.setattr(music.settings, "youtube_cookies", None)
    assert innertube._session() == ""


@pytest.mark.asyncio
async def test_failed_backup_does_not_cancel_playback(monkeypatch):
    import asyncio

    async def resolve(video):
        await asyncio.sleep(0.85)
        return {"url":"https://example.org/play", "protocol":"https"}

    def backup(*args):
        raise online.yt_dlp.utils.DownloadError("Login required")

    monkeypatch.setattr(online.innertube, "resolve", resolve)
    monkeypatch.setattr(online, "resolve_audio", backup)
    result = await online._race(("youtube", online.track_url("youtube", "abcdefgh123")))
    assert result["innertube"] and result["url"].endswith("play")

@pytest.mark.asyncio
async def test_search_route_maps_base_yt_dlp_errors_to_502(monkeypatch):
    from fastapi import HTTPException
    from app.api import routes
    from app.core import online as online_module

    def fail(*_args, **_kwargs):
        raise online_module.yt_dlp.utils.YoutubeDLError("expired")

    monkeypatch.setattr(routes.online, "search", fail)
    with pytest.raises(HTTPException) as exc:
        await routes.search_tracks("youtube", "query")
    assert exc.value.status_code == 502
