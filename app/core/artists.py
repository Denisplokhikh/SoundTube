"""Artist pages, subscriptions and track likes backed by the stored YouTube web session.

Everything goes through :mod:`app.core.web_library` (ytmusicapi browser-auth using the
cookie captured by the login webview), so no OAuth credentials or separate login are
needed. Responses returned from here contain only public artist/track metadata and
never the session cookie.
"""
from __future__ import annotations

import copy
import re
from functools import lru_cache

from app.core import web_library, youtube_session
from app.core.thumbnails import https_url, thumbnail_urls

BROWSE_ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{2,128}$")
VIDEO_ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{11}$")

# Mutations update these small per-session overrides so an artist page refreshed right
# after a click reflects the new state even if YouTube's browse response lags behind.
_subscription_overrides: dict[str, bool] = {}
_like_overrides: dict[str, bool] = {}


def is_valid_browse_id(value: object) -> bool:
    return isinstance(value, str) and bool(BROWSE_ID_PATTERN.fullmatch(value))


def is_valid_video_id(value: object) -> bool:
    return isinstance(value, str) and bool(VIDEO_ID_PATTERN.fullmatch(value))


def _session_key(session: dict) -> str:
    account = session.get("account_id")
    if not isinstance(account, str) or not account:
        try:
            account = youtube_session.account_key(session.get("cookie") or "")
        except youtube_session.SessionError:
            account = ""
    return ":".join(
        (
            account,
            str(session.get("data_sync_id") or ""),
            str(session.get("generation", 0)),
        )
    )


def _thumbnail_urls(item: object) -> list[str]:
    if not isinstance(item, dict):
        return []
    images = item.get("thumbnails")
    if not isinstance(images, list):
        return []
    urls: list[str] = []
    for image in images:
        raw = image.get("url") if isinstance(image, dict) else image
        url = https_url(raw)
        if url and url not in urls:
            urls.append(url)
    return urls


def _map_collection(item: object, kind: str) -> dict | None:
    if not isinstance(item, dict):
        return None
    browse = item.get("browseId") or item.get("playlistId") or item.get("channelId")
    title = item.get("title") or item.get("artist") or item.get("name")
    if not isinstance(browse, str) or not browse:
        return None
    if not isinstance(title, str) or not title:
        return None
    thumbnails = thumbnail_urls(item)
    entry: dict = {
        "browse": browse,
        "kind": kind,
        "title": title,
        "thumbnail": thumbnails[0] if thumbnails else "",
    }
    if len(thumbnails) > 1:
        entry["thumbnails"] = thumbnails
    for key in ("year", "type", "subscribers"):
        value = item.get(key)
        if isinstance(value, str) and value:
            entry[key] = value
    return entry


def _map_collection_list(section: object, kind: str) -> list[dict]:
    if not isinstance(section, dict):
        return []
    rows = section.get("results")
    if not isinstance(rows, list):
        return []
    return [
        entry
        for entry in (_map_collection(row, kind) for row in rows)
        if entry is not None
    ]


def _map_songs(section: object, session_key: str, fallback_artist: str) -> list[dict]:
    if not isinstance(section, dict):
        return []
    rows = section.get("results")
    if not isinstance(rows, list):
        return []
    songs: list[dict] = []
    for row in rows:
        track = web_library.map_track(row)
        if not track:
            continue
        if not track.get("artist"):
            track["artist"] = fallback_artist
        override = _like_overrides.get(f"{session_key}:{track['source_id']}")
        if override is None:
            override = str(row.get("likeStatus") or "").upper() == "LIKE"
        track["liked"] = bool(override)
        songs.append(track)
    return songs


def _build_channel_artist(api, browse_id: str, session_key: str) -> dict:
    """Uploader channels without a YouTube Music artist page live under get_channel."""
    raw = api.get_channel(browse_id)
    if not isinstance(raw, dict):
        raise ValueError("Некорректный ответ YouTube Music")
    name = raw.get("title") if isinstance(raw.get("title"), str) else ""
    thumbnails = _thumbnail_urls(raw)
    videos = raw.get("videos") if isinstance(raw.get("videos"), dict) else {}
    override = _subscription_overrides.get(f"{session_key}:{browse_id}")
    if override is None:
        override = raw.get("subscribed") is True
    return {
        "browse_id": browse_id,
        "channel_id": browse_id,
        "name": name,
        "thumbnail": thumbnails[-1] if thumbnails else "",
        "thumbnails": thumbnails,
        "description": "",
        "subscribers": "",
        "monthly_listeners": "",
        "views": "",
        "subscribed": bool(override),
        "songs": _map_songs(videos, session_key, name),
        "albums": [],
        "singles": [],
        "playlists": [],
        "related": [],
    }


def _build_artist(browse_id: str, session_key: str) -> dict:
    api = web_library.client()
    try:
        raw = api.get_artist(browse_id)
    except KeyError as error:
        # ytmusicapi raises this for uploader channels that only have a plain
        # YouTube channel page (videos/playlists), not a YouTube Music artist page.
        if error.args and error.args[0] == "musicImmersiveHeaderRenderer":
            return _build_channel_artist(api, browse_id, session_key)
        raise
    if not isinstance(raw, dict):
        raise ValueError("Некорректный ответ YouTube Music")
    name = raw.get("name") if isinstance(raw.get("name"), str) else ""
    thumbnails = _thumbnail_urls(raw)
    channel_id = raw.get("channelId")
    if not isinstance(channel_id, str) or not channel_id:
        channel_id = browse_id
    override = _subscription_overrides.get(f"{session_key}:{browse_id}")
    if override is None:
        override = _subscription_overrides.get(f"{session_key}:{channel_id}")
    if override is None:
        override = raw.get("subscribed") is True
    description = raw.get("description")
    subscribers = raw.get("subscribers")
    monthly = raw.get("monthlyListeners")
    views = raw.get("views")
    return {
        "browse_id": browse_id,
        "channel_id": channel_id,
        "name": name,
        "thumbnail": thumbnails[-1] if thumbnails else "",
        "thumbnails": thumbnails,
        "description": description if isinstance(description, str) else "",
        "subscribers": subscribers if isinstance(subscribers, str) else "",
        "monthly_listeners": monthly if isinstance(monthly, str) else "",
        "views": views if isinstance(views, str) else "",
        "subscribed": bool(override),
        "songs": _map_songs(raw.get("songs"), session_key, name),
        "albums": _map_collection_list(raw.get("albums"), "album"),
        "singles": _map_collection_list(raw.get("singles"), "album"),
        "playlists": _map_collection_list(raw.get("playlists"), "playlist"),
        "related": _map_collection_list(raw.get("related"), "artist"),
    }


@lru_cache(maxsize=64)
def _artist_cached(session_key: str, browse_id: str) -> dict:
    return _build_artist(browse_id, session_key)


def _subscription_card(
    raw: object,
    browse: object = None,
    title_keys: tuple[str, ...] = ("artist", "title", "name"),
) -> dict | None:
    if not isinstance(raw, dict):
        return None
    if browse is None:
        browse = raw.get("browseId") or raw.get("channelId")
    if not is_valid_browse_id(browse):
        return None
    title = next(
        (
            value
            for value in (raw.get(key) for key in title_keys)
            if isinstance(value, str) and value
        ),
        None,
    )
    if title is None:
        return None
    thumbnails = _thumbnail_urls(raw)
    card: dict = {
        "browse": browse,
        "kind": "artist",
        "title": title,
        "thumbnail": thumbnails[-1] if thumbnails else "",
    }
    subscribers = raw.get("subscribers")
    if isinstance(subscribers, str) and subscribers:
        card["subscribers"] = subscribers
    return card


def _build_subscriptions(session_key: str) -> list[dict]:
    api = web_library.client()
    rows = api.get_library_subscriptions(limit=None)
    if not isinstance(rows, list):
        rows = []
    cards: list[dict] = []
    seen: set[str] = set()
    for row in rows:
        if not isinstance(row, dict):
            continue
        browse = row.get("browseId") or row.get("channelId")
        if not is_valid_browse_id(browse) or browse in seen:
            continue
        if _subscription_overrides.get(f"{session_key}:{browse}") is False:
            continue
        card = _subscription_card(row, browse)
        if card is None:
            continue
        seen.add(browse)
        cards.append(card)
    prefix = f"{session_key}:"
    for key, subscribed in list(_subscription_overrides.items()):
        if subscribed is not True or not key.startswith(prefix):
            continue
        browse = key[len(prefix):]
        if not is_valid_browse_id(browse) or browse in seen:
            continue
        try:
            raw = api.get_artist(browse)
        except Exception:
            continue
        card = _subscription_card(raw, browse, ("name", "title"))
        if card is None:
            continue
        seen.add(browse)
        cards.append(card)
    return cards


@lru_cache(maxsize=8)
def _subscriptions_cached(session_key: str) -> list[dict]:
    return _build_subscriptions(session_key)


def clear_cache() -> None:
    """Drop cached artist reads and local mutation overrides."""
    _artist_cached.cache_clear()
    _subscriptions_cached.cache_clear()
    _subscription_overrides.clear()
    _like_overrides.clear()


def get_subscriptions() -> list[dict]:
    session = youtube_session.require_session()
    return copy.deepcopy(_subscriptions_cached(_session_key(session)))


def get_artist(browse_id: str) -> dict:
    if not is_valid_browse_id(browse_id):
        raise ValueError("Некорректный идентификатор исполнителя")
    session = youtube_session.require_session()
    return copy.deepcopy(_artist_cached(_session_key(session), browse_id))


def _resolve_channel_id(api, browse_id: str, session_key: str) -> str:
    # get_artist returns the channelId YouTube expects for subscriptions, which can differ
    # from the browseId used to open the page (e.g. legacy MPLA... artist ids).
    try:
        cached = _artist_cached(session_key, browse_id)
        channel = cached.get("channel_id")
        if isinstance(channel, str) and channel:
            return channel
    except Exception:
        pass
    if browse_id.startswith("UC"):
        return browse_id
    try:
        raw = api.get_artist(browse_id)
        channel = raw.get("channelId") if isinstance(raw, dict) else None
        if isinstance(channel, str) and channel:
            return channel
    except Exception:
        pass
    return browse_id


def set_subscribed(browse_id: str, subscribed: bool) -> dict:
    if not is_valid_browse_id(browse_id):
        raise ValueError("Некорректный идентификатор исполнителя")
    if not isinstance(subscribed, bool):
        raise ValueError("Некорректный статус подписки")
    session = youtube_session.require_session()
    session_key = _session_key(session)
    api = web_library.client()
    channel_id = _resolve_channel_id(api, browse_id, session_key)
    if subscribed:
        # ytmusicapi >= 1.12 supports one artist per call via subscribe_artist;
        # subscribe_artists() is deprecated and rejects lists longer than one item.
        if hasattr(api, "subscribe_artist"):
            api.subscribe_artist(channel_id)
        else:
            api.subscribe_artists([channel_id])
    else:
        api.unsubscribe_artists([channel_id])
    _artist_cached.cache_clear()
    _subscriptions_cached.cache_clear()
    web_library.clear_cache()
    _subscription_overrides[f"{session_key}:{browse_id}"] = subscribed
    _subscription_overrides[f"{session_key}:{channel_id}"] = subscribed
    return {"browse_id": browse_id, "channel_id": channel_id, "subscribed": subscribed}


def set_liked(video_id: str, liked: bool) -> dict:
    if not is_valid_video_id(video_id):
        raise ValueError("Некорректный идентификатор трека")
    if not isinstance(liked, bool):
        raise ValueError("Некорректная оценка трека")
    session = youtube_session.require_session()
    session_key = _session_key(session)
    api = web_library.client()
    from ytmusicapi.models.content.enums import LikeStatus

    api.rate_song(video_id, LikeStatus.LIKE if liked else LikeStatus.INDIFFERENT)
    _artist_cached.cache_clear()
    web_library.clear_cache()
    _like_overrides[f"{session_key}:{video_id}"] = liked
    return {"video_id": video_id, "liked": liked}
