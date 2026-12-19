import asyncio
import json
from unittest.mock import AsyncMock

import pytest

from app.core import innertube


class FakeStdin:
    def __init__(self, proc):
        self.proc = proc
        self.data = []

    def write(self, chunk):
        self.data.append(chunk)

    async def drain(self):
        return None

    def close(self):
        self.proc.returncode = 0


class FakeStdout:
    def __init__(self, lines=None, chunks=None, block=False):
        self.lines = list(lines or [])
        self.chunks = list(chunks or [])
        self.block = block
        self.read_event = asyncio.Event()

    async def readline(self):
        if self.lines:
            return self.lines.pop(0)
        if self.block:
            await self.read_event.wait()
        return b""

    async def read(self, _size=-1):
        if self.chunks:
            value = self.chunks.pop(0)
            self.read_event.set()
            return value
        if self.block:
            await self.read_event.wait()
        return b""


class FakeProc:
    def __init__(self, lines=None, chunks=None, block=False):
        self.returncode = None
        self.killed = False
        self.stdin = FakeStdin(self)
        self.stdout = FakeStdout(lines, chunks, block=block)

    def kill(self):
        self.killed = True
        self.returncode = -9

    async def wait(self):
        while self.returncode is None:
            await asyncio.sleep(0.005)
        return self.returncode


@pytest.fixture(autouse=True)
def _clean_innertube(monkeypatch, tmp_path):
    monkeypatch.setattr(innertube, "_lib", tmp_path)
    monkeypatch.setattr(innertube.settings, "proxy", None)
    monkeypatch.setattr(innertube, "_process", None)
    monkeypatch.setattr(innertube, "_enabled", False)
    monkeypatch.setattr(innertube, "_active_streams", 0)
    monkeypatch.setattr(innertube, "_idle_task", None)
    monkeypatch.setattr(innertube, "_last_used", 0.0)
    yield


def test_default_idle_timeout_is_short_enough():
    assert 30 <= innertube.INNERTUBE_IDLE_SECONDS <= 60


@pytest.mark.asyncio
async def test_idle_watchdog_stops_jvm_after_timeout(monkeypatch):
    monkeypatch.setattr(innertube, "INNERTUBE_IDLE_SECONDS", 0.05)
    proc = FakeProc([b'{"url":"https://audio.example"}\n'])
    launch = AsyncMock(return_value=proc)
    monkeypatch.setattr(innertube, "_launch", launch)
    monkeypatch.setattr(innertube, "_send", AsyncMock())
    await innertube.start()
    try:
        assert await innertube.resolve("a") == {"url": "https://audio.example"}
        assert innertube._process is proc
        await asyncio.sleep(0.2)
        assert proc.returncode is not None
        assert innertube._process is None
    finally:
        await innertube.stop()


@pytest.mark.asyncio
async def test_sabr_stream_keeps_idle_jvm_alive_until_closed(monkeypatch):
    monkeypatch.setattr(innertube, "INNERTUBE_IDLE_SECONDS", 0.05)
    persistent = FakeProc([b'{"url":"https://audio.example"}\n'])
    streaming = FakeProc(
        lines=[b"audio/mp4\n"],
        chunks=[b"audio-bytes", b""],
    )
    launched = []

    async def launch(*args):
        launched.append(args)
        return streaming if args == ("sabr",) else persistent

    monkeypatch.setattr(innertube, "_launch", launch)
    monkeypatch.setattr(innertube, "_send", AsyncMock())
    await innertube.start()
    try:
        assert await innertube.resolve("a") == {"url": "https://audio.example"}
        chunks, close, mime = await innertube.sabr("abcdefgh123")
        assert mime == "audio/mp4"
        first = await chunks.__anext__()
        assert first == b"audio-bytes"
        await asyncio.sleep(0.2)
        # SABR stream is active: persistent JVM must stay alive and SABR process too.
        assert innertube._process is persistent
        assert streaming.returncode is None
        await close()
        await asyncio.sleep(0.2)
        assert persistent.returncode is not None
        assert innertube._process is None
    finally:
        await innertube.stop()


@pytest.mark.asyncio
async def test_resolve_relaunches_after_idle_stop(monkeypatch):
    monkeypatch.setattr(innertube, "INNERTUBE_IDLE_SECONDS", 0.05)
    procs = [
        FakeProc([b'{"url":"https://one.example"}\n']),
        FakeProc([b'{"url":"https://two.example"}\n']),
    ]
    launch = AsyncMock(side_effect=procs)
    monkeypatch.setattr(innertube, "_launch", launch)
    monkeypatch.setattr(innertube, "_send", AsyncMock())
    await innertube.start()
    try:
        assert await innertube.resolve("a") == {"url": "https://one.example"}
        await asyncio.sleep(0.2)
        assert launch.await_count == 1
        assert await innertube.resolve("b") == {"url": "https://two.example"}
        assert launch.await_count == 2
        assert innertube._process is procs[1]
    finally:
        await innertube.stop()


@pytest.mark.asyncio
async def test_stop_cancels_idle_task(monkeypatch):
    monkeypatch.setattr(innertube, "INNERTUBE_IDLE_SECONDS", 60)
    proc = FakeProc([b'{"url":"https://audio.example"}\n'])
    monkeypatch.setattr(innertube, "_launch", AsyncMock(return_value=proc))
    monkeypatch.setattr(innertube, "_send", AsyncMock())
    await innertube.start()
    assert await innertube.resolve("a") == {"url": "https://audio.example"}
    assert innertube._idle_task is not None
    await innertube.stop()
    assert innertube._idle_task is None
    assert proc.returncode is not None


def test_jvm_command_has_memory_flags(monkeypatch, tmp_path):
    monkeypatch.setattr(innertube, "_lib", tmp_path)
    cmd = innertube._jvm_command("java", "sabr")
    for flag in (
        "-Xmx128m",
        "-XX:+UseSerialGC",
        "-XX:ActiveProcessorCount=2",
        "-XX:MaxMetaspaceSize=96m",
        "-XX:ReservedCodeCacheSize=48m",
        "-XX:TieredStopAtLevel=1",
        "-Xss512k",
    ):
        assert flag in cmd
    assert cmd[0] == "java"
    assert cmd[-2:] == ["MainKt", "sabr"]
    assert str(tmp_path / "*") in cmd


@pytest.mark.asyncio
async def test_launch_uses_jvm_command(monkeypatch, tmp_path):
    monkeypatch.setattr(innertube, "_lib", tmp_path)
    captured = {}

    async def fake_exec(*args, **kwargs):
        captured["args"] = args
        return FakeProc()

    monkeypatch.setattr(innertube.asyncio, "create_subprocess_exec", fake_exec)
    monkeypatch.setattr(innertube.os, "name", "posix")
    await innertube._launch("sabr")
    assert captured["args"][0] == "java"
    assert "-XX:+UseSerialGC" in captured["args"]
    assert captured["args"][-2:] == ("MainKt", "sabr")


@pytest.mark.asyncio
async def test_concurrent_resolve_uses_single_process(monkeypatch):
    monkeypatch.setattr(innertube, "INNERTUBE_IDLE_SECONDS", 60)
    proc = FakeProc([
        b'{"url":"https://one.example"}\n',
        b'{"url":"https://two.example"}\n',
    ])
    launch = AsyncMock(return_value=proc)
    monkeypatch.setattr(innertube, "_launch", launch)
    monkeypatch.setattr(innertube, "_send", AsyncMock())
    await innertube.start()
    try:
        one, two = await asyncio.gather(innertube.resolve("a"), innertube.resolve("b"))
        assert one == {"url": "https://one.example"}
        assert two == {"url": "https://two.example"}
        assert launch.await_count == 1
    finally:
        await innertube.stop()

@pytest.mark.asyncio
async def test_resolve_during_idle_shutdown_rearms_watchdog(monkeypatch):
    monkeypatch.setattr(innertube, "INNERTUBE_IDLE_SECONDS", 0.05)
    first = FakeProc([b'{"url":"https://one.example"}\n'])
    second = FakeProc([b'{"url":"https://two.example"}\n'])
    launch = AsyncMock(side_effect=[first, second])
    monkeypatch.setattr(innertube, "_launch", launch)
    monkeypatch.setattr(innertube, "_send", AsyncMock())
    original_shutdown = innertube._shutdown_process
    entered = asyncio.Event()
    release = asyncio.Event()

    async def slow_shutdown(proc):
        if proc is first:
            entered.set()
            await release.wait()
        await original_shutdown(proc)

    monkeypatch.setattr(innertube, "_shutdown_process", slow_shutdown)
    await innertube.start()
    try:
        assert await innertube.resolve("a") == {"url": "https://one.example"}
        await asyncio.wait_for(entered.wait(), 1)
        assert innertube._process is None
        assert await innertube.resolve("b") == {"url": "https://two.example"}
        assert innertube._process is second
        release.set()
        await asyncio.sleep(0.3)
        assert second.returncode is not None
        assert innertube._process is None
    finally:
        release.set()
        await innertube.stop()


@pytest.mark.asyncio
async def test_stop_during_idle_shutdown_terminates_detached_process(monkeypatch):
    monkeypatch.setattr(innertube, "INNERTUBE_IDLE_SECONDS", 0.05)
    proc = FakeProc([b'{"url":"https://one.example"}\n'])
    monkeypatch.setattr(innertube, "_launch", AsyncMock(return_value=proc))
    monkeypatch.setattr(innertube, "_send", AsyncMock())
    entered = asyncio.Event()
    release = asyncio.Event()

    async def stuck_shutdown(_proc):
        entered.set()
        await release.wait()
        raise AssertionError("shutdown should have been cancelled")

    monkeypatch.setattr(innertube, "_shutdown_process", stuck_shutdown)
    await innertube.start()
    assert await innertube.resolve("a") == {"url": "https://one.example"}
    await asyncio.wait_for(entered.wait(), 1)
    assert innertube._process is None
    await asyncio.wait_for(innertube.stop(), 1)
    assert proc.returncode is not None
    release.set()
