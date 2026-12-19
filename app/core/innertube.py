"""Private stdin protocol for the desktop extractor. OAuth stays in the library client."""
import asyncio
import http.cookiejar
import json
import os
import signal
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

from app.config import settings
from app.core import youtube_session

_root = Path(getattr(sys, "_MEIPASS", ".")) / "desktop-music"
_lib = _root / "build/install/music/lib"
_enabled = False
_process = None
_lock = asyncio.Lock()
# The helper is only needed to resolve a track (or stream SABR). Keep it for a
# few skipped tracks, then stop the JVM so it does not hold ~160-190 MB idle.
INNERTUBE_IDLE_SECONDS = 45
_active_streams = 0
_last_used = 0.0
_idle_task = None


def _session():
    # Legacy Netscape jar fallback (MELODOWN_YOUTUBE_COOKIES), also used by yt-dlp.
    path = settings.cookies_for("youtube")
    if not path:
        return ""
    jar = http.cookiejar.MozillaCookieJar(str(path))
    try:
        jar.load(ignore_discard=True)
        request = urllib.request.Request("https://music.youtube.com/")
        jar.add_cookie_header(request)
        header = request.get_header("Cookie", "")
        return header if not any(c in header for c in "\r\n") else ""
    except (OSError, ValueError):
        return ""


def _session_payload():
    stored = youtube_session.helper_session()
    if stored:
        return stored
    cookie = _session()
    return {
        "cookie": cookie,
        "visitorData": "",
        "dataSyncId": "",
        "authUser": "0",
        "generation": 0,
    }


async def _send(proc, video, start=None):
    session = await asyncio.to_thread(_session_payload)
    request = {"id": video, "session": session}
    if start is not None:
        request["startMs"] = int(round(start * 1000))
    proc.stdin.write((json.dumps(request) + "\n").encode())
    await proc.stdin.drain()


def _jvm_command(java: str, *args: str) -> list[str]:
    return [
        java,
        "-Xmx128m",
        "-XX:+UseSerialGC",
        "-XX:ActiveProcessorCount=2",
        "-XX:MaxMetaspaceSize=96m",
        "-XX:ReservedCodeCacheSize=48m",
        "-XX:TieredStopAtLevel=1",
        "-Xss512k",
        f"-Dmusic.data.dir={settings.data_dir}",
        f"-Dmusic.sidecar.port={settings.port}",
        "-cp",
        str(_lib / "*"),
        "MainKt",
        *args,
    ]


async def _launch(*args):
    if not _lib.is_dir():
        return
    runtime = _root / "runtime"
    java = runtime / "bin" / ("java.exe" if os.name == "nt" else "java")
    if os.name != "nt":
        # PyInstaller restores x bits for executables, but keep this defensive for
        # unpacked/read-only layouts; lib/jspawnhelper is needed by ProcessBuilder.
        for tool in (java, runtime / "lib" / "jspawnhelper"):
            if tool.exists() and not os.access(tool, os.X_OK):
                try:
                    tool.chmod(0o700)
                except OSError:
                    pass
    options = {}
    if os.name != "nt":
        # Own session/process group so stop()/SABR close can reap the JVM and the
        # bgutil PO-token sidecar it spawns even if the helper has to be SIGKILLed.
        options["start_new_session"] = True
    command = _jvm_command(str(java) if java.exists() else "java", *args)
    return await asyncio.create_subprocess_exec(
        *command,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        **options,
    )


async def _terminate(proc):
    if proc.returncode is None:
        if os.name != "nt" and getattr(proc, "pid", None):
            try:
                os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
            except OSError:
                try:
                    proc.kill()
                except ProcessLookupError:
                    pass
        else:
            try:
                proc.kill()
            except ProcessLookupError:
                pass
    await proc.wait()


def _touch():
    global _last_used
    _last_used = time.monotonic()


def _start_idle_watchdog():
    global _idle_task
    if INNERTUBE_IDLE_SECONDS <= 0:
        return
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return
    if _idle_task is None or _idle_task.done() or _idle_task.get_loop() is not loop:
        _idle_task = loop.create_task(_idle_watchdog())


async def _shutdown_process(proc):
    if not proc or proc.returncode is not None:
        return
    # Closing stdin asks the helper to finish its loop and stop its children
    # (the PO token sidecar); fall back to a hard kill if it is busy.
    try:
        if proc.stdin:
            proc.stdin.close()
    except (OSError, ValueError):
        pass
    try:
        await asyncio.wait_for(proc.wait(), timeout=2.5)
    except (asyncio.TimeoutError, TimeoutError):
        await _terminate(proc)


async def _idle_watchdog():
    global _idle_task, _process
    proc = None
    try:
        while _process is not None:
            if _active_streams > 0:
                await asyncio.sleep(min(0.5, max(0.01, INNERTUBE_IDLE_SECONDS)))
                continue
            remaining = INNERTUBE_IDLE_SECONDS - (time.monotonic() - _last_used)
            if remaining <= 0:
                proc, _process = _process, None
                await _shutdown_process(proc)
                proc = None
                return
            await asyncio.sleep(min(remaining, 5.0))
    finally:
        # Cancellation in the middle of a detached shutdown must still kill the
        # process; otherwise stop() can leave an orphaned helper behind.
        if proc is not None and proc.returncode is None:
            await _terminate(proc)
        if _idle_task is asyncio.current_task():
            _idle_task = None
            # A new helper may have been launched while the old one was closing.
            if _process is not None and INNERTUBE_IDLE_SECONDS > 0:
                _start_idle_watchdog()


async def start():
    global _enabled
    # Keep the JVM off the local playback path until the first YouTube request.
    _enabled = not settings.proxy and _lib.is_dir()


async def restart():
    await stop()
    await start()


async def sabr(video, start: float = 0.0):
    global _active_streams
    if not available():
        return None
    try:
        proc = await _launch("sabr")
    except (OSError, NotImplementedError):
        return None
    if not proc:
        return None
    _active_streams += 1
    _touch()

    async def close():
        global _active_streams
        try:
            await _terminate(proc)
        finally:
            _active_streams = max(0, _active_streams - 1)
            _touch()

    try:
        async with asyncio.timeout(25):
            await _send(proc, video, start=start)
            mime = (await proc.stdout.readline()).strip()
            data = await proc.stdout.read(16384)
            if not mime.startswith(b"audio/") or not data:
                await close()
                return None
    except BaseException:
        await close()
        raise

    async def chunks():
        yield data
        while chunk := await asyncio.wait_for(proc.stdout.read(65536), timeout=20):
            yield chunk

    return chunks(), close, mime.decode()


async def stop():
    global _process, _enabled, _idle_task
    _enabled = False
    proc, _process = _process, None
    task, _idle_task = _idle_task, None
    if task is not None and not task.done():
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    if proc is not None:
        await _shutdown_process(proc)


def available():
    return bool((_enabled or _process) and not settings.proxy)


async def resolve(video):
    global _process
    if not available():
        return None
    async with _lock:
        if not available():
            return None
        if not _process:
            try:
                proc = await _launch()
            except (OSError, NotImplementedError):
                return None
            if not proc:
                return None
            if not available():
                await _terminate(proc)
                return None
            _process = proc
        _touch()
        _start_idle_watchdog()
        try:
            async with asyncio.timeout(25):
                await _send(_process, video)
                line = await _process.stdout.readline()
                if line.strip() == b"READY":
                    line = await _process.stdout.readline()
                result = json.loads(line)
                _touch()
                if isinstance(result, dict):
                    if isinstance(result.get("url"), str) and result["url"].startswith("https://"):
                        return result
                    if result.get("error"):
                        return result
        except (OSError, ValueError, KeyError, TypeError, asyncio.CancelledError) as exc:
            await stop()
            if not isinstance(exc, asyncio.CancelledError):
                await start()
            if isinstance(exc, asyncio.CancelledError):
                raise
    return None
