import httpx
import pytest
from fastapi import HTTPException

from app.core import online


@pytest.mark.asyncio
async def test_tail_validation_detects_capped_stream(monkeypatch):
    calls = []
    original = httpx.AsyncClient

    def install(handler):
        monkeypatch.setattr(
            httpx,
            "AsyncClient",
            lambda **kw: original(
                transport=httpx.MockTransport(handler),
                **{k: v for k, v in kw.items() if k != "transport"},
            ),
        )

    def capped(request):
        calls.append(request.headers["range"])
        return httpx.Response(403)

    install(capped)
    bad = {"url": "https://rr1.googlevideo.com/videoplayback", "protocol": "https", "content_length": 1000}
    assert await online._tail_valid(bad) is False
    assert "_validated" not in bad
    assert calls == ["bytes=744-999"]

    def ok(request):
        assert request.headers["range"] == "bytes=744-999"
        return httpx.Response(
            206, content=b"tail" * 64, headers={"Content-Range": "bytes 744-999/1000"}
        )

    install(ok)
    good = {"url": "https://rr1.googlevideo.com/videoplayback", "protocol": "https", "content_length": 1000}
    assert await online._tail_valid(good) is True
    assert good["_validated"] is True


@pytest.mark.asyncio
async def test_helper_error_falls_back_to_yt_dlp(monkeypatch):
    async def resolve(video):
        assert video == "abcdefgh123"
        return {"error": "unavailable"}

    monkeypatch.setattr(online.innertube, "resolve", resolve)
    monkeypatch.setattr(online.innertube, "available", lambda: True)
    monkeypatch.setattr(
        online,
        "resolve_audio",
        lambda *_: {"url": "https://example.org/fallback", "protocol": "https", "http_headers": {}},
    )
    key = ("youtube", online.track_url("youtube", "abcdefgh123"))
    online._streams.clear()
    online._resolving.clear()
    stream = await online._resolve_stream(key)
    assert stream["url"] == "https://example.org/fallback"
    online._streams.clear()


@pytest.mark.asyncio
async def test_helper_login_required_maps_to_403(monkeypatch):
    async def resolve(video):
        return {"error": "login_required"}

    monkeypatch.setattr(online.innertube, "resolve", resolve)
    monkeypatch.setattr(online.innertube, "available", lambda: True)
    monkeypatch.setattr(online, "resolve_audio", lambda *_: pytest.fail("must not call yt-dlp"))

    async def get_stream(key):
        return await online._race(key)

    monkeypatch.setattr(online, "_get_stream", get_stream)
    online._failures.clear()
    with pytest.raises(HTTPException) as exc:
        await online.stream_audio("youtube", "abcdefgh123", "bytes=0-")
    assert exc.value.status_code == 403
    assert online.playback_problem("abcdefgh123") == "login"
    online._failures.clear()


@pytest.mark.asyncio
async def test_sabr_receives_start_offset(monkeypatch):
    sent = []

    class Stdin:
        def write(self, data):
            sent.append(data)

        async def drain(self):
            return None

    class Stdout:
        def __init__(self):
            self.lines = [b"audio/webm\n"]
            self.done = False

        async def readline(self):
            return self.lines.pop(0) if self.lines else b""

        async def read(self, size):
            if not self.done:
                self.done = True
                return b"x" * 16
            return b""

    class Proc:
        returncode = None
        stdin = Stdin()
        stdout = Stdout()

        def kill(self):
            self.returncode = 1

        async def wait(self):
            return 0

    async def launch(*args):
        return Proc()

    monkeypatch.setattr(online.innertube, "_process", object())
    monkeypatch.setattr(online.innertube, "_launch", launch)
    audio = await online.innertube.sabr("abcdefgh123", start=12.5)
    assert audio is not None
    chunks, close, mime = audio
    assert mime == "audio/webm"
    assert sent and b'"startMs": 12500' in sent[0]
    await close()
    online.innertube._process = None
