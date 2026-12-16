"""Personal YouTube Music library backed by the stored web session.

Uses ytmusicapi's browser-auth mode (Cookie + SAPISIDHASH) with the session
captured by the login webview, so likes, playlists and uploaded songs work
without a separate Google Cloud OAuth project — the same model as LiMusic and
Metrolist. OAuth remains available as a fallback in google_music.py.
"""
from __future__ import annotations

import json
import time
from functools import lru_cache

from ytmusicapi import YTMusic

from app.config import settings
from app.core import youtube_session

UPLOADS_BROWSE_ID = "__uploads__"


def available() -> bool:
    session = youtube_session.current()
    return bool(session and session.get("cookie"))


def clear_cache() -> None:
    clear = getattr(library, "cache_clear", None)
    if callable(clear):
        clear()


def auth_headers() -> dict[str, str] | None:
    session = youtube_session.current()
    if not session:
        return None
    cookie = session.get("cookie") or ""
    sapisid = youtube_session.cookie_sapisid(cookie)
    if not sapisid:
        return None
    # ytmusicapi reads __Secure-3PAPISID by name; older jars may only carry SAPISID.
    if not youtube_session.cookie_map(cookie).get("__Secure-3PAPISID"):
        cookie = f"{cookie}; __Secure-3PAPISID={sapisid}"
    headers = {
        "cookie": cookie,
        "authorization": youtube_session.sapisid_hash(sapisid),
        "x-goog-authuser": str(session.get("auth_user") or "0"),
        "x-origin": youtube_session.ORIGIN,
        "origin": youtube_session.ORIGIN,
        "x-youtube-client-name": youtube_session.CLIENT_ID,
        "x-youtube-client-version": youtube_session.CLIENT_VERSION,
        "user-agent": youtube_session.USER_AGENT,
    }
    if session.get("visitor_data"):
        headers["x-goog-visitor-id"] = session["visitor_data"]
    return headers


def client() -> YTMusic:
    headers = auth_headers()
    if headers is None:
        raise RuntimeError("YouTube Music web session is not connected")
    session = youtube_session.current() or {}
    proxies = {"https": settings.proxy} if settings.proxy else None
    return YTMusic(
        auth=json.dumps(headers),
        user=session.get("data_sync_id") or None,
        proxies=proxies,
    )


def map_track(item: dict) -> dict | None:
    if not isinstance(item, dict):
        return None
    video = item.get("videoId") or item.get("video_id")
    if not isinstance(video, str) or len(video) != 11:
        return None
    title = item.get("title") or ""
    artists = item.get("artists") or []
    names = []
    for artist in artists:
        if isinstance(artist, dict) and artist.get("name"):
            names.append(str(artist["name"]))
        elif isinstance(artist, str) and artist:
            names.append(artist)
    if not names and isinstance(item.get("album"), dict):
        names = [str(item["album"].get("name") or "")]
    images = item.get("thumbnails") or []
    thumbnail = ""
    if isinstance(images, list):
        for image in reversed(images):
            if isinstance(image, dict) and isinstance(image.get("url"), str):
                thumbnail = image["url"]
                break
    duration = item.get("duration_seconds")
    if duration is None and isinstance(item.get("duration"), str) and ":" in item["duration"]:
        try:
            parts = [int(part) for part in item["duration"].split(":")]
            duration = sum(value * (60 ** index) for index, value in enumerate(reversed(parts)))
        except ValueError:
            duration = None
    return {
        "id": "youtube:" + video,
        "source": "youtube",
        "source_id": video,
        "source_url": f"https://www.youtube.com/watch?v={video}",
        "title": title,
        "artist": ", ".join(name for name in names if name),
        "duration": duration,
        "thumbnail": thumbnail,
    }


def _map_tracks(rows) -> list[dict]:
    return [track for track in (map_track(row) for row in rows or []) if track]


@lru_cache(maxsize=2)
def library(interval: int) -> dict:
    session = youtube_session.current()
    if not session:
        return {"connected": False}
    api = client()
    playlists = []
    playlist_rows = api.get_library_playlists(limit=None) or []
    for row in playlist_rows:
        if not isinstance(row, dict) or not row.get("playlistId"):
            continue
        images = row.get("thumbnails") or []
        thumb = ""
        if isinstance(images, list):
            for image in reversed(images):
                if isinstance(image, dict) and isinstance(image.get("url"), str):
                    thumb = image["url"]
                    break
        playlists.append(
            {
                "title": row.get("title") or "",
                "browse": row["playlistId"],
                "kind": "saved",
                "thumbnail": thumb,
            }
        )
    playlists.append(
        {
            "title": "Загруженные треки",
            "browse": UPLOADS_BROWSE_ID,
            "kind": "saved",
            "thumbnail": "",
        }
    )
    liked = api.get_liked_songs(limit=100) or {}
    likes = _map_tracks(liked.get("tracks") or [])
    likes_count = liked.get("trackCount")
    try:
        likes_count = int(likes_count) if likes_count is not None else len(likes)
    except (TypeError, ValueError):
        likes_count = len(likes)
    return {
        "connected": True,
        "source": "web",
        "name": session.get("name"),
        "handle": session.get("handle"),
        "email": session.get("email"),
        "avatar": session.get("thumbnail"),
        "playlists": playlists,
        "likes": likes,
        "likes_count": likes_count,
    }


def saved(playlist: str) -> list[dict]:
    if not available():
        raise RuntimeError("YouTube Music web session is not connected")
    api = client()
    if playlist == UPLOADS_BROWSE_ID:
        return _map_tracks(api.get_library_upload_songs(limit=None) or [])
    result = api.get_playlist(playlist, limit=500) or {}
    return _map_tracks(result.get("tracks") or [])
