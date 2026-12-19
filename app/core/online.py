"""Metadata search and on-demand playback for the desktop player."""
from __future__ import annotations

import asyncio
import os
import re
import subprocess
import time
from collections import OrderedDict
from functools import lru_cache
from pathlib import Path
from typing import Literal
from urllib.parse import parse_qs, urlsplit

import anyio
import httpx
from fastapi import HTTPException
from starlette.responses import StreamingResponse

from app.config import settings
from app.core import text_match, innertube
from app.core.lazy import LazyModule
from app.core.thumbnails import thumbnail_fields
from app.core.ytdlp import RECOMMENDATION_NETWORK_OPTIONS, base_options

yt_dlp = LazyModule("yt_dlp")

Source = Literal["youtube", "soundcloud"]
STREAM_CACHE_TTL = 120
STREAM_CACHE_SIZE = 24
_streams: OrderedDict[tuple[Source, str], tuple[float, dict]] = OrderedDict()
_resolving: dict[tuple[Source, str], asyncio.Task] = {}
_preparing: asyncio.Task | None = None
_generation = 0


class StreamLoginRequired(Exception):
    """YouTube answered LOGIN_REQUIRED for the stored session."""


class StreamSabrOnly(Exception):
    """The helper can only stream this video through its SABR process."""


def track_url(source: Source, identifier: str) -> str:
    if source == "youtube" and re.fullmatch(r"[a-zA-Z0-9_-]{11}", identifier):
        return f"https://www.youtube.com/watch?v={identifier}"
    if source == "soundcloud" and re.fullmatch(r"[0-9]{1,20}", identifier):
        return f"https://api.soundcloud.com/tracks/{identifier}"
    raise ValueError("Invalid track ID")


@lru_cache(maxsize=64)
def _search(source: Source, query: str, interval: int, quick: bool = False) -> list[dict]:
    prefix = "ytsearch" if source == "youtube" else "scsearch"
    options = base_options(source, flat=True, limit=10)
    options["ignoreerrors"] = False
    if quick:
        options.update(RECOMMENDATION_NETWORK_OPTIONS)
    with yt_dlp.YoutubeDL(options) as ydl:
        info = ydl.extract_info(f"{prefix}10:{query}", download=False)
    results = []
    for entry in info.get("entries") or []:
        if not entry or not entry.get("title") or entry.get("is_live"):
            continue
        identifier = str(entry.get("id", ""))
        try:
            url = track_url(source, identifier)
        except ValueError:
            continue
        page = entry.get("webpage_url") or ""
        if source == "soundcloud" and urlsplit(page).hostname == "soundcloud.com":
            url = page
        picture, pictures = thumbnail_fields(entry)
        result = {
            "id": f"{source}:{identifier}",
            "source": source,
            "source_id": identifier,
            "source_url": url,
            "title": entry["title"],
            "duration": entry.get("duration"),
            "artist": entry.get("artist") or entry.get("uploader") or entry.get("channel") or "",
            "thumbnail": picture,
        }
        if len(pictures) > 1:
            result["thumbnails"] = pictures
        results.append(result)
    return results


def search(source: Source, query: str, *, quick: bool = False) -> list[dict]:
    return _search(source, query, int(time.monotonic() // 120), quick)


def best_match(results: list[dict], artist: str, title: str, threshold: float = 0.55) -> dict | None:
    """Выбирает из выдачи поиска наиболее похожий на искомый трек."""
    best: dict | None = None
    best_score = 0.0
    for row in results:
        if not row.get("source_id") or not row.get("title"):
            continue
        title_score = text_match.similarity(title, row["title"])
        row_artist = row.get("artist") or ""
        artist_score = text_match.similarity(artist, row_artist) if row_artist else 0.0
        score = title_score * 0.7 + artist_score * 0.3
        if score > best_score:
            best, best_score = row, score
    return best if best is not None and best_score >= threshold else None


def resolve_audio(source: Source, url: str) -> dict:
    options = base_options(source)
    options.update(ignoreerrors=False, noplaylist=True,
                   format=("bestaudio[protocol^=http][ext=m4a]/bestaudio[protocol^=http]/"
                           "bestaudio[protocol^=m3u8]/best[protocol^=m3u8]"))
    with yt_dlp.YoutubeDL(options) as ydl:
        return ydl.extract_info(url, download=False)


def playback_url(source: Source, identifier: str) -> str:
    try:
        return track_url(source, identifier)
    except ValueError as exc:
        raise HTTPException(422, "Некорректный идентификатор трека") from exc


def trim_caches() -> None:
    """Drop expired stream metadata and temporary seek blocks.

    Called when the desktop window is hidden and playback is paused. Active
    playback is unaffected because expired entries are simply dropped and the
    seek-block LRU refills on the next range request.
    """
    now = time.monotonic()
    for key, (expires, _stream) in list(_streams.items()):
        if expires <= now:
            _streams.pop(key, None)
    for key, (expires, _problem) in list(_failures.items()):
        if expires <= now:
            _failures.pop(key, None)
    _blocks.clear()


def clear_streams() -> None:
    """Drop every cached URL after a session change."""
    global _preparing, _generation
    _generation += 1
    _streams.clear()
    _blocks.clear()
    _failures.clear()
    for task in list(_resolving.values()):
        if not task.done():
            task.cancel()
    _resolving.clear()
    if _preparing and not _preparing.done():
        _preparing.cancel()
    _preparing = None


def _consume_task_result(task: asyncio.Task) -> None:
    """Mark a background task's exception as observed without hiding it."""
    if not task.cancelled():
        task.exception()


async def _tail_valid(info: dict) -> bool:
    """Check that googlevideo serves the tail of the file, not just the first MiB."""
    if info.get("_validated"):
        return True
    if info.get("protocol", "https").startswith("m3u8"):
        return True
    url = info.get("url") or ""
    if not url.startswith("https://") or not isinstance(info.get("content_length"), int):
        return True
    length = info["content_length"]
    if length <= 0:
        return True
    start = max(0, length - 256)
    headers = {
        **(info.get("http_headers") or {}),
        "Accept-Encoding": "identity",
        "Range": f"bytes={start}-{length - 1}",
    }
    try:
        async with httpx.AsyncClient(proxy=settings.proxy or None, follow_redirects=True, timeout=10) as client:
            response = await client.get(url, headers=headers)
            ok = response.status_code in (200, 206) and bool(response.content)
            if ok:
                info["_validated"] = True
                return True
            # Rate limiting/server errors are transient: don't reject a URL (and
            # trigger yt-dlp fallback) just because the probe was throttled.
            return response.status_code in (429, 500, 502, 503, 504)
    except httpx.TransportError:
        # Timeouts/connection errors don't prove the URL is permanently bad.
        # Keep it unvalidated and let _open_audio report real failures.
        return True
    except httpx.HTTPError:
        return False


async def _innertube_candidate(video: str) -> dict | None:
    result = await innertube.resolve(video)
    if not result:
        return None
    error = result.get("error")
    if error:
        if error in ("login_required", "age_restricted"):
            raise StreamLoginRequired(error)
        if error == "sabr_only":
            raise StreamSabrOnly(error)
        return None
    if not result.get("url"):
        return None
    result.setdefault("protocol", "https")
    if not await _tail_valid(result):
        return None
    return dict(result, innertube=True)


async def _race(key):
    # Primary path: authenticated InnerTubeX helper. Start yt-dlp only if the
    # helper is slow (>2.5s) or failed, so a healthy track makes one upstream call.
    video = key[1].split("=")[-1]
    primary = asyncio.create_task(_innertube_candidate(video))
    primary.add_done_callback(_consume_task_result)
    secondary: asyncio.Task | None = None
    try:
        done, _ = await asyncio.wait((primary,), timeout=2.5)
        if primary in done:
            try:
                result = primary.result()
            except (StreamLoginRequired, StreamSabrOnly):
                raise
            except Exception:
                result = None
            if result:
                return result
            return await asyncio.to_thread(resolve_audio, *key)
        secondary = asyncio.create_task(asyncio.to_thread(resolve_audio, *key))
        secondary.add_done_callback(_consume_task_result)
        done, _ = await asyncio.wait((primary, secondary), return_when=asyncio.FIRST_COMPLETED)
        if secondary in done and primary not in done:
            try:
                return secondary.result()
            except Exception as backup_error:
                # The backup failed while the helper is still answering. Give
                # the primary a short grace window instead of abandoning a
                # possibly good result.
                done, _ = await asyncio.wait((primary,), timeout=5.0)
                if primary not in done:
                    raise backup_error
        try:
            result = primary.result()
        except (StreamLoginRequired, StreamSabrOnly) as exc:
            if isinstance(exc, StreamSabrOnly) and secondary in done and not secondary.cancelled():
                # A completed yt-dlp result is still usable; otherwise let _play
                # take the SABR path instead of waiting for a doomed backup.
                try:
                    return secondary.result()
                except Exception:
                    pass
            raise
        except Exception:
            result = None
        if result:
            return result
        return await secondary
    finally:
        if secondary is not None and not secondary.done():
            secondary.cancel()
        # Keep reading the JVM reply so the next request starts on a clean line;
        # the done callback above observes any late exception from it.


async def _resolve_stream(key: tuple[Source, str], fallback=False, generation: int | None = None) -> dict:
    current = asyncio.current_task()
    try:
        if not fallback and key[0] == "youtube" and innertube.available():
            info = await _race(key)
        else:
            info = await asyncio.to_thread(resolve_audio, *key)
        stream = {
            field: info.get(field)
            for field in ("url", "protocol", "http_headers", "innertube", "client", "content_length", "_validated")
        }
        stream["protocol"] = stream.get("protocol") or "https"
        if key[0] == "youtube" and stream["url"] and not await _tail_valid(stream):
            raise yt_dlp.utils.DownloadError("Source did not provide playable audio")
        if generation is not None and generation != _generation:
            raise asyncio.CancelledError
        ttl = STREAM_CACHE_TTL
        if key[0] == "youtube" and stream["url"]:
            expiry = parse_qs(urlsplit(stream["url"]).query).get("expire", [""])[0]
            if expiry.isdecimal():
                ttl = max(0, min(3600, int(expiry) - time.time() - 30))
        _streams[key] = (time.monotonic() + ttl, stream)
        _streams.move_to_end(key)
        while len(_streams) > STREAM_CACHE_SIZE:
            _streams.popitem(last=False)
        return stream
    finally:
        if current is not None and _resolving.get(key) is current:
            _resolving.pop(key, None)


def _start_resolving(key: tuple[Source, str], fallback=False) -> asyncio.Task:
    task = asyncio.create_task(_resolve_stream(key, fallback, _generation))

    def finished(done: asyncio.Task) -> None:
        if _resolving.get(key) is done:
            _resolving.pop(key, None)
        _consume_task_result(done)

    # A browser can leave before yt-dlp returns. Consume any unobserved exception.
    task.add_done_callback(finished)
    _resolving[key] = task
    return task


async def _get_stream(key: tuple[Source, str]) -> dict:
    cached = _streams.get(key)
    if cached and cached[0] > time.monotonic():
        _streams.move_to_end(key)
        return cached[1]
    _streams.pop(key, None)
    task = _resolving.get(key) or _start_resolving(key)
    return await asyncio.shield(task)


HEAD_SIZE = 256 * 1024
BLOCK_SIZE = 4 * 1024 * 1024
BLOCK_CACHE_ENTRIES = 14
BLOCK_CACHE_BYTES = 32 * 1024 * 1024
# Bounded LRU of seek blocks (bytes and entry count), shared by cached streams.
_blocks = OrderedDict()


def _store_block(cache_key, value) -> None:
    _blocks[cache_key] = value
    _blocks.move_to_end(cache_key)
    while _blocks and (
        len(_blocks) > BLOCK_CACHE_ENTRIES
        or sum(len(item[1]) for item in _blocks.values()) > BLOCK_CACHE_BYTES
    ):
        _blocks.popitem(last=False)


async def _warm(key):
    info = await _get_stream(key)
    if key[0] != "youtube" or info.get("head") or info["protocol"].startswith("m3u8"):
        return
    async with httpx.AsyncClient(proxy=settings.proxy or None, follow_redirects=True) as client:
        headers = {**(info.get("http_headers") or {}), "Accept-Encoding": "identity", "Range": f"bytes=0-{HEAD_SIZE-1}"}
        async with client.stream("GET", info["url"], headers=headers) as result:
            if result.status_code == 206 and result.headers.get("content-range", "").startswith(f"bytes 0-{HEAD_SIZE-1}/"):
                data = await result.aread()
                if len(data) == HEAD_SIZE:
                    info["head"] = (dict(result.headers), data)


async def _bounded(info, headers, first, last, partial):
    client = httpx.AsyncClient(proxy=settings.proxy or None, follow_redirects=True)
    headers["Accept-Encoding"] = "identity"
    generation = _generation

    async def fetch(offset, end):
        block = _blocks.get((info["url"], offset, end))
        if block:
            _blocks.move_to_end((info["url"], offset, end))
            meta, data = block
            return httpx.Response(206, headers=meta, content=data)
        headers["Range"] = f"bytes={offset}-{end}"
        return await client.send(client.build_request("GET", info["url"], headers=headers), stream=True)

    end = first + HEAD_SIZE - 1
    response = None

    async def close():
        with anyio.CancelScope(shield=True):
            try:
                if response is not None:
                    await response.aclose()
            finally:
                await client.aclose()

    try:
        if first == 0 and info.get("head"):
            meta, data = info["head"]
            response = httpx.Response(206, headers=meta, content=data)
        else:
            response = await fetch(first, end)
        if response.status_code in (401, 403, 404, 410):
            await close()
            return None
        match = re.fullmatch(r"bytes (\d+)-(\d+)/(\d+)", response.headers.get("content-range", ""))
        if response.status_code != 206 or not match or int(match[1]) != first:
            await close()
            return False
        total = int(match[3])
        stop = min(total - 1, last) if last is not None else total - 1
        if int(match[2]) != min(end, total-1):
            await close()
            return False
    except BaseException:
        await close()
        raise

    async def chunks():
        nonlocal response
        pos = first
        while pos <= stop:
            limit = min(stop, pos + (HEAD_SIZE if pos == first else BLOCK_SIZE) - 1)
            if pos != first:
                response = await fetch(pos, limit)
            if response.status_code != 206 or response.headers.get("content-range") != f"bytes {pos}-{limit}/{total}":
                raise IOError("Audio range changed")
            block = bytearray()
            cache_key = (info["url"], pos, limit)
            retain = cache_key not in _blocks and not (pos == 0 and info.get("head"))
            async for data in response.aiter_bytes():
                pos += len(data)
                if pos > limit + 1:
                    raise IOError("Invalid audio length")
                if retain:
                    block.extend(data)
                yield data
            await response.aclose()
            if pos != limit + 1:
                raise IOError("Incomplete audio range")
            if retain and generation == _generation:
                _store_block(cache_key, (dict(response.headers), bytes(block)))

    result = {"Accept-Ranges": "bytes", "Content-Length": str(stop-first+1),
              "Content-Type": response.headers.get("content-type", "audio/mp4")}
    if partial:
        result["Content-Range"] = f"bytes {first}-{stop}/{total}"
    return AudioResponse(chunks(), close, status_code=206 if partial else 200, headers=result)


def prepare_audio(source: Source, identifier: str) -> None:
    global _preparing
    key = (source, playback_url(source, identifier))
    cached = _streams.get(key)
    if (_preparing and not _preparing.done()) or key in _resolving or (
        cached and cached[0] > time.monotonic() and cached[1].get("head")
    ):
        return
    if not cached:
        _start_resolving(key)
    _preparing = asyncio.create_task(_warm(key))
    _preparing.add_done_callback(lambda task: None if task.cancelled() else task.exception())


class AudioResponse(StreamingResponse):
    """Release the upstream even when the browser disconnects before the first byte."""

    def __init__(self, chunks, cleanup, **kwargs):
        super().__init__(chunks, **kwargs)
        self.cleanup = cleanup

    async def __call__(self, scope, receive, send):
        try:
            await super().__call__(scope, receive, send)
        finally:
            with anyio.CancelScope(shield=True):
                await self.cleanup()


_failures = OrderedDict()


def playback_problem(identifier):
    issue = _failures.get(identifier)
    return issue[1] if issue and issue[0] > time.monotonic() else None


def _requires_login(exc):
    text = str(exc).lower()
    return any(marker in text for marker in (
        "sign in", "login_required", "login required", "age_restricted", "age-restricted"))


def _is_network_error(exc):
    if isinstance(exc, (httpx.TransportError, OSError, TimeoutError, asyncio.TimeoutError)):
        return True
    if isinstance(exc, yt_dlp.utils.DownloadError):
        text = str(exc).lower()
        return any(marker in text for marker in (
            "timed out", "timeout", "temporary failure in name resolution",
            "connection reset", "connection refused", "connection aborted",
            "network is unreachable", "name or service not known", "getaddrinfo",
            "unable to connect", "remote end closed connection"))
    return False


def _remember_problem(identifier: str, problem: str) -> None:
    _failures[identifier] = (time.monotonic() + 30, problem)
    _failures.move_to_end(identifier)
    while len(_failures) > 64:
        _failures.popitem(last=False)


async def stream_audio(source: Source, identifier: str, byte_range: str | None, *, start: float = 0):
    if source != "youtube":
        return await _play(source, identifier, byte_range, start=start)
    try:
        result = await _play(source, identifier, byte_range, start=start)
    except StreamLoginRequired:
        _remember_problem(identifier, "login")
        raise HTTPException(403, "YouTube login required") from None
    except StreamSabrOnly:
        _remember_problem(identifier, "unavailable")
        raise HTTPException(502, "Источник не предоставил аудио") from None
    except (yt_dlp.utils.YoutubeDLError, httpx.HTTPError, OSError, HTTPException) as exc:
        if isinstance(exc, HTTPException) and exc.status_code == 403 and exc.detail == "YouTube login required":
            _remember_problem(identifier, "login")
            raise
        if isinstance(exc, HTTPException) and exc.status_code == 422:
            raise
        problem = "login" if _requires_login(exc) else (
            "network" if _is_network_error(exc) else "unavailable")
        _remember_problem(identifier, problem)
        if problem == "login":
            raise HTTPException(403, "YouTube login required") from None
        raise
    _failures.pop(identifier, None)
    return result


def _sabr_eligible(source: Source, byte_range: str | None) -> bool:
    return source == "youtube" and byte_range in (None, "bytes=0-")


async def _sabr_response(identifier: str, start: float):
    audio = await innertube.sabr(identifier, start=start)
    if not audio:
        return None
    chunks, close, mime = audio
    return AudioResponse(chunks, close, media_type=mime, headers={"Accept-Ranges": "none"})


async def _get_fallback_stream(key: tuple[Source, str]) -> dict:
    cached = _streams.get(key)
    if cached and cached[0] > time.monotonic():
        _streams.move_to_end(key)
        return cached[1]
    _streams.pop(key, None)
    task = _resolving.get(key)
    if task is None or task.done():
        task = _start_resolving(key, fallback=True)
    return await asyncio.shield(task)


async def _play(source: Source, identifier: str, byte_range: str | None, *, start: float = 0):
    key = (source, playback_url(source, identifier))
    try:
        info = await _get_stream(key)
    except StreamLoginRequired:
        raise
    except StreamSabrOnly:
        if _sabr_eligible(source, byte_range):
            try:
                response = await _sabr_response(identifier, start)
            except Exception:
                response = None
            if response is not None:
                return response
        info = await _get_fallback_stream(key)
    except yt_dlp.utils.DownloadError:
        if _sabr_eligible(source, byte_range):
            response = await _sabr_response(identifier, start)
            if response is not None:
                return response
        raise
    response = await _open_audio(source, info, byte_range, start)
    if response is not None:
        return response
    cached = _streams.get(key)
    if cached and cached[1] is info:
        _streams.pop(key)
        if info.get("innertube"):
            _start_resolving(key, fallback=True)
    try:
        info = await _get_stream(key)
    except StreamLoginRequired:
        raise
    except StreamSabrOnly:
        if _sabr_eligible(source, byte_range):
            response = await _sabr_response(identifier, start)
            if response is not None:
                return response
        info = await _get_fallback_stream(key)
    except yt_dlp.utils.DownloadError:
        if _sabr_eligible(source, byte_range):
            response = await _sabr_response(identifier, start)
            if response is not None:
                return response
        raise
    response = await _open_audio(source, info, byte_range, start)
    if response is not None:
        return response
    if _sabr_eligible(source, byte_range):
        response = await _sabr_response(identifier, start)
        if response is not None:
            return response
    raise HTTPException(502, "Источник не предоставил аудио")


async def _open_audio(source: Source, info: dict, byte_range: str | None, start: float):
    headers = dict(info.get("http_headers") or {})
    media_url = info["url"]
    if start or info["protocol"].startswith("m3u8"):
        folder = base_options(source).get("ffmpeg_location")
        name = "ffmpeg.exe" if os.name == "nt" else "ffmpeg"
        ffmpeg = str(Path(folder) / name) if folder else "ffmpeg"
        args = [ffmpeg, "-nostdin", "-loglevel", "error", "-protocol_whitelist",
                "https,http,tls,tcp,crypto", "-rw_timeout", "15000000"]
        if settings.proxy:
            args.extend(["-http_proxy", settings.proxy])
        if headers:
            args.extend(["-headers", "".join(f"{k}: {v}\r\n" for k, v in headers.items())])
        if start:
            args.extend(["-ss", f"{start:.3f}"])
        args.extend(["-i", media_url, "-vn", "-f", "mp3", "pipe:1"])
        process = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                   creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))

        async def chunks():
            while chunk := await asyncio.to_thread(process.stdout.read1, 65536):
                yield chunk

        async def stop():
            if process.poll() is None:
                process.kill()
            await asyncio.to_thread(process.wait)
            process.stdout.close()

        return AudioResponse(chunks(), stop, media_type="audio/mpeg",
                             headers={"Accept-Ranges": "none"})

    match = re.fullmatch(r"bytes=(\d+)-(\d*)", byte_range or "bytes=0-")
    if source == "youtube" and match:
        first = int(match[1])
        last = int(match[2]) if match[2] else None
        if last is None or last - first >= HEAD_SIZE:
            response = await _bounded(info, headers, first, last, bool(byte_range))
            if response is not False:
                return response
    if byte_range:
        headers["Range"] = byte_range
    client = httpx.AsyncClient(proxy=settings.proxy or None, follow_redirects=True)
    upstream = None

    async def release():
        with anyio.CancelScope(shield=True):
            try:
                if upstream is not None:
                    await upstream.aclose()
            finally:
                await client.aclose()

    try:
        upstream = await client.send(client.build_request("GET", media_url, headers=headers), stream=True)
        if upstream.status_code in (401, 403, 404, 410):
            await release()
            return None
        if upstream.status_code not in (200, 206, 416):
            raise HTTPException(502, "Источник не предоставил аудио")
    except BaseException:
        await release()
        raise

    async def close():
        try:
            await upstream.aclose()
        finally:
            await client.aclose()

    forwarded = {key: upstream.headers[key] for key in
                 ("content-length", "content-type", "content-range", "accept-ranges", "content-encoding")
                 if key in upstream.headers}
    return AudioResponse(upstream.aiter_raw(), close, status_code=upstream.status_code, headers=forwarded)
