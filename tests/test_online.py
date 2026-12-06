import asyncio

import httpx
import pytest
from fastapi import HTTPException

from app.core import online


@pytest.fixture(autouse=True)
def clear_streams():
    online._streams.clear()
    yield
    online._streams.clear()


@pytest.mark.parametrize("source,value", [
    ("youtube", "https://example.com"),
    ("soundcloud", "123/extra"),
    ("youtube", ""),
])
async def test_invalid_id_never_opens_upstream(source, value):
    with pytest.raises(HTTPException) as error:
        await online.stream_audio(source, value, None)
    assert error.value.status_code == 422


def test_search_normalizes_flat_entries_and_reuses_results(monkeypatch):
    calls = []

    def extract(self, url, download):
        calls.append(url)
        assert not download and self.params["extract_flat"] == "in_playlist"
        return {"entries": [None, {"id": "5", "title": "Live", "is_live": True}, {
            "id": "42", "title": "First recording", "uploader": "Composer",
            "webpage_url": "https://soundcloud.com/composer/first",
            "thumbnails": [{"url": "https://example.com/cover.jpg"}],
        }]}

    monkeypatch.setattr(online.yt_dlp.YoutubeDL, "extract_info", extract)
    online._search.cache_clear()
    try:
        for _ in range(2):
            rows = online._search("soundcloud", "first recording", 1)
            assert [r["id"] for r in rows] == ["soundcloud:42"]
            assert rows[0]["artist"] == "Composer"
            assert rows[0]["source_url"] == "https://soundcloud.com/composer/first"
        assert calls == ["scsearch10:first recording"]
    finally:
        online._search.cache_clear()


async def test_byte_range_forwarded_and_connection_closed(monkeypatch):
    def resolve(*_):
        return {"protocol": "https", "url": "https://example.com/audio"}

    def upstream(request):
        assert request.headers["range"] == "bytes=4-6"
        return httpx.Response(206, headers={"Content-Range": "bytes 4-6/7"},
                              stream=httpx.ByteStream(b"abc"))

    client = httpx.AsyncClient(transport=httpx.MockTransport(upstream))
    monkeypatch.setattr(online, "resolve_audio", resolve)
    monkeypatch.setattr(httpx, "AsyncClient", lambda **_: client)
    response = await online.stream_audio("youtube", "abcdefgh123", "bytes=4-6")
    assert response.status_code == 206
    assert response.headers["content-range"] == "bytes 4-6/7"
    assert b"".join([chunk async for chunk in response.body_iterator]) == b"abc"
    await response.cleanup()
    assert client.is_closed


async def test_hls_process_reaped_on_client_disconnect(monkeypatch):
    import io
    from unittest.mock import Mock

    process = Mock(stdout=io.BytesIO(b"mp3 data"))
    process.poll.return_value = None
    spawn = Mock(return_value=process)
    monkeypatch.setattr(online.subprocess, "Popen", spawn)
    monkeypatch.setattr(online, "resolve_audio", lambda *_: {
        "protocol": "m3u8_native", "url": "https://example.com/audio.m3u8",
    })
    response = await online.stream_audio("soundcloud", "123", None, start=30.5)
    args = spawn.call_args.args[0]
    seek = args.index("-ss")
    assert args[seek + 1:seek + 3] == ["30.500", "-i"]

    async def disconnect():
        return {"type": "http.disconnect"}

    async def send(_):
        pass

    await response({"type": "http", "asgi": {"spec_version": "2.3"}}, disconnect, send)
    process.kill.assert_called_once()
    process.wait.assert_called_once()
    assert process.stdout.closed


async def test_prepare_and_play_share_resolution_and_cache(monkeypatch):
    calls = []

    def resolve(*args):
        calls.append(args)
        return {"protocol": "https", "url": "https://example.com/audio"}

    async def open_audio(source, info, byte_range, start):
        return info["url"], byte_range

    monkeypatch.setattr(online, "resolve_audio", resolve)
    monkeypatch.setattr(online, "_open_audio", open_audio)
    online.prepare_audio("youtube", "abcdefgh123")
    first, seek = await asyncio.gather(
        online.stream_audio("youtube", "abcdefgh123", None),
        online.stream_audio("youtube", "abcdefgh123", "bytes=4-"),
    )
    assert first == ("https://example.com/audio", None)
    assert seek == ("https://example.com/audio", "bytes=4-")
    assert await online.stream_audio("youtube", "abcdefgh123", None) == first
    assert len(calls) == 1


async def test_rejected_stream_address_is_refreshed(monkeypatch):
    urls = iter(("expired", "fresh"))
    monkeypatch.setattr(online, "resolve_audio", lambda *_: {"url": next(urls)})

    async def open_audio(source, info, byte_range, start):
        if info["url"] == "fresh":
            return info["url"]

    monkeypatch.setattr(online, "_open_audio", open_audio)
    assert await online.stream_audio("youtube", "abcdefgh123", None) == "fresh"
    assert await online.stream_audio("youtube", "abcdefgh123", "bytes=4-") == "fresh"


async def test_online_lyrics_use_track_metadata_without_local_file(monkeypatch):
    from app.api.routes import online_lyrics
    from app.core import lyrics

    async def lookup(**metadata):
        assert metadata == {"title": "Song", "artist": "Artist", "album": None, "duration": 120}
        return {"syncedLyrics": "[00:05.00]First line"}

    monkeypatch.setattr(lyrics, "fetch_lrclib", lookup)
    result = await online_lyrics("soundcloud", "123", "Song", "Artist", 120)
    assert result.path == "soundcloud:123"
    assert result.found and result.synced
    assert result.lines[0].time == 5
