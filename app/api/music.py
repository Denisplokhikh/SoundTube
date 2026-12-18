import asyncio
import json
import re
import sqlite3
import time
from contextlib import closing
from functools import lru_cache
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from app.config import settings
from app.core import online, similar, innertube, web_library, artists
from app.core import youtube_session as yt_session
from app.core.thumbnails import thumbnail_fields, thumbnail_urls
from app.api import sound


def local(request: Request):
    host = request.headers.get("host", "")
    if (not request.client or request.client.host != "127.0.0.1"
            or urlsplit("//" + host).hostname != "127.0.0.1"
            or request.headers.get("x-soundtube") != "desktop"
            or request.headers.get("origin", "http://" + host) != "http://" + host):
        raise HTTPException(403)


router = APIRouter(prefix="/api/music", dependencies=[Depends(local)])


class Play(BaseModel):
    id: str = Field(max_length=512)
    title: str = Field(max_length=512)
    artist: str | None = Field(default=None, max_length=512)
    source: str | None = None
    source_id: str | None = None
    relative_path: str | None = None
    thumbnail: str | None = None
    duration: float | None = None
    source_url: str | None = None


def history_db():
    db = sqlite3.connect(settings.data_dir / "history.db")
    db.execute("CREATE TABLE IF NOT EXISTS plays (at INTEGER, track TEXT)")
    return db


@router.post("/history")
def record(track: Play):
    with history_db() as db:
        db.execute("INSERT INTO plays VALUES (?,?)", (int(time.time()), track.model_dump_json()))
        db.execute("DELETE FROM plays WHERE rowid <= (SELECT max(rowid)-5000 FROM plays)")


@router.get("/history")
def history():
    with closing(history_db()) as db:
        return [dict(json.loads(track), at=at) for at, track in
                db.execute("SELECT at,track FROM plays ORDER BY rowid DESC")]


@router.delete("/history")
def clear():
    with history_db() as db:
        db.execute("DELETE FROM plays")
    sound.clear_events()


def song(item, fallback=None):
    video = item.get("videoId")
    url = online.track_url("youtube", video or "")
    thumbnail, thumbnails = thumbnail_fields(item, fallback)
    track = dict(id="youtube:" + video, source="youtube", source_id=video, source_url=url,
                 title=item["title"], artist=", ".join(a["name"] for a in item.get("artists") or []),
                 duration=item.get("duration_seconds"), thumbnail=thumbnail)
    if len(thumbnails) > 1:
        track["thumbnails"] = thumbnails
    return track


YTMusic = None


def _ytmusic():
    if YTMusic is not None:
        return YTMusic
    from ytmusicapi import YTMusic as client

    return client


def _channel_artists(api, query: str) -> list[dict]:
    """Uploader channels have no artist-filtered entry; find their channel ids via general search."""
    import unicodedata

    wanted = unicodedata.normalize("NFKC", query or "").strip().casefold()
    if not wanted:
        return []
    try:
        rows = api.search(query, limit=15)
    except Exception:
        return []
    found = []
    seen = set()
    for row in rows or []:
        if not isinstance(row, dict):
            continue
        for artist in row.get("artists") or []:
            if not isinstance(artist, dict):
                continue
            browse = artist.get("id") or artist.get("browseId") or artist.get("channelId")
            name = artist.get("name") or artist.get("title")
            if not isinstance(browse, str) or not browse:
                continue
            if not isinstance(name, str) or not name:
                continue
            if unicodedata.normalize("NFKC", name).strip().casefold() != wanted:
                continue
            if browse in seen:
                continue
            seen.add(browse)
            found.append({"browseId": browse, "title": name, "thumbnails": []})
            if len(found) >= 5:
                return found
    return found


def _catalog_entries(kind: str, rows, q: str, fallback=None) -> list[dict]:
    out = []
    for item in rows or []:
        try:
            if kind in ("artists", "albums", "playlists"):
                if kind == "artists":
                    # ytmusicapi names the display name "artist" for artist results.
                    browse = item.get("browseId") or item.get("channelId")
                    title = item.get("title") or item.get("artist") or item.get("name")
                else:
                    browse = item.get("browseId") or item.get("playlistId")
                    title = item.get("title") or item.get("artist") or item.get("name")
                if not isinstance(browse, str) or not browse:
                    continue
                if not isinstance(title, str) or not title:
                    continue
                thumbnails = thumbnail_urls(item)
                entry = dict(
                    browse=browse,
                    kind=kind[:-1],
                    title=title,
                    thumbnail=thumbnails[0] if thumbnails else "",
                )
                if len(thumbnails) > 1:
                    entry["thumbnails"] = thumbnails
                subscribers = item.get("subscribers")
                if kind == "artists" and isinstance(subscribers, str) and subscribers:
                    entry["subscribers"] = subscribers
                out.append(entry)
            elif item.get("videoId") != q or kind != "radio":
                out.append(song(item, fallback))
        except (ValueError, KeyError, IndexError, TypeError):
            continue
    return out


@lru_cache(maxsize=80)
def catalogue(kind, q, interval):
    api = _ytmusic()(proxies={"https": settings.proxy} if settings.proxy else None)
    fallback = None
    if kind == "album":
        album = api.get_album(q) or {}
        rows = album.get("tracks") or []
        fallback = album.get("thumbnails")
    elif kind == "artist":
        rows = (api.get_artist(q).get("songs") or {}).get("results", [])
    elif kind == "playlist":
        playlist = api.get_playlist(q, limit=100) or {}
        rows = playlist.get("tracks") or []
        fallback = playlist.get("thumbnails")
    elif kind == "radio":
        rows = api.get_watch_playlist(videoId=q, radio=True)["tracks"]
    elif kind == "charts":
        playlist = api.get_playlist(api.get_charts()["videos"][0]["playlistId"], limit=20) or {}
        rows = playlist.get("tracks") or []
        fallback = playlist.get("thumbnails")
    else:
        rows = api.search(q, filter=kind, limit=15)
    out = _catalog_entries(kind, rows, q, fallback)
    if kind == "artists" and not out:
        out = _catalog_entries(kind, _channel_artists(api, q), q)
    return out


def saved_tracks(playlist: str):
    if not web_library.available():
        raise HTTPException(401, "Войдите в YouTube Music")
    try:
        return web_library.saved(playlist)
    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(502, "Не удалось загрузить плейлист") from error


@router.get("/catalog")
def browse(kind: str = Query(pattern="^(songs|artists|albums|playlists|artist|album|playlist|saved|radio|charts)$"),
           q: str = Query(max_length=200)):
    if kind == "radio":
        online.playback_url("youtube", q)
    if kind == "saved":
        return saved_tracks(q)
    try:
        result = catalogue(kind, q, int(time.time() // 21600))
        if result:
            return result
    except Exception:
        if kind not in ("songs", "radio", "charts"):
            raise HTTPException(502, "YouTube Music unavailable")
    if kind == "radio":
        online.playback_url("youtube", q)
        return similar.youtube_mix(q, 20)
    if kind in ("songs", "charts"):
        return online.search("youtube", q or "top hits music")
    return []


@router.get("/account")
def account():
    interval = int(time.time() // 21600)
    if not web_library.available():
        return {"connected": False}
    try:
        data = web_library.library(interval)
        try:
            likes = [item for item in data.get("likes") or [] if isinstance(item, dict)]
            count = data.get("likes_count")
            complete = isinstance(count, int) and 0 <= count <= len(likes)
            sound.sync_youtube_likes(likes, complete=complete)
        except Exception:
            pass
        return data
    except Exception:
        # Keep the connected profile visible (avatar/name from the web session) while the
        # library request can be retried; there is no second OAuth login to fall back to.
        status = yt_session.status()
        return {
            "connected": True,
            "source": "web",
            "name": status.get("name"),
            "handle": status.get("handle"),
            "email": status.get("email"),
            "avatar": status.get("avatar"),
            "playlists": [],
            "likes": [],
            "likes_count": 0,
            "library_error": True,
        }


@router.post("/refresh")
def refresh():
    web_library.clear_cache()
    artists.clear_cache()
    catalogue.cache_clear()
    sound.clear_cache()


def _check_browse_id(browse_id: str) -> None:
    if not artists.is_valid_browse_id(browse_id):
        raise HTTPException(422, "Некорректный идентификатор исполнителя")


class ArtistSubscribe(BaseModel):
    subscribed: bool


class TrackRating(BaseModel):
    video_id: str = Field(min_length=11, max_length=11, pattern=r"^[A-Za-z0-9_-]{11}$")
    liked: bool


@router.get("/subscriptions")
def subscriptions():
    try:
        return {"artists": artists.get_subscriptions()}
    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(502, "Не удалось загрузить подписки") from error


@router.get("/artist/{browse_id}")
def artist_page(browse_id: str):
    _check_browse_id(browse_id)
    try:
        return artists.get_artist(browse_id)
    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(502, "Не удалось загрузить страницу исполнителя") from error


@router.post("/artist/{browse_id}/subscribe")
def artist_subscribe(browse_id: str, payload: ArtistSubscribe):
    _check_browse_id(browse_id)
    try:
        return artists.set_subscribed(browse_id, payload.subscribed)
    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(502, "Не удалось изменить подписку на исполнителя") from error


@router.post("/rate")
def rate_track(payload: TrackRating):
    if not artists.is_valid_video_id(payload.video_id):
        raise HTTPException(422, "Некорректный идентификатор трека")
    try:
        result = artists.set_liked(payload.video_id, payload.liked)
        try:
            sound.sync_youtube_video_like(payload.video_id, payload.liked)
        except Exception:
            pass
        return result
    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(502, "Не удалось изменить оценку трека") from error


class SessionCookie(BaseModel):
    cookie: str = Field(min_length=1, max_length=20000)


class AccountSwitch(BaseModel):
    id: str = Field(pattern=r"^ga-[0-9a-f]{32}$")


_session_lock = asyncio.Lock()


async def _session_changed(previous: dict | None, status: dict) -> dict:
    web_library.clear_cache()
    artists.clear_cache()
    sound.clear_cache()
    current = yt_session.current() or {}
    previous_id = previous.get("account_id") if previous else None
    if previous and not previous_id:
        # Legacy session files predate account_id; derive it from the old cookie.
        try:
            previous_id = yt_session.account_key(previous.get("cookie") or "")
        except yt_session.SessionError:
            previous_id = None
    same_account = bool(
        previous
        and previous_id == current.get("account_id")
        and previous.get("channel_id") == current.get("channel_id")
        and previous.get("data_sync_id") == current.get("data_sync_id")
    )
    if not same_account:
        # A different channel needs a fresh helper session and no old cached URLs.
        await innertube.restart()
        online.clear_streams()
    return status


@router.get("/youtube-session")
def youtube_session_status():
    return yt_session.status()


@router.post("/youtube-session")
async def youtube_session_save(payload: SessionCookie):
    async with _session_lock:
        previous = yt_session.current()
        try:
            status = await asyncio.to_thread(yt_session.save_from_cookie, payload.cookie)
        except yt_session.SessionError as exc:
            raise HTTPException(401, str(exc)) from None
        return await _session_changed(previous, status)


@router.post("/youtube-session/refresh")
async def youtube_session_refresh(payload: SessionCookie):
    async with _session_lock:
        previous = yt_session.current()
        try:
            status = await asyncio.to_thread(yt_session.refresh_from_cookie, payload.cookie)
        except yt_session.AccountMismatchError as exc:
            raise HTTPException(409, str(exc)) from None
        except yt_session.SessionError as exc:
            raise HTTPException(401, str(exc)) from None
        return await _session_changed(previous, status)


@router.delete("/youtube-session")
async def youtube_session_clear():
    async with _session_lock:
        # Stop the helper first so an in-flight rotation cannot resurrect the session.
        was_running = innertube.available()
        await innertube.stop()
        try:
            yt_session.clear()
        except OSError as exc:
            if was_running:
                await innertube.start()
            raise HTTPException(500, "Не удалось удалить файлы сессии") from exc
        web_library.clear_cache()
        artists.clear_cache()
        sound.clear_cache()
        online.clear_streams()
        if yt_session.current() is not None:
            if was_running:
                await innertube.start()
            raise HTTPException(500, "Не удалось удалить файлы сессии")
        if was_running:
            await innertube.start()
        return {"connected": False}


@router.get("/youtube-session/accounts")
def youtube_accounts():
    return {"accounts": yt_session.list_accounts()}


@router.post("/youtube-session/accounts/switch")
async def youtube_account_switch(payload: AccountSwitch):
    async with _session_lock:
        previous = yt_session.current()
        try:
            status = await asyncio.to_thread(yt_session.switch_account, payload.id)
        except yt_session.SessionError as exc:
            raise HTTPException(401, str(exc)) from None
        return await _session_changed(previous, status)


@router.delete("/youtube-session/accounts/{account_id}")
async def youtube_account_remove(account_id: str):
    if not re.fullmatch(r"ga-[0-9a-f]{32}", account_id):
        raise HTTPException(422, "Некорректный идентификатор аккаунта")
    async with _session_lock:
        previous = yt_session.current()
        await asyncio.to_thread(yt_session.remove_account, account_id)
        current = yt_session.current()
        if previous and (
            current is None
            or previous.get("account_id") != current.get("account_id")
        ):
            web_library.clear_cache()
            artists.clear_cache()
            sound.clear_cache()
            online.clear_streams()
            await innertube.restart()
        return {"accounts": yt_session.list_accounts(), **yt_session.status()}


@router.get("/playback/{identifier}")
def playback_status(identifier: str):
    online.playback_url("youtube", identifier)
    return {"problem": online.playback_problem(identifier)}


router.include_router(sound.router)
