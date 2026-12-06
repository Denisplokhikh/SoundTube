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
from urllib.parse import urlsplit

import anyio
import httpx
import yt_dlp
from fastapi import HTTPException
from starlette.responses import StreamingResponse

from app.config import settings
from app.core import text_match
from app.core.ytdlp import RECOMMENDATION_NETWORK_OPTIONS, base_options

Source = Literal["youtube", "soundcloud"]
STREAM_CACHE_TTL = 120
STREAM_CACHE_SIZE = 24
_streams: OrderedDict[tuple[Source, str], tuple[float, dict]] = OrderedDict()
_resolving: dict[tuple[Source, str], asyncio.Task] = {}
_preparing: asyncio.Task | None = None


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
        pictures = entry.get("thumbnails") or []
        picture = entry.get("thumbnail") or next(
            (p["url"] for p in reversed(pictures) if p.get("url")), "")
        results.append({
            "id": f"{source}:{identifier}",
            "source": source,
            "source_id": identifier,
            "source_url": url,
            "title": entry["title"],
            "duration": entry.get("duration"),
            "artist": entry.get("artist") or entry.get("uploader") or entry.get("channel") or "",
            "thumbnail": picture if picture.startswith("https://") else "",
        })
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


async def _resolve_stream(key: tuple[Source, str]) -> dict:
    try:
        info = await asyncio.to_thread(resolve_audio, *key)
        stream = {field: info.get(field) for field in ("url", "protocol", "http_headers")}
        _streams[key] = (time.monotonic() + STREAM_CACHE_TTL, stream)
        if len(_streams) > STREAM_CACHE_SIZE:
            _streams.popitem(last=False)
        return stream
    finally:
        _resolving.pop(key, None)


def _start_resolving(key: tuple[Source, str]) -> asyncio.Task:
    task = asyncio.create_task(_resolve_stream(key))
    # A browser can leave before yt-dlp returns. Consume any unobserved exception.
    task.add_done_callback(lambda done: None if done.cancelled() else done.exception())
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


def prepare_audio(source: Source, identifier: str) -> None:
    global _preparing
    key = (source, playback_url(source, identifier))
    cached = _streams.get(key)
    if (_preparing and not _preparing.done()) or key in _resolving or (
        cached and cached[0] > time.monotonic()
    ):
        return
    _preparing = _start_resolving(key)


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


async def stream_audio(source: Source, identifier: str, byte_range: str | None, *, start: float = 0):
    key = (source, playback_url(source, identifier))
    info = await _get_stream(key)
    response = await _open_audio(source, info, byte_range, start)
    if response is not None:
        return response
    cached = _streams.get(key)
    if cached and cached[1] is info:
        _streams.pop(key)
    response = await _open_audio(source, await _get_stream(key), byte_range, start)
    if response is None:
        raise HTTPException(502, "Источник не предоставил аудио")
    return response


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

    if byte_range:
        headers["Range"] = byte_range
    client = httpx.AsyncClient(proxy=settings.proxy or None, follow_redirects=True)
    try:
        upstream = await client.send(client.build_request("GET", media_url, headers=headers), stream=True)
        if upstream.status_code in (401, 403, 404, 410):
            await upstream.aclose()
            await client.aclose()
            return None
        if upstream.status_code not in (200, 206, 416):
            raise HTTPException(502, "Источник не предоставил аудио")
    except BaseException:
        with anyio.CancelScope(shield=True):
            await client.aclose()
        raise

    async def close():
        await upstream.aclose()
        await client.aclose()

    forwarded = {key: upstream.headers[key] for key in
                 ("content-length", "content-type", "content-range", "accept-ranges", "content-encoding")
                 if key in upstream.headers}
    return AudioResponse(upstream.aiter_raw(), close, status_code=upstream.status_code, headers=forwarded)
