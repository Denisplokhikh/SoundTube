"""Похожие треки без внешних API.

Для треков, скачанных с YouTube, берём YouTube Mix (`list=RD<video>`), для
SoundCloud — страницу `/recommended`. Оба варианта отдают готовые треки с ID,
поэтому их не нужно искать по названию. Если источник неизвестен, пробуем найти
видео через поиск YouTube, а в крайнем случае остаются локальные совпадения по
артисту, альбому и плейлистам.
"""
from __future__ import annotations

import asyncio
import hashlib
import logging
import re
from collections.abc import Callable
from dataclasses import dataclass
from urllib.parse import parse_qs, urlsplit, urlunsplit

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core import external_cache, online, text_match, ytdlp
from app.core.lazy import LazyModule
from app.core.library import LibraryTrack
from app.core.thumbnails import (
    soundcloud_artwork_urls,
    thumbnail_fields,
    thumbnail_urls,
)
from app.core.ytdlp import RECOMMENDATION_NETWORK_OPTIONS, base_options

yt_dlp = LazyModule("yt_dlp")
from app.models import LibrarySource, PlaylistTrack
from app.schemas import SimilarOnlineStatus

CACHE_TTL = 12 * 60 * 60
SEED_CACHE_TTL = 30 * 24 * 60 * 60
ONLINE_RESPONSE_WAIT = 2.0
ONLINE_SEARCH_BUDGET = 45.0
FINISHED_LOOKUP_TTL = 60.0

OnlineResult = tuple[list[dict], SimilarOnlineStatus]


@dataclass(frozen=True)
class PlatformLookup:
    task: asyncio.Task[OnlineResult]
    deadline: float


_lookups: dict[tuple, PlatformLookup] = {}

logger = logging.getLogger(__name__)

_YOUTUBE_ID = re.compile(r"[A-Za-z0-9_-]{11}")
_SOUNDCLOUD_ID = re.compile(r"(\d+)$")


def youtube_video_id(url: str) -> str | None:
    parts = urlsplit(url)
    host = (parts.hostname or "").lower()
    candidate = ""
    if host.endswith("youtu.be"):
        candidate = parts.path.strip("/").split("/")[0]
    elif "youtube.com" in host:
        if parts.path == "/watch":
            candidate = parse_qs(parts.query).get("v", [""])[0]
        else:
            match = re.search(r"/(?:shorts|embed)/([A-Za-z0-9_-]{11})", parts.path)
            candidate = match.group(1) if match else ""
    return candidate if _YOUTUBE_ID.fullmatch(candidate) else None


def provider_for(source_url: str | None, platform: str = "") -> str | None:
    host = (urlsplit(source_url or "").hostname or "").lower()
    if "youtube.com" in host or host.endswith("youtu.be"):
        return "youtube"
    if "soundcloud.com" in host:
        return "soundcloud"
    return platform if platform in {"youtube", "soundcloud"} else None


def _thumbnail(entry: dict) -> str:
    return thumbnail_fields(entry)[0]


def _with_thumbnail(track: dict, entry: dict) -> dict:
    picture, pictures = thumbnail_fields(entry)
    track["thumbnail"] = picture
    if len(pictures) > 1:
        track["thumbnails"] = pictures
    else:
        track.pop("thumbnails", None)
    return track


def _youtube_track(entry: dict) -> dict | None:
    identifier = str(entry.get("id") or "")
    title = entry.get("title")
    if not _YOUTUBE_ID.fullmatch(identifier) or not title or entry.get("is_live"):
        return None
    page = entry.get("webpage_url") or ""
    track = {
        "id": f"youtube:{identifier}",
        "source": "youtube",
        "source_id": identifier,
        "source_url": page if "youtube.com" in page else f"https://www.youtube.com/watch?v={identifier}",
        "title": str(title),
        "duration": entry.get("duration"),
        "artist": entry.get("artist") or entry.get("uploader") or entry.get("channel") or "",
        "thumbnail": "",
    }
    return _with_thumbnail(track, entry)


def _soundcloud_track(entry: dict) -> dict | None:
    match = _SOUNDCLOUD_ID.search(str(entry.get("id") or ""))
    title = entry.get("title")
    if match is None or not title or entry.get("is_live"):
        return None
    identifier = match.group(1)
    page = entry.get("webpage_url") or entry.get("url") or ""
    track = {
        "id": f"soundcloud:{identifier}",
        "source": "soundcloud",
        "source_id": identifier,
        "source_url": page if "soundcloud.com" in page else f"https://api.soundcloud.com/tracks/{identifier}",
        "title": str(title),
        "duration": entry.get("duration"),
        "artist": entry.get("artist") or entry.get("uploader") or entry.get("channel") or "",
        "thumbnail": "",
    }
    return _with_thumbnail(track, entry)


def _extract(url: str, source: str, limit: int) -> list[dict]:
    options = base_options(source, flat=True, limit=max(1, limit + 5))
    options.update(RECOMMENDATION_NETWORK_OPTIONS, ignoreerrors=False)
    with yt_dlp.YoutubeDL(options) as ydl:
        info = ydl.extract_info(url, download=False)
    if not isinstance(info, dict):
        return []
    return list(info.get("entries") or [])


def youtube_mix(video_id: str, limit: int) -> list[dict]:
    url = f"https://www.youtube.com/watch?v={video_id}&list=RD{video_id}"
    tracks: list[dict] = []
    seen = {video_id}
    for entry in _extract(url, "youtube", limit):
        if not isinstance(entry, dict):
            continue
        track = _youtube_track(entry)
        if track is None or track["source_id"] in seen:
            continue
        seen.add(track["source_id"])
        tracks.append(track)
        if len(tracks) >= limit:
            break
    return tracks


def soundcloud_related(source_url: str, limit: int) -> list[dict]:
    parts = urlsplit(source_url)
    if "soundcloud.com" not in (parts.hostname or "") or "api." in (parts.hostname or ""):
        return []
    path = parts.path.rstrip("/")
    if not path.endswith("/recommended"):
        path += "/recommended"
    url = urlunsplit((parts.scheme or "https", parts.netloc, path, "", ""))

    tracks: list[dict] = []
    seen: set[str] = set()
    for entry in _extract(url, "soundcloud", limit):
        if not isinstance(entry, dict):
            continue
        track = _soundcloud_track(entry)
        if track is None or track["source_id"] in seen:
            continue
        seen.add(track["source_id"])
        tracks.append(track)
        if len(tracks) >= limit:
            break

    # yt-dlp's flat SoundCloud related list only contains URLs and titles.
    # Batch-fetch the missing metadata once (up to 50 tracks per API call)
    # instead of resolving every track separately.
    missing = [track for track in tracks if not track.get("thumbnail")]
    if missing:
        try:
            metadata = ytdlp.soundcloud_track_meta(
                list(dict.fromkeys(track["source_id"] for track in missing))
            )
        except Exception as exc:  # recommendations must still work without covers
            logger.debug("similar: soundcloud metadata lookup failed: %s", exc)
            metadata = {}
        for track in missing:
            item = metadata.get(track["source_id"]) if isinstance(metadata, dict) else None
            if not isinstance(item, dict):
                continue
            user = item.get("user") if isinstance(item.get("user"), dict) else {}
            urls = soundcloud_artwork_urls(item.get("artwork_url"))
            if not urls:
                urls = soundcloud_artwork_urls(user.get("avatar_url"))
            if not urls:
                urls = thumbnail_urls(item)
            if not urls:
                continue
            track["thumbnail"] = urls[0]
            if len(urls) > 1:
                track["thumbnails"] = urls
    return tracks


def _cache_key(title: str, artist: str) -> str | None:
    """Стабильный ключ по самому треку, а не по найденному видео.

    Поиск YouTube может выдавать разные видео для одного и того же названия,
    из-за чего кэш по video id не срабатывал и каждый запрос снова тянул микс.
    """
    key = text_match.key(artist, title)
    if not key.strip("|"):
        return None
    digest = hashlib.sha1(key.encode("utf-8")).hexdigest()[:16]
    return f"similar:track:{digest}"


async def platform_tracks(
    session: AsyncSession,
    *,
    source_url: str | None,
    platform: str,
    title: str,
    artist: str,
    limit: int,
    refresh: bool = False,
    preview: bool = False,
    poll: bool = False,
) -> OnlineResult:
    cache_key = _cache_key(title, artist)
    seed_key = f"{cache_key}:youtube" if cache_key else None
    lookup_limit = 20 if limit <= 20 else 50
    if cache_key and lookup_limit > 20:
        cache_key = f"{cache_key}:{lookup_limit}"

    if cache_key and (preview or not (refresh or poll)):
        cached = await external_cache.get(session, cache_key)
        if cached:
            return cached[:limit], "complete"
    if preview:
        return [], "pending"

    # The shared lookup can outlive a request, so it opens its own DB sessions.
    engine = session.bind
    key = (engine, cache_key or (artist, title, lookup_limit))
    lookup = _lookups.get(key)
    if poll and lookup is None:
        return [], "failed"

    loop = asyncio.get_running_loop()
    if lookup is None or (not poll and lookup.task.done()):
        deadline = loop.time() + ONLINE_SEARCH_BUDGET
        task = asyncio.create_task(
            _fetch_platform_tracks(
                engine, cache_key, seed_key, source_url, platform, title, artist, lookup_limit, deadline
            )
        )
        lookup = PlatformLookup(task, deadline)
        _lookups[key] = lookup

        def expire() -> None:
            if _lookups.get(key) is lookup:
                _lookups.pop(key)

        def finish(done: asyncio.Task[OnlineResult]) -> None:
            if done.cancelled():
                expire()
                return
            loop.call_later(FINISHED_LOOKUP_TTL, expire)
            if (error := done.exception()) is not None:
                logger.error("similar: background lookup failed for %r", title, exc_info=error)

        task.add_done_callback(finish)

    task = lookup.task
    remaining = max(0, lookup.deadline - loop.time())
    done, _ = await asyncio.wait({task}, timeout=min(remaining, ONLINE_RESPONSE_WAIT))
    if not done:
        return [], "timeout" if loop.time() >= lookup.deadline else "pending"
    tracks, status = task.result()
    return tracks[:limit], status


async def _fetch_platform_tracks(
    engine: AsyncEngine,
    cache_key: str | None,
    seed_key: str | None,
    source_url: str | None,
    platform: str,
    title: str,
    artist: str,
    limit: int,
    deadline: float,
) -> OnlineResult:
    provider = provider_for(source_url, platform)
    video_id = youtube_video_id(source_url or "") if provider == "youtube" else None
    if seed_key and not video_id:
        async with AsyncSession(engine) as session:
            cached = await external_cache.get(session, seed_key)
            if isinstance(cached, str) and _YOUTUBE_ID.fullmatch(cached):
                video_id = cached

    failures = 0
    timed_out = False

    async def fetch(function: Callable[..., list[dict]], *args, **kwargs) -> list[dict]:
        nonlocal failures, timed_out
        if asyncio.get_running_loop().time() >= deadline:
            timed_out = True
            return []
        try:
            return await asyncio.to_thread(function, *args, **kwargs)
        except (yt_dlp.utils.YoutubeDLError, OSError) as exc:
            failures += 1
            logger.warning("similar: %s failed for %r: %s", function.__name__, title, exc)
            return []

    tracks: list[dict] = []
    fallback = False
    seed_id: str | None = None
    if provider == "soundcloud" and source_url:
        tracks = await fetch(soundcloud_related, source_url, limit)
    if not tracks and video_id:
        tracks = await fetch(youtube_mix, video_id, limit)
    if not tracks:
        for query in dict.fromkeys((f"{artist} {title}".strip(), f"{title} {artist}".strip())):
            # Reordering words can help a poor match; it doesn't help a broken connection.
            failures_before = failures
            results = await fetch(online.search, "youtube", query, quick=True)
            seed = online.best_match(results, artist, title, threshold=0.35)
            if seed:
                seed_id = seed["source_id"]
                break
            if timed_out or failures > failures_before:
                break
        if seed_id and seed_id != video_id:
            if seed_key:
                async with AsyncSession(engine) as session:
                    await external_cache.put(session, seed_key, seed_id, SEED_CACHE_TTL)
            tracks = await fetch(youtube_mix, seed_id, limit)

    if not tracks and artist.strip() and text_match.normalize(artist) != "unknown artist":
        blocked = {value for value in (video_id, seed_id) if value}
        for fallback_source in dict.fromkeys(item for item in (provider, "youtube") if item):
            results = await fetch(online.search, fallback_source, artist, quick=True)
            tracks = [
                item
                for item in results
                if item.get("source_id") not in blocked and item.get("source_url") != source_url
            ][:limit]
            fallback = bool(tracks)
            if fallback or timed_out:
                break

    if cache_key and tracks and not (fallback and failures):
        async with AsyncSession(engine) as session:
            await external_cache.put(session, cache_key, tracks, 60 * 60 if fallback else CACHE_TTL)

    logger.info(
        "similar: provider=%s title=%r tracks=%d failed=%s fallback=%s timed_out=%s",
        provider,
        title,
        len(tracks),
        bool(failures),
        fallback,
        timed_out,
    )
    if tracks:
        return tracks, "complete"
    if timed_out:
        return [], "timeout"
    return [], "failed" if failures else "complete"


def _spread_artists(rows: list[dict], recent=(), window: int = 2) -> list[dict]:
    """Keep recommendation order but avoid runs of one artist when alternatives exist."""
    remaining = list(rows)
    ordered: list[dict] = []
    artists = [text_match.normalize(name) for name in recent if name][-window:]
    while remaining:
        pick = 0
        for index, row in enumerate(remaining):
            artist = text_match.normalize(row.get("artist"))
            if not artist or artists.count(artist) < window:
                pick = index
                break
        row = remaining.pop(pick)
        ordered.append(row)
        artists.append(text_match.normalize(row.get("artist")))
        if len(artists) > window:
            artists.pop(0)
    return ordered


async def local_tracks(
    session: AsyncSession,
    *,
    relative_path: str,
    artist: str,
    album: str,
    library: list[LibraryTrack],
    limit: int,
) -> list[dict]:
    if limit <= 0:
        return []

    seed_artist = text_match.normalize(artist)
    seed_album = text_match.normalize(album)
    by_path = {item.relative_path: item for item in library}
    ranked: list[tuple[int, LibraryTrack]] = []
    for item in library:
        if item.relative_path == relative_path:
            continue
        if text_match.normalize(item.artist) != seed_artist:
            continue
        same_album = bool(seed_album) and text_match.normalize(item.album) == seed_album
        ranked.append((0 if same_album else 1, item))
    ranked.sort(key=lambda pair: pair[0])

    paths = [item.relative_path for _, item in ranked]
    if len(paths) < limit:
        seed_playlists = select(PlaylistTrack.playlist_id).where(
            PlaylistTrack.relative_path == relative_path
        )
        rows = await session.execute(
            select(PlaylistTrack.relative_path, func.count(PlaylistTrack.id))
            .where(
                PlaylistTrack.playlist_id.in_(seed_playlists),
                PlaylistTrack.relative_path != relative_path,
            )
            .group_by(PlaylistTrack.relative_path)
            .order_by(func.count(PlaylistTrack.id).desc())
            .limit(limit * 2)
        )
        for path, _ in rows:
            if path in by_path and path not in paths:
                paths.append(path)

    result = []
    for path in paths[:limit]:
        item = by_path.get(path)
        if item is None:
            continue
        result.append(
            {
                "title": item.title,
                "artist": item.artist,
                "in_library": True,
                "path": item.relative_path,
                "track": None,
            }
        )
    return result


async def for_track(
    session: AsyncSession,
    *,
    relative_path: str,
    title: str,
    artist: str,
    album: str,
    source: LibrarySource | None,
    sources: dict[str, LibrarySource],
    library: list[LibraryTrack],
    limit: int = 20,
    refresh: bool = False,
    preview: bool = False,
    poll: bool = False,
) -> OnlineResult:
    local_limit = max(3, limit // 3)
    items = await local_tracks(
        session,
        relative_path=relative_path,
        artist=artist,
        album=album,
        library=library,
        limit=local_limit,
    )
    seen = {text_match.key(item["artist"], item["title"]) for item in items}

    online_tracks, online_status = await platform_tracks(
        session,
        source_url=source.source_url if source else None,
        platform=source.platform if source else "",
        title=title,
        artist=artist,
        limit=limit,
        refresh=refresh,
        preview=preview,
        poll=poll,
    )

    library_by_key: dict[str, str] = {}
    by_source: dict[str, str] = {}
    for item in library:
        library_by_key.setdefault(text_match.key(item.artist, item.title), item.relative_path)
    for entry in sources.values():
        if entry.source_url:
            by_source.setdefault(entry.source_url, entry.relative_path)

    online_tracks = _spread_artists(online_tracks, [item["artist"] for item in items[-2:]])
    for track in online_tracks:
        key = text_match.key(track.get("artist", ""), track.get("title", ""))
        if key in seen:
            continue
        path = by_source.get(track.get("source_url", "")) or library_by_key.get(key)
        items.append(
            {
                "title": track["title"],
                "artist": track.get("artist", ""),
                "in_library": path is not None,
                "path": path,
                "track": track,
            }
        )
        seen.add(key)
        if len(items) >= limit:
            break

    return items[:limit], online_status
