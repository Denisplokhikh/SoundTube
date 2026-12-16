import asyncio
import threading
import time

import httpx
import pytest
from fastapi import HTTPException

from app.api import music
from app.core import online


@pytest.fixture(autouse=True)
def clean_stream_state():
    online._streams.clear()
    online._blocks.clear()
    online._failures.clear()
    yield
    for task in list(online._resolving.values()):
        if not task.done():
            task.cancel()
    online._resolving.clear()
    online._streams.clear()
    online._blocks.clear()
    online._failures.clear()


_ORIGINAL_ASYNC_CLIENT = httpx.AsyncClient


def install_transport(monkeypatch, handler):
    def factory(**kwargs):
        return _ORIGINAL_ASYNC_CLIENT(
            transport=httpx.MockTransport(handler),
            **{key: value for key, value in kwargs.items() if key != "transport"},
        )

    monkeypatch.setattr(httpx, "AsyncClient", factory)


@pytest.mark.asyncio
async def test_tail_validation_treats_transient_errors_as_unverified(monkeypatch):
    requests = []

    def timeout(request):
        requests.append(request)
        raise httpx.ReadTimeout("probe timed out", request=request)

    install_transport(monkeypatch, timeout)
    info = {
        "url": "https://rr1.googlevideo.com/videoplayback",
        "protocol": "https",
        "content_length": 1000,
    }
    assert await online._tail_valid(info) is True
    assert "_validated" not in info
    assert len(requests) == 1

    def throttled(request):
        return httpx.Response(503)

    install_transport(monkeypatch, throttled)
    assert await online._tail_valid(info) is True
    assert "_validated" not in info

    def recovered(request):
        return httpx.Response(
            206, content=b"tail" * 64, headers={"Content-Range": "bytes 744-999/1000"}
        )

    install_transport(monkeypatch, recovered)
    assert await online._tail_valid(info) is True
    assert info["_validated"] is True


@pytest.mark.asyncio
async def test_tail_timeout_does_not_trigger_ytdlp_fallback(monkeypatch):
    def timeout(request):
        raise httpx.ConnectTimeout("timed out", request=request)

    install_transport(monkeypatch, timeout)

    async def resolve(video):
        return {
            "url": "https://rr1.googlevideo.com/videoplayback",
            "protocol": "https",
            "content_length": 1000,
        }

    monkeypatch.setattr(online.innertube, "resolve", resolve)
    monkeypatch.setattr(online.innertube, "available", lambda: True)
    monkeypatch.setattr(online, "resolve_audio", lambda *_: pytest.fail("unexpected yt-dlp fallback"))
    key = ("youtube", online.track_url("youtube", "abcdefgh123"))
    stream = await online._resolve_stream(key)
    assert stream["innertube"] is True
    assert stream["url"] == "https://rr1.googlevideo.com/videoplayback"


@pytest.mark.asyncio
async def test_sabr_only_helper_result_triggers_sabr_in_play(monkeypatch):
    async def resolve(video):
        return {"error": "sabr_only"}

    async def sabr(video, start=0.0):
        assert video == "abcdefgh123"
        assert start == 0

        async def chunks():
            yield b"audio-bytes"

        async def close():
            closed.append(True)

        closed = []
        return chunks(), close, "audio/webm"

    monkeypatch.setattr(online.innertube, "resolve", resolve)
    monkeypatch.setattr(online.innertube, "available", lambda: True)
    monkeypatch.setattr(online.innertube, "sabr", sabr)
    monkeypatch.setattr(online, "resolve_audio", lambda *_: pytest.fail("unexpected yt-dlp call"))
    response = await online.stream_audio("youtube", "abcdefgh123", "bytes=0-")
    assert response.media_type == "audio/webm"
    assert response.headers["accept-ranges"] == "none"
    assert b"".join([chunk async for chunk in response.body_iterator]) == b"audio-bytes"
    await response.cleanup()
    assert online.playback_problem("abcdefgh123") is None


@pytest.mark.asyncio
async def test_sabr_only_falls_back_to_ytdlp_when_sabr_unavailable(monkeypatch):
    async def resolve(video):
        return {"error": "sabr_only"}

    async def sabr(video, start=0.0):
        return None

    calls = []

    def resolve_audio(source, url):
        calls.append((source, url))
        return {"url": "https://fallback.example/audio", "protocol": "https"}

    async def open_audio(source, info, byte_range, start):
        return info["url"]

    monkeypatch.setattr(online.innertube, "resolve", resolve)
    monkeypatch.setattr(online.innertube, "available", lambda: True)
    monkeypatch.setattr(online.innertube, "sabr", sabr)
    monkeypatch.setattr(online, "resolve_audio", resolve_audio)
    monkeypatch.setattr(online, "_open_audio", open_audio)
    result = await online.stream_audio("youtube", "abcdefgh123", None)
    assert result == "https://fallback.example/audio"
    assert len(calls) == 1


@pytest.mark.asyncio
async def test_race_uses_slow_primary_when_backup_fails(monkeypatch):
    async def resolve(video):
        await asyncio.sleep(0.15)
        return {"url": "https://example.org/audio", "protocol": "https"}

    def resolve_audio(*_):
        raise online.yt_dlp.utils.DownloadError("backup failed")

    real_wait = asyncio.wait

    async def fast_wait(tasks, *, timeout=None, return_when=asyncio.ALL_COMPLETED):
        if timeout == 2.5:
            timeout = 0.05
        return await real_wait(tasks, timeout=timeout, return_when=return_when)

    monkeypatch.setattr(online.innertube, "resolve", resolve)
    monkeypatch.setattr(online, "resolve_audio", resolve_audio)
    monkeypatch.setattr(online.asyncio, "wait", fast_wait)
    try:
        result = await online._race(("youtube", online.track_url("youtube", "abcdefgh123")))
    finally:
        monkeypatch.setattr(online.asyncio, "wait", real_wait)
    assert result["url"] == "https://example.org/audio"


@pytest.mark.asyncio
async def test_race_abandoned_primary_exception_is_observed_and_does_not_block(monkeypatch):
    started = asyncio.Event()
    release = asyncio.Event()
    failed = asyncio.Event()
    calls = []

    async def resolve(video):
        calls.append(video)
        if len(calls) == 1:
            started.set()
            await release.wait()
            failed.set()
            raise RuntimeError("helper failed after caller left")
        return {"url": "https://example.org/audio", "protocol": "https"}

    monkeypatch.setattr(online.innertube, "resolve", resolve)
    loop = asyncio.get_running_loop()
    seen = []
    original_handler = loop.get_exception_handler()
    loop.set_exception_handler(lambda loop, context: seen.append(context))
    key = ("youtube", online.track_url("youtube", "abcdefgh123"))
    try:
        task = asyncio.create_task(online._race(key))
        await started.wait()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        release.set()
        await asyncio.wait_for(failed.wait(), 2)
        for _ in range(3):
            await asyncio.sleep(0)
        result = await online._race(("youtube", online.track_url("youtube", "bcdefgh1234")))
        assert result["url"] == "https://example.org/audio"
        assert len(calls) == 2
        assert not seen
    finally:
        loop.set_exception_handler(original_handler)
        release.set()


@pytest.mark.asyncio
async def test_failed_innertube_stream_refreshes_with_ytdlp_backup(monkeypatch):
    key = ("youtube", online.track_url("youtube", "abcdefgh123"))
    old = {"url": "https://old.example/audio", "protocol": "https", "innertube": True}
    online._streams[key] = (time.monotonic() + 60, old)
    calls = []
    opened = []

    def resolve_audio(source, url):
        calls.append((source, url))
        return {"url": "https://fresh.example/audio", "protocol": "https"}

    async def open_audio(source, info, byte_range, start):
        opened.append(info["url"])
        if info["url"] == old["url"]:
            return None
        return info["url"]

    monkeypatch.setattr(online, "resolve_audio", resolve_audio)
    monkeypatch.setattr(online, "_open_audio", open_audio)
    result = await online.stream_audio("youtube", "abcdefgh123", None)
    assert result == "https://fresh.example/audio"
    assert len(calls) == 1
    assert opened == [old["url"], "https://fresh.example/audio"]
    assert online._streams[key][1]["url"] == "https://fresh.example/audio"


@pytest.mark.asyncio
async def test_failed_innertube_stream_falls_back_to_sabr_when_backup_fails(monkeypatch):
    key = ("youtube", online.track_url("youtube", "abcdefgh123"))
    old = {"url": "https://old.example/audio", "protocol": "https", "innertube": True}
    online._streams[key] = (time.monotonic() + 60, old)
    sabr_calls = []

    def resolve_audio(*_):
        raise online.yt_dlp.utils.DownloadError("Video unavailable")

    async def open_audio(source, info, byte_range, start):
        return None

    async def sabr(video, start=0.0):
        sabr_calls.append((video, start))

        async def chunks():
            yield b"sabr"

        async def close():
            return None

        return chunks(), close, "audio/webm"

    monkeypatch.setattr(online, "resolve_audio", resolve_audio)
    monkeypatch.setattr(online, "_open_audio", open_audio)
    monkeypatch.setattr(online.innertube, "sabr", sabr)
    response = await online.stream_audio("youtube", "abcdefgh123", None)
    assert response.media_type == "audio/webm"
    assert sabr_calls == [("abcdefgh123", 0)]
    assert b"".join([chunk async for chunk in response.body_iterator]) == b"sabr"
    await response.cleanup()


@pytest.mark.asyncio
async def test_open_audio_error_releases_upstream_and_client(monkeypatch):
    class TrackingStream(httpx.AsyncByteStream):
        def __init__(self):
            self.closed = False

        async def __aiter__(self):
            yield b"error"

        async def aclose(self):
            self.closed = True

    stream = TrackingStream()
    created = []
    original = httpx.AsyncClient

    def handler(request):
        return httpx.Response(500, stream=stream)

    def factory(**kwargs):
        client = original(
            transport=httpx.MockTransport(handler),
            **{key: value for key, value in kwargs.items() if key != "transport"},
        )
        created.append(client)
        return client

    monkeypatch.setattr(httpx, "AsyncClient", factory)
    info = {"url": "https://example.org/audio", "protocol": "https"}
    with pytest.raises(HTTPException) as exc:
        await online._open_audio("soundcloud", info, None, 0)
    assert exc.value.status_code == 502
    assert stream.closed is True
    assert len(created) == 1 and created[0].is_closed


@pytest.mark.asyncio
async def test_stream_audio_problem_classification_network_vs_unavailable(monkeypatch):
    async def network(source, identifier, byte_range, *, start=0):
        raise httpx.ConnectError("connection refused")

    monkeypatch.setattr(online, "_play", network)
    with pytest.raises(httpx.ConnectError):
        await online.stream_audio("youtube", "abcdefgh123", "bytes=0-")
    assert online.playback_problem("abcdefgh123") == "network"
    assert music.playback_status("abcdefgh123") == {"problem": "network"}

    async def unavailable(source, identifier, byte_range, *, start=0):
        raise online.yt_dlp.utils.DownloadError("Video unavailable")

    monkeypatch.setattr(online, "_play", unavailable)
    with pytest.raises(online.yt_dlp.utils.DownloadError):
        await online.stream_audio("youtube", "bcdefgh1234", "bytes=0-")
    assert online.playback_problem("bcdefgh1234") == "unavailable"

    async def login(source, identifier, byte_range, *, start=0):
        raise online.StreamLoginRequired("login_required")

    monkeypatch.setattr(online, "_play", login)
    with pytest.raises(HTTPException) as exc:
        await online.stream_audio("youtube", "cdefgh12345", "bytes=0-")
    assert exc.value.status_code == 403
    assert exc.value.detail == "YouTube login required"
    assert online.playback_problem("cdefgh12345") == "login"


@pytest.mark.asyncio
async def test_blocks_cache_is_bounded_by_entries_and_bytes(monkeypatch):
    monkeypatch.setattr(online, "HEAD_SIZE", 2)
    monkeypatch.setattr(online, "BLOCK_SIZE", 3)
    monkeypatch.setattr(online, "BLOCK_CACHE_ENTRIES", 2)
    monkeypatch.setattr(online, "BLOCK_CACHE_BYTES", 5)
    data = b"0123456789"
    original = httpx.AsyncClient

    def handler(request):
        start, end = map(int, request.headers["Range"][6:].split("-"))
        return httpx.Response(
            206,
            content=data[start:end + 1],
            headers={"Content-Range": f"bytes {start}-{end}/{len(data)}"},
        )

    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda **kwargs: original(transport=httpx.MockTransport(handler)),
    )
    info = {"url": "https://example.org/bounded", "protocol": "https"}
    response = await online._bounded(info, {}, 0, None, False)
    assert b"".join([chunk async for chunk in response.body_iterator]) == data
    await response.cleanup()
    assert 0 < len(online._blocks) <= 2
    assert sum(len(item[1]) for item in online._blocks.values()) <= 5


@pytest.mark.asyncio
async def test_clear_streams_while_resolving_keeps_new_task_and_cache_clean(monkeypatch):
    started = threading.Event()
    release = threading.Event()

    def resolve_audio(source, url):
        if not started.is_set():
            started.set()
            release.wait(timeout=5)
            return {"url": "https://old.example/audio", "protocol": "https"}
        return {"url": "https://new.example/audio", "protocol": "https"}

    monkeypatch.setattr(online, "resolve_audio", resolve_audio)
    monkeypatch.setattr(online.innertube, "available", lambda: False)
    key = ("youtube", online.track_url("youtube", "abcdefgh123"))
    try:
        old_task = online._start_resolving(key)
        await asyncio.to_thread(started.wait, 2)
        assert online._resolving.get(key) is old_task
        online.clear_streams()
        assert not online._streams and not online._blocks and not online._resolving
        new_task = online._start_resolving(key)
        await asyncio.sleep(0)
        await asyncio.sleep(0)
        assert online._resolving.get(key) is new_task
        release.set()
        stream = await asyncio.wait_for(new_task, 2)
        assert stream["url"] == "https://new.example/audio"
        assert online._streams[key][1] is stream
        assert key not in online._resolving
        assert old_task.cancelled()
    finally:
        release.set()
