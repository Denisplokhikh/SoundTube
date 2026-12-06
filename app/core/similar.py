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
from urllib.parse import parse_qs, urlsplit, urlunsplit

import yt_dlp
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import external_cache, online, text_match
from app.core.library import LibraryTrack
from app.core.ytdlp import base_options
from app.models import LibrarySource, PlaylistTrack

CACHE_TTL = 12 * 60 * 60
NEGATIVE_TTL = 10 * 60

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
    pictures = entry.get("thumbnails") or []
    picture = entry.get("thumbnail") or next(
        (item["url"] for item in reversed(pictures) if item.get("url")), ""
    )
    return picture if picture.startswith("https://") else ""


def _youtube_track(entry: dict) -> dict | None:
    identifier = str(entry.get("id") or "")
    title = entry.get("title")
    if not _YOUTUBE_ID.fullmatch(identifier) or not title or entry.get("is_live"):
        return None
    page = entry.get("webpage_url") or ""
    return {
        "id": f"youtube:{identifier}",
        "source": "youtube",
        "source_id": identifier,
        "source_url": page if "youtube.com" in page else f"https://www.youtube.com/watch?v={identifier}",
        "title": str(title),
        "duration": entry.get("duration"),
        "artist": entry.get("artist") or entry.get("uploader") or entry.get("channel") or "",
        "thumbnail": _thumbnail(entry),
    }


def _soundcloud_track(entry: dict) -> dict | None:
    match = _SOUNDCLOUD_ID.search(str(entry.get("id") or ""))
    title = entry.get("title")
    if match is None or not title or entry.get("is_live"):
        return None
    identifier = match.group(1)
    page = entry.get("webpage_url") or ""
    return {
        "id": f"soundcloud:{identifier}",
        "source": "soundcloud",
        "source_id": identifier,
        "source_url": page if "soundcloud.com" in page else f"https://api.soundcloud.com/tracks/{identifier}",
        "title": str(title),
        "duration": entry.get("duration"),
        "artist": entry.get("artist") or entry.get("uploader") or entry.get("channel") or "",
        "thumbnail": _thumbnail(entry),
    }


def _extract(url: str, source: str, limit: int) -> list[dict]:
    options = base_options(source, flat=True, limit=max(1, limit + 5))
    options["ignoreerrors"] = True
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
    return tracks


def find_youtube_seed(title: str, artist: str) -> str | None:
    for query in (f"{artist} {title}".strip(), f"{title} {artist}".strip()):
        if not query:
            continue
        results = online.search("youtube", query)
        seed = online.best_match(results, artist, title, threshold=0.35)
        if seed:
            return seed["source_id"]
    return None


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
) -> list[dict]:
    provider = provider_for(source_url, platform)
    video_id = youtube_video_id(source_url or "") if provider == "youtube" else None
    cache_key = _cache_key(title, artist)

    if cache_key and not refresh:
        cached = await external_cache.get(session, cache_key)
        if cached is not None:
            return cached

    tracks: list[dict] = []
    failed = False
    fallback = False
    seed_id: str | None = None
    try:
        if provider == "youtube" and video_id:
            tracks = await asyncio.to_thread(youtube_mix, video_id, limit)
        elif provider == "soundcloud" and source_url:
            tracks = await asyncio.to_thread(soundcloud_related, source_url, limit)

        if not tracks:
            seed_id = await asyncio.to_thread(find_youtube_seed, title, artist)
            if seed_id:
                tracks = await asyncio.to_thread(youtube_mix, seed_id, limit)
    except (yt_dlp.utils.YoutubeDLError, OSError) as exc:
        failed = True
        logger.warning("similar: %s mix failed for %r: %s", provider, title, exc)

    # Если микса нет (удалённое видео, возрастное ограничение, редкий трек),
    # показываем другие треки этого же артиста из поиска платформы.
    if not tracks and artist.strip() and text_match.normalize(artist) != "unknown artist":
        for fallback_source in dict.fromkeys(item for item in (provider, "youtube") if item):
            try:
                results = await asyncio.to_thread(online.search, fallback_source, artist)
            except (yt_dlp.utils.YoutubeDLError, OSError) as exc:
                logger.warning("similar: %s artist search failed for %r: %s", fallback_source, artist, exc)
                continue
            blocked = {value for value in (video_id, seed_id) if value}
            tracks = [
                item
                for item in results
                if item.get("source_id") not in blocked and item.get("source_url") != source_url
            ][:limit]
            if tracks:
                fallback = True
                logger.info("similar: artist fallback %s for %r (%d tracks)", fallback_source, title, len(tracks))
                break

    if cache_key:
        if tracks:
            await external_cache.put(
                session,
                cache_key,
                tracks,
                60 * 60 if fallback else CACHE_TTL,
            )
        elif not failed:
            await external_cache.put(session, cache_key, [], NEGATIVE_TTL)

    logger.info(
        "similar: provider=%s title=%r tracks=%d failed=%s fallback=%s",
        provider,
        title,
        len(tracks),
        failed,
        fallback,
    )
    return tracks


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
) -> list[dict]:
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

    online_tracks = await platform_tracks(
        session,
        source_url=source.source_url if source else None,
        platform=source.platform if source else "",
        title=title,
        artist=artist,
        limit=limit,
        refresh=refresh,
    )

    library_by_key: dict[str, str] = {}
    by_source: dict[str, str] = {}
    for item in library:
        library_by_key.setdefault(text_match.key(item.artist, item.title), item.relative_path)
    for entry in sources.values():
        if entry.source_url:
            by_source.setdefault(entry.source_url, entry.relative_path)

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

    return items[:limit]
