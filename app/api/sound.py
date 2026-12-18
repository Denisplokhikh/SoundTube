"""«Мой звук»: персональная волна из локальной библиотеки и внешних источников.

Все эндпоинты живут под /api/music/sound/* и используют ту же локальную
защиту, что и остальной music API (loopback + X-SoundTube).  Модуль намеренно
не импортирует app.api.music на уровне модуля: music.py подключает наш router,
а обращения к музыке (history/catalogue) выполняются лениво.
"""
from __future__ import annotations

import asyncio
import copy
import math
import re
import sqlite3
import threading
import time
from collections import OrderedDict
from contextlib import closing
from typing import Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select

from app.config import settings
from app.core import artists, online, similar, text_match, web_library, youtube_session
from app.core.library import scan_library
from app.core.thumbnails import https_url, thumbnail_fields
from app.core.sources import sources_by_relative
from app.db import SessionLocal
from app.models import PlaylistTrack

# Подключается лениво (см. _mix). Оставлен атрибутом модуля, чтобы тесты
# могли подменять его так же, как и остальные зависимости.
mix = None

RESULT_COUNT = 20
MAX_EVENTS = 10000
MAX_KEYS = 500
MAX_EXCLUDE = 2000
MAX_KEY_LENGTH = 512
MAX_NETWORK_SEEDS = 2
NETWORK_BUDGET = 2.0
RADIO_CACHE_TTL = 6 * 60 * 60
CHART_CACHE_TTL = 30 * 60
LIBRARY_CACHE_TTL = 30 * 60
SUBSCRIPTIONS_CACHE_TTL = 60 * 60
CACHE_MAX = 128

_YOUTUBE_ID = re.compile(r"^[A-Za-z0-9_-]{11}$")
_SOUNDCLOUD_ID = re.compile(r"^[0-9]{1,20}$")
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")
_COLLAB_SPLIT = re.compile(
    r"\s*(?:,|;|/|&|\+|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\bwith\b)\s*|\s+x\s+",
    re.IGNORECASE,
)

_cache: "OrderedDict[tuple, tuple[float, object]]" = OrderedDict()
_cache_lock = threading.Lock()


def _mix():
    global mix
    if mix is None:
        try:
            from app.core import mix as module
        except ImportError as exc:  # pragma: no cover - зависит от сборки
            raise HTTPException(503, "Модуль подбора недоступен") from exc
        mix = module
    return mix


def local(request: Request):
    host = request.headers.get("host", "")
    if (
        not request.client
        or request.client.host != "127.0.0.1"
        or urlsplit("//" + host).hostname != "127.0.0.1"
        or request.headers.get("x-soundtube") != "desktop"
        or request.headers.get("origin", "http://" + host) != "http://" + host
    ):
        raise HTTPException(403)


router = APIRouter(prefix="/sound", dependencies=[Depends(local)])


def _no_control(value: str) -> str:
    if _CONTROL.search(value):
        raise ValueError("Недопустимые символы")
    return value


class Play(BaseModel):
    """Форма трека из music.Play; пути и URL не считаются доверенными."""

    id: str = Field(min_length=1, max_length=512)
    title: str = Field(min_length=1, max_length=512)
    artist: str | None = Field(default=None, max_length=512)
    source: str | None = Field(default=None, max_length=32)
    source_id: str | None = Field(default=None, max_length=512)
    relative_path: str | None = Field(default=None, max_length=2048)
    thumbnail: str | None = Field(default=None, max_length=2048)
    duration: float | None = Field(default=None, ge=0, le=86400, allow_inf_nan=False)
    source_url: str | None = Field(default=None, max_length=2048)

    @field_validator("id", "title", "artist", "source", "source_id", "relative_path", "source_url")
    @classmethod
    def _clean_text(cls, value: str | None) -> str | None:
        return _no_control(value) if isinstance(value, str) else value


class NextRequest(BaseModel):
    mode: Literal["familiar", "balanced", "new"] = "balanced"
    previous: list[str] = Field(default_factory=list, max_length=MAX_KEYS)
    seed: str = Field(default="", max_length=MAX_KEY_LENGTH)
    exclude: list[str] = Field(default_factory=list, max_length=MAX_EXCLUDE)
    offset: int = Field(default=0, ge=0, le=100000)
    local_only: bool = False
    discover: bool = False
    session: str = Field(default="", max_length=128)

    @field_validator("previous", "exclude")
    @classmethod
    def _clean_keys(cls, values: list[str]) -> list[str]:
        for value in values:
            if len(value) > MAX_KEY_LENGTH or _CONTROL.search(value):
                raise ValueError("Некорректный ключ")
        return values

    @field_validator("seed", "session")
    @classmethod
    def _clean_string(cls, value: str) -> str:
        return _no_control(value)


class SoundEvent(BaseModel):
    track: Play
    play_id: str = Field(min_length=1, max_length=128)
    session: str = Field(default="", max_length=128)
    played: float = Field(default=0, ge=0, le=86400, allow_inf_nan=False)
    skipped: bool = False
    repeat: bool = False

    @field_validator("play_id", "session")
    @classmethod
    def _clean_string(cls, value: str) -> str:
        return _no_control(value)


class RateRequest(BaseModel):
    track: Play
    rating: Literal[-1, 0, 1]

    @field_validator("rating", mode="before")
    @classmethod
    def _not_bool(cls, value):
        if isinstance(value, bool):
            raise ValueError("Некорректная оценка")
        return value


class UnhideRequest(BaseModel):
    key: str = Field(min_length=1, max_length=MAX_KEY_LENGTH)

    @field_validator("key")
    @classmethod
    def _clean_key(cls, value: str) -> str:
        return _no_control(value)


# ---------------------------------------------------------------------------
# SQLite (history.db): события «Моего звука», оценки и скрытые треки.
# Старая таблица plays не изменяется.
# ---------------------------------------------------------------------------

_EVENTS_DDL = """
CREATE TABLE IF NOT EXISTS sound_events (
    play_id TEXT PRIMARY KEY,
    key TEXT NOT NULL,
    artist TEXT NOT NULL,
    title TEXT NOT NULL,
    at INTEGER NOT NULL,
    weight INTEGER NOT NULL,
    played REAL NOT NULL,
    skipped INTEGER NOT NULL,
    repeat INTEGER NOT NULL,
    session TEXT NOT NULL
)
"""
_RATINGS_DDL = """
CREATE TABLE IF NOT EXISTS sound_ratings (
    key TEXT PRIMARY KEY,
    rating INTEGER NOT NULL,
    title TEXT NOT NULL,
    artist TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    thumbnail TEXT NOT NULL DEFAULT '',
    duration REAL,
    source_url TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT '',
    source_id TEXT NOT NULL DEFAULT ''
)
"""
_HIDDEN_DDL = """
CREATE TABLE IF NOT EXISTS sound_hidden (
    key TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    artist TEXT NOT NULL,
    updated_at INTEGER NOT NULL
)
"""
_YOUTUBE_LIKES_DDL = """
CREATE TABLE IF NOT EXISTS sound_youtube_likes (
    key TEXT PRIMARY KEY,
    video_id TEXT NOT NULL,
    title TEXT NOT NULL,
    artist TEXT NOT NULL,
    updated_at INTEGER NOT NULL
)
"""


def _db() -> sqlite3.Connection:
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(settings.data_dir / "history.db", timeout=5)
    db.row_factory = sqlite3.Row
    return db


_RATING_METADATA_COLUMNS = (
    ("thumbnail", "TEXT NOT NULL DEFAULT ''"),
    ("duration", "REAL"),
    ("source_url", "TEXT NOT NULL DEFAULT ''"),
    ("source", "TEXT NOT NULL DEFAULT ''"),
    ("source_id", "TEXT NOT NULL DEFAULT ''"),
)


def _ensure_rating_columns(db: sqlite3.Connection) -> None:
    columns = {row[1] for row in db.execute("PRAGMA table_info(sound_ratings)")}
    if all(name in columns for name, _ in _RATING_METADATA_COLUMNS):
        return
    # Library and player requests can open the old database concurrently.
    if not db.in_transaction:
        db.execute("BEGIN IMMEDIATE")
        columns = {row[1] for row in db.execute("PRAGMA table_info(sound_ratings)")}
    for name, definition in _RATING_METADATA_COLUMNS:
        if name not in columns:
            db.execute(f"ALTER TABLE sound_ratings ADD COLUMN {name} {definition}")


def _ensure_sound_tables(db: sqlite3.Connection) -> None:
    db.execute(_EVENTS_DDL)
    db.execute(_RATINGS_DDL)
    _ensure_rating_columns(db)
    db.execute(_HIDDEN_DDL)
    db.execute(_YOUTUBE_LIKES_DDL)


def clear_events() -> None:
    """Удаляет события «Моего звука» (вызывается при DELETE /history)."""
    with closing(_db()) as db:
        with db:
            _ensure_sound_tables(db)
            db.execute("DELETE FROM sound_events")


def _store_event(
    play_id: str,
    key: str,
    artist: str,
    title: str,
    at: int,
    weight: int,
    played: float,
    skipped: bool,
    repeat: bool,
    session: str,
) -> None:
    with closing(_db()) as db:
        with db:
            _ensure_sound_tables(db)
            db.execute(
                """
                INSERT INTO sound_events
                    (play_id, key, artist, title, at, weight, played, skipped, repeat, session)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(play_id) DO UPDATE SET
                    key=excluded.key,
                    artist=excluded.artist,
                    title=excluded.title,
                    at=excluded.at,
                    weight=excluded.weight,
                    played=excluded.played,
                    skipped=excluded.skipped,
                    repeat=excluded.repeat,
                    session=excluded.session
                """,
                (
                    play_id,
                    key,
                    artist,
                    title,
                    at,
                    weight,
                    played,
                    int(skipped),
                    int(repeat),
                    session,
                ),
            )
            limit = max(1, int(MAX_EVENTS))
            db.execute(
                """
                DELETE FROM sound_events WHERE play_id NOT IN (
                    SELECT play_id FROM sound_events
                    ORDER BY at DESC, rowid DESC LIMIT ?
                )
                """,
                (limit,),
            )


def _rating_metadata(track: dict) -> dict:
    source_url = _canonical_source_url(track.get("source_url"))
    source = str(track.get("source") or "").lower()
    source_id = str(track.get("source_id") or "")
    track_id = str(track.get("id") or "")
    if source == "soundcloud" and _SOUNDCLOUD_ID.fullmatch(source_id):
        pass
    elif source == "youtube" and _YOUTUBE_ID.fullmatch(source_id):
        pass
    elif track_id.startswith("soundcloud:") and _SOUNDCLOUD_ID.fullmatch(
        track_id[len("soundcloud:"):]
    ):
        source, source_id = "soundcloud", track_id[len("soundcloud:"):]
    elif track_id.startswith("youtube:") and _YOUTUBE_ID.fullmatch(
        track_id[len("youtube:"):]
    ):
        source, source_id = "youtube", track_id[len("youtube:"):]
    else:
        source, source_id = "", ""
    if not source_id and source_url:
        soundcloud_id = _soundcloud_id_from_url(source_url)
        youtube_id = _youtube_id_from_url(source_url)
        if soundcloud_id:
            source, source_id = "soundcloud", soundcloud_id
        elif youtube_id:
            source, source_id = "youtube", youtube_id
    if not source_url:
        if source == "soundcloud" and source_id:
            source_url = online.track_url("soundcloud", source_id)
        elif source == "youtube" and source_id:
            source_url = online.track_url("youtube", source_id)
    return {
        "thumbnail": https_url(track.get("thumbnail")),
        "duration": _safe_duration(track.get("duration")),
        "source_url": source_url or "",
        "source": source,
        "source_id": source_id,
    }


def _store_rating(
    key: str,
    rating: int,
    title: str,
    artist: str,
    *,
    thumbnail: str = "",
    duration: float | None = None,
    source_url: str = "",
    source: str = "",
    source_id: str = "",
) -> None:
    now = int(time.time())
    with closing(_db()) as db:
        with db:
            _ensure_sound_tables(db)
            db.execute(
                """
                INSERT INTO sound_ratings
                    (key, rating, title, artist, updated_at, thumbnail, duration,
                     source_url, source, source_id)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET
                    rating=excluded.rating,
                    title=excluded.title,
                    artist=excluded.artist,
                    updated_at=excluded.updated_at,
                    thumbnail=CASE
                        WHEN excluded.rating = 1 AND excluded.thumbnail != ''
                        THEN excluded.thumbnail ELSE sound_ratings.thumbnail END,
                    duration=CASE
                        WHEN excluded.rating = 1 AND excluded.duration IS NOT NULL
                        THEN excluded.duration ELSE sound_ratings.duration END,
                    source_url=CASE
                        WHEN excluded.rating = 1 AND excluded.source_url != ''
                        THEN excluded.source_url ELSE sound_ratings.source_url END,
                    source=CASE
                        WHEN excluded.rating = 1 AND excluded.source != ''
                        THEN excluded.source ELSE sound_ratings.source END,
                    source_id=CASE
                        WHEN excluded.rating = 1 AND excluded.source_id != ''
                        THEN excluded.source_id ELSE sound_ratings.source_id END
                """,
                (
                    key,
                    rating,
                    title,
                    artist,
                    now,
                    thumbnail or "",
                    duration,
                    source_url or "",
                    source or "",
                    source_id or "",
                ),
            )
            if rating == -1:
                db.execute(
                    """
                    INSERT INTO sound_hidden (key, title, artist, updated_at)
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT(key) DO UPDATE SET
                        title=excluded.title,
                        artist=excluded.artist,
                        updated_at=excluded.updated_at
                    """,
                    (key, title, artist, now),
                )
            else:
                db.execute("DELETE FROM sound_hidden WHERE key = ?", (key,))


def _unhide(key: str) -> None:
    with closing(_db()) as db:
        with db:
            _ensure_sound_tables(db)
            db.execute("DELETE FROM sound_hidden WHERE key = ?", (key,))
            db.execute(
                "UPDATE sound_ratings SET rating = 0, updated_at = ? "
                "WHERE key = ? AND rating = -1",
                (int(time.time()), key),
            )


def _hidden_rows(db: sqlite3.Connection | None = None) -> list[dict]:
    own = db is None
    conn = db if db is not None else _db()
    try:
        _ensure_sound_tables(conn)
        rows = conn.execute(
            "SELECT key, title, artist FROM sound_hidden "
            "ORDER BY updated_at DESC, rowid DESC"
        ).fetchall()
        return [
            {"key": str(row["key"]), "title": str(row["title"]), "artist": str(row["artist"])}
            for row in rows
        ]
    finally:
        if own:
            conn.close()


def _read_sound_tables() -> tuple[list[dict], dict[str, int], list[dict]]:
    with closing(_db()) as db:
        with db:
            _ensure_sound_tables(db)
        events = [
            {
                "key": str(row["key"]),
                "artist": str(row["artist"]),
                "at": int(row["at"]),
                "weight": int(row["weight"]),
                "played": float(row["played"]),
                "session": str(row["session"]),
            }
            for row in db.execute(
                "SELECT key, artist, at, weight, played, session "
                "FROM sound_events ORDER BY at DESC, rowid DESC"
            ).fetchall()
        ]
        ratings = {
            str(row["key"]): int(row["rating"])
            for row in db.execute("SELECT key, rating FROM sound_ratings").fetchall()
            if int(row["rating"]) in (-1, 0, 1)
        }
        hidden = _hidden_rows(db)
        return events, ratings, hidden


# ---------------------------------------------------------------------------
# Двусторонняя синхронизация лайков с YouTube Music.
# Зеркало лайков YouTube хранится локально, чтобы плеер и «Мой звук»
# видели лайки, поставленные с телефона, без сетевого запроса при старте.
# ---------------------------------------------------------------------------


def _youtube_likes_map() -> dict[str, str]:
    with closing(_db()) as db:
        with db:
            _ensure_sound_tables(db)
        rows = db.execute("SELECT key, video_id FROM sound_youtube_likes").fetchall()
        return {str(row["key"]): str(row["video_id"]) for row in rows}


def _merge_youtube_likes(ratings: dict[str, int], liked: dict[str, str]) -> dict[str, int]:
    merged = dict(ratings)
    for key in liked:
        if merged.get(key) != -1:
            merged[key] = 1
    return merged


def _store_youtube_like(
    key: str, video_id: str, title: str, artist: str, *, liked: bool
) -> None:
    with closing(_db()) as db:
        with db:
            _ensure_sound_tables(db)
            if liked:
                db.execute(
                    """
                    INSERT INTO sound_youtube_likes (key, video_id, title, artist, updated_at)
                    VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT(key) DO UPDATE SET
                        video_id=excluded.video_id,
                        title=excluded.title,
                        artist=excluded.artist,
                        updated_at=excluded.updated_at
                    """,
                    (key, video_id, title, artist, int(time.time())),
                )
            else:
                db.execute(
                    "DELETE FROM sound_youtube_likes WHERE key = ? OR video_id = ?",
                    (key, video_id),
                )


def sync_youtube_video_like(video_id: str, liked: bool) -> None:
    """Обновляет зеркало после лайка/анлайка по video_id из /api/music/rate."""
    _store_youtube_like(f"youtube:{video_id}", video_id, "", "", liked=liked)
    clear_cache()


def sync_youtube_likes(rows, *, complete: bool = False) -> int:
    """Обновляет локальное зеркало по списку лайков из YouTube Music.

    complete=True означает, что список полный: лайки, снятые на другом
    устройстве, удаляются из зеркала. При неполном списке только добавляем.
    """
    normalized: dict[str, tuple[str, str, str, str]] = {}
    for raw in rows or []:
        if not isinstance(raw, dict):
            continue
        track = _external_track(raw)
        if not track:
            continue
        video = _youtube_video_id(track)
        if not video:
            continue
        try:
            key = _key(track)
        except HTTPException:
            continue
        normalized[key] = (
            key,
            video,
            str(track.get("title") or "")[:512],
            str(track.get("artist") or "")[:512],
        )
    now = int(time.time())
    with closing(_db()) as db:
        with db:
            _ensure_sound_tables(db)
            if normalized:
                db.executemany(
                    """
                    INSERT INTO sound_youtube_likes (key, video_id, title, artist, updated_at)
                    VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT(key) DO UPDATE SET
                        video_id=excluded.video_id,
                        title=excluded.title,
                        artist=excluded.artist,
                        updated_at=excluded.updated_at
                    """,
                    [(*values, now) for values in normalized.values()],
                )
            if complete:
                existing = [
                    str(row["key"])
                    for row in db.execute("SELECT key FROM sound_youtube_likes").fetchall()
                ]
                for key in existing:
                    if key not in normalized:
                        db.execute("DELETE FROM sound_youtube_likes WHERE key = ?", (key,))
    return len(normalized)


def apply_library_ratings(entries: list) -> None:
    """Проставляет rating в записи библиотеки без сетевых запросов."""
    if not entries:
        return
    with closing(_db()) as db:
        with db:
            _ensure_sound_tables(db)
        local = {
            str(row["key"]): int(row["rating"])
            for row in db.execute("SELECT key, rating FROM sound_ratings").fetchall()
            if int(row["rating"]) in (-1, 0, 1)
        }
        liked = {
            str(row["key"]): str(row["video_id"])
            for row in db.execute("SELECT key, video_id FROM sound_youtube_likes").fetchall()
        }
    merged = _merge_youtube_likes(local, liked)
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        try:
            key = str(_mix().key(entry) or "")
        except Exception:
            key = ""
        entry["rating"] = int(merged.get(key, 0)) if key else 0


# ---------------------------------------------------------------------------
# Кэш внешних обогащений.  Ключ включает аккаунт; при смене аккаунта
# music.py вызывает clear_cache().
# ---------------------------------------------------------------------------


def clear_cache() -> None:
    with _cache_lock:
        _cache.clear()


def _cache_get(key: tuple):
    now = time.time()
    with _cache_lock:
        entry = _cache.get(key)
        if entry is None:
            return None
        expires, value = entry
        if expires <= now:
            _cache.pop(key, None)
            return None
        _cache.move_to_end(key)
        return copy.deepcopy(value)


def _cache_put(key: tuple, value, ttl: float) -> None:
    with _cache_lock:
        _cache[key] = (time.time() + ttl, copy.deepcopy(value))
        _cache.move_to_end(key)
        while len(_cache) > CACHE_MAX:
            _cache.popitem(last=False)


async def _cached(key: tuple, ttl: float, factory):
    cached = _cache_get(key)
    if cached is not None:
        return cached
    value = await factory()
    if value:
        _cache_put(key, value, ttl)
    return value


def _account_key() -> str:
    try:
        session = youtube_session.current() or {}
    except Exception:
        return "anon"
    account = session.get("account_id")
    if not isinstance(account, str) or not account:
        try:
            account = youtube_session.account_key(session.get("cookie") or "")
        except Exception:
            account = ""
    return ":".join(
        (
            account or "anon",
            str(session.get("data_sync_id") or ""),
            str(session.get("generation", 0)),
        )
    )


# ---------------------------------------------------------------------------
# Нормализация и построение пула треков.
# ---------------------------------------------------------------------------


def _get(obj, name: str, default=None):
    if isinstance(obj, dict):
        return obj.get(name, default)
    return getattr(obj, name, default)


def _safe_duration(value) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    value = float(value)
    if not math.isfinite(value) or value < 0:
        return None
    return value


def _canonical_source_url(value: str | None) -> str | None:
    """Пропускает только канонические YouTube/SoundCloud URL.

    Это нужно лишь для стабильного ключа (mix.key умеет вычислять его по URL);
    сеть по этому адресу не запрашивается.
    """
    if not isinstance(value, str) or not value or len(value) > 2048:
        return None
    video = _youtube_id_from_url(value)
    if video:
        return online.track_url("youtube", video)
    soundcloud_id = _soundcloud_id_from_url(value)
    if soundcloud_id:
        return online.track_url("soundcloud", soundcloud_id)
    page = _verified_soundcloud_url(value)
    if page:
        return page
    return None


def _safe_track_payload(track: Play) -> dict:
    """Метаданные для mix.key/listen_weight — без путей и произвольных URL."""
    return {
        "id": track.id,
        "title": track.title,
        "artist": track.artist or "",
        "duration": track.duration,
        "source": track.source,
        "source_id": track.source_id,
        "source_url": _canonical_source_url(track.source_url),
    }


def _key(track: dict) -> str:
    key = _mix().key(track)
    if not isinstance(key, str) or not key:
        raise HTTPException(422, "Некорректный трек")
    return key


def _youtube_id_from_url(value: str | None) -> str | None:
    if not isinstance(value, str) or len(value) > 2048:
        return None
    try:
        parts = urlsplit(value)
    except ValueError:
        return None
    if parts.scheme not in ("http", "https") or parts.username or parts.password:
        return None
    video = similar.youtube_video_id(value)
    return video if video and _YOUTUBE_ID.fullmatch(video) else None


def _verified_soundcloud_url(value: str | None) -> str | None:
    if not isinstance(value, str) or len(value) > 2048:
        return None
    if _CONTROL.search(value):
        return None
    try:
        parts = urlsplit(value)
    except ValueError:
        return None
    if parts.scheme != "https" or parts.username or parts.password or ":" in parts.netloc:
        return None
    host = (parts.hostname or "").lower()
    if host == "api.soundcloud.com" or host.startswith("api."):
        return None
    if host != "soundcloud.com" and not host.endswith(".soundcloud.com"):
        return None
    path = parts.path.rstrip("/")
    if not path.startswith("/") or path == "/" or ".." in path:
        return None
    if any(ch in path for ch in ' "\\<>{}|^`'):
        return None
    return f"https://{host}{path}"


def _soundcloud_id_from_url(value: str | None) -> str | None:
    if not isinstance(value, str):
        return None
    try:
        parts = urlsplit(value)
    except ValueError:
        return None
    host = (parts.hostname or "").lower()
    if host not in ("soundcloud.com", "www.soundcloud.com", "api.soundcloud.com"):
        return None
    match = re.search(r"/tracks/([0-9]{1,20})(?:/|$)", parts.path)
    if match:
        return match.group(1)
    return None


def _soundcloud_identity(value: str | None) -> str | None:
    """То же представление, что использует mix.key для локальных копий."""
    if not isinstance(value, str) or not value:
        return None
    try:
        parts = urlsplit(value)
    except ValueError:
        return None
    host = (parts.hostname or "").lower()
    if host.startswith("www."):
        host = host[4:]
    if "soundcloud.com" not in host:
        return None
    path = parts.path.rstrip("/").casefold()
    match = re.search(r"/tracks/([0-9]{1,20})(?:/|$)", path)
    if match:
        return match.group(1)
    identity = f"{host}{path}" if path else host
    return identity or None


def _external_track(track: dict | None, *, related: str | None = None) -> dict | None:
    if not isinstance(track, dict):
        return None
    title = str(track.get("title") or "").strip()[:512]
    if not title:
        return None
    source = str(track.get("source") or "").lower()
    source_id = str(track.get("source_id") or "")
    track_id = str(track.get("id") or "")
    source_url = ""
    if source == "youtube" or (not source and track_id.startswith("youtube:")):
        source = "youtube"
        if not source_id and track_id.startswith("youtube:"):
            source_id = track_id[len("youtube:"):]
        if not _YOUTUBE_ID.fullmatch(source_id):
            return None
        source_url = online.track_url("youtube", source_id)
        track_id = f"youtube:{source_id}"
    elif source == "soundcloud" or (not source and track_id.startswith("soundcloud:")):
        source = "soundcloud"
        if not source_id and track_id.startswith("soundcloud:"):
            source_id = track_id[len("soundcloud:"):]
        if not _SOUNDCLOUD_ID.fullmatch(source_id):
            return None
        page = _verified_soundcloud_url(track.get("source_url"))
        source_url = page or online.track_url("soundcloud", source_id)
        track_id = f"soundcloud:{source_id}"
    else:
        return None
    thumbnail, thumbnails = thumbnail_fields(track)
    result = {
        "id": track_id,
        "title": title,
        "artist": str(track.get("artist") or "")[:512],
        "duration": _safe_duration(track.get("duration")),
        "relative_path": None,
        "source": source,
        "source_id": source_id,
        "source_url": source_url,
    }
    if thumbnail:
        result["thumbnail"] = thumbnail
    if len(thumbnails) > 1:
        result["thumbnails"] = thumbnails
    if related:
        result["related"] = [related]
    return result


def _library_track(item, source) -> dict:
    relative_path = str(_get(item, "relative_path", "") or "")
    library_id = str(_get(item, "id", "") or relative_path)
    source_url = str(_get(source, "source_url", "") or "") if source is not None else ""
    platform = str(_get(source, "platform", "") or "").lower() if source is not None else ""
    youtube_id = _youtube_id_from_url(source_url)
    soundcloud_id = _soundcloud_id_from_url(source_url)
    provider = similar.provider_for(source_url, platform)
    if youtube_id:
        source, source_id = "youtube", youtube_id
        source_url = online.track_url("youtube", youtube_id)
    elif provider == "soundcloud" and (soundcloud_id or _verified_soundcloud_url(source_url)):
        source = "soundcloud"
        if soundcloud_id:
            source_id = soundcloud_id
            source_url = online.track_url("soundcloud", soundcloud_id)
        else:
            page = _verified_soundcloud_url(source_url)
            source_id = _soundcloud_identity(page) or library_id
            source_url = page or ""
    else:
        source, source_id, source_url = "local", library_id, ""
    if source_url and not re.match(r"^https?://", source_url):
        source_url = ""
    return {
        "id": library_id,
        "title": str(_get(item, "title", "") or ""),
        "artist": str(_get(item, "artist", "") or ""),
        "duration": _safe_duration(_get(item, "duration")),
        "relative_path": relative_path,
        "source": source,
        "source_id": source_id,
        "source_url": source_url,
    }


def _history_track(row: dict) -> dict | None:
    """Пути из истории игнорируются, для SoundCloud сохраняем проверенную страницу."""
    track_id = str(row.get("id") or "")
    source = str(row.get("source") or "").lower()
    source_id = str(row.get("source_id") or "")
    if not source and ":" in track_id:
        prefix, _, rest = track_id.partition(":")
        if prefix in ("youtube", "soundcloud"):
            source, source_id = prefix, rest
    candidate = {
        "id": track_id,
        "title": str(row.get("title") or ""),
        "artist": str(row.get("artist") or ""),
        "duration": row.get("duration"),
        "source": source,
        "source_id": source_id,
        "source_url": _verified_soundcloud_url(row.get("source_url")) if source == "soundcloud" else "",
        "thumbnail": row.get("thumbnail"),
    }
    return _external_track(candidate)


def _merge_into(candidates: dict[str, dict], key: str, track: dict, *, flags: dict | None = None) -> None:
    existing = candidates.get(key)
    if existing is None:
        row = dict(track)
        if flags:
            for name, value in flags.items():
                if value:
                    row[name] = value
        candidates[key] = row
        return
    if track.get("related"):
        related = list(existing.get("related") or [])
        for item in track["related"]:
            if item not in related:
                related.append(item)
        if related:
            existing["related"] = related
    if flags:
        for name, value in flags.items():
            if not value:
                continue
            if name == "related":
                related = list(existing.get("related") or [])
                for item in value:
                    if item not in related:
                        related.append(item)
                if related:
                    existing["related"] = related
            else:
                existing[name] = bool(existing.get(name)) or bool(value)


def _add_track(candidates: dict[str, dict], track: dict, *, flags: dict | None = None) -> str | None:
    try:
        key = _key(track)
    except HTTPException:
        return None
    _merge_into(candidates, key, track, flags=flags)
    return key


def _artist_names(artist: str) -> set[str]:
    if not artist:
        return set()
    names = {text_match.normalize(part) for part in _COLLAB_SPLIT.split(artist)}
    full = text_match.normalize(artist)
    if full:
        names.add(full)
    return {name for name in names if name}


def _artist_group(artist: str) -> str:
    if not artist:
        return ""
    for part in _COLLAB_SPLIT.split(artist):
        normalized = text_match.normalize(part)
        if normalized:
            return normalized
    return text_match.normalize(artist)


def _artist_followed(artist: str, followed: set[str]) -> bool:
    if not followed or not artist:
        return False
    return bool(_artist_names(artist) & followed)


# ---------------------------------------------------------------------------
# Локальные данные (без сети).
# ---------------------------------------------------------------------------


async def _db_snapshot():
    sources = {}
    playlists: set[str] = set()
    try:
        async with SessionLocal() as session:
            try:
                sources = await sources_by_relative(session)
            except Exception:
                sources = {}
            try:
                rows = await session.execute(select(PlaylistTrack.relative_path).distinct())
                playlists = {str(row[0]) for row in rows.all() if row and row[0]}
            except Exception:
                playlists = set()
    except Exception:
        pass
    return sources, playlists


def _legacy_history() -> list[dict]:
    try:
        from app.api import music

        rows = music.history()
        return rows if isinstance(rows, list) else []
    except Exception:
        return []


def _merge_events(mixmod, legacy: list[dict], sound_events: list[dict]) -> list[dict]:
    events: list[dict] = []
    sound_signatures = [(event["key"], event["at"]) for event in sound_events]
    for row in legacy:
        if not isinstance(row, dict):
            continue
        try:
            key = str(mixmod.key(row))
        except Exception:
            continue
        try:
            at = int(row.get("at") or 0)
        except (TypeError, ValueError):
            continue
        # Одна и та же прослушка могла попасть и в старую историю, и в
        # sound_events. Не удваиваем такой сигнал.
        if any(key == other_key and abs(at - other_at) <= 5 for other_key, other_at in sound_signatures):
            continue
        duration = _safe_duration(row.get("duration")) or 0.0
        played = duration
        try:
            weight = int(mixmod.listen_weight(played, duration, False, False))
        except Exception:
            weight = 0
        events.append(
            {
                "key": key,
                "artist": str(row.get("artist") or ""),
                "at": at,
                "weight": weight,
                "played": played,
                "session": "",
            }
        )
    events.extend(dict(event) for event in sound_events)
    events.sort(key=lambda event: event["at"], reverse=True)
    return events


# ---------------------------------------------------------------------------
# Сетевое обогащение (только при discover=True и не local_only).
# ---------------------------------------------------------------------------


def _youtube_video_id(track: dict) -> str | None:
    source = str(track.get("source") or "").lower()
    source_id = str(track.get("source_id") or "")
    if source == "youtube" and _YOUTUBE_ID.fullmatch(source_id):
        return source_id
    video = _youtube_id_from_url(track.get("source_url"))
    if video:
        return video
    track_id = str(track.get("id") or "")
    if track_id.startswith("youtube:"):
        candidate = track_id[len("youtube:"):]
        if _YOUTUBE_ID.fullmatch(candidate):
            return candidate
    return None


def _pick_seeds(
    candidates: dict[str, dict],
    payload: NextRequest,
    events: list[dict],
    local_keys: list[str],
    *,
    liked=(),
    hidden=(),
) -> list[tuple[str, str, str]]:
    excluded = set(payload.exclude) | set(hidden)
    # Events are newest first. A recent skip overrides an older completed play.
    latest = {}
    for event in events:
        if event.get("key"):
            latest.setdefault(event["key"], event)
    excluded.update(k for k, e in latest.items() if e["weight"] < 0)
    finished = [k for k, e in latest.items() if e["weight"] >= 3]
    positive = [k for k, e in latest.items() if e["weight"] > 0]
    order = [payload.seed, *reversed(payload.previous), *finished, *liked, *positive, *local_keys]
    available = {}
    for key in dict.fromkeys(order):
        if not key or key in excluded:
            continue
        track = candidates.get(key, {})
        if track.get("hidden"):
            continue
        artist = track.get("artist") or latest.get(key, {}).get("artist") or ""
        video = _youtube_video_id(track) or _youtube_video_id({"id": key})
        page = _verified_soundcloud_url(track.get("source_url"))
        if not page and key.startswith("soundcloud:"):
            page = _verified_soundcloud_url("https://" + key.removeprefix("soundcloud:"))
        if video or page:
            marker = ("radio", video) if video else ("sc", page)
            available.setdefault(marker, (key, _artist_group(artist)))

    selected = []
    used_artists, used_kinds = set(), set()
    while available and len(selected) < MAX_NETWORK_SEEDS:
        def priority(marker):
            artist = available[marker][1]
            return artist in used_artists, marker[0] in used_kinds

        kind, value = min(available, key=priority)
        key, artist = available.pop((kind, value))
        selected.append((key, kind, value))
        if artist:
            used_artists.add(artist)
        used_kinds.add(kind)
    return selected


async def _fetch_youtube_library(account: str):
    if not await asyncio.to_thread(web_library.available):
        return {}

    async def factory():
        try:
            interval = int(time.time() // 3600)
            data = await asyncio.to_thread(web_library.library, interval)
        except Exception:
            return {}
        if not isinstance(data, dict) or not data.get("connected"):
            return {}
        likes = [item for item in data.get("likes") or [] if isinstance(item, dict)][:200]
        playlist_tracks: list[dict] = []
        playlists = [
            item
            for item in data.get("playlists") or []
            if isinstance(item, dict) and item.get("browse") and item.get("kind") == "saved"
        ]
        for playlist in playlists[:1]:
            try:
                rows = await asyncio.to_thread(web_library.saved, str(playlist["browse"]))
            except Exception:
                continue
            if isinstance(rows, list):
                playlist_tracks.extend(item for item in rows if isinstance(item, dict))
                break
        return {"likes": likes, "playlist_tracks": playlist_tracks[:200]}

    return await _cached(("ytlib", account), LIBRARY_CACHE_TTL, factory)


async def _fetch_subscriptions(account: str):
    async def factory():
        try:
            cards = await asyncio.to_thread(artists.get_subscriptions)
        except Exception:
            return {}
        if not isinstance(cards, list):
            return {}
        names = []
        for card in cards:
            if isinstance(card, dict) and isinstance(card.get("title"), str) and card["title"]:
                names.append(card["title"])
        return {"names": names[:200]} if names else {}

    return await _cached(("subscriptions", account), SUBSCRIPTIONS_CACHE_TTL, factory)


async def _fetch_radio(account: str, video_id: str):
    async def factory():
        from app.api import music

        try:
            interval = int(time.time() // 21600)
            rows = await asyncio.to_thread(music.catalogue, "radio", video_id, interval)
        except Exception:
            return []
        return rows if isinstance(rows, list) else []

    return await _cached(("radio", account, video_id), RADIO_CACHE_TTL, factory)


async def _fetch_soundcloud(account: str, url: str):
    async def factory():
        try:
            rows = await asyncio.to_thread(similar.soundcloud_related, url, 20)
        except Exception:
            return []
        return rows if isinstance(rows, list) else []

    return await _cached(("soundcloud", account, url), RADIO_CACHE_TTL, factory)


async def _fetch_charts(account: str):
    async def factory():
        from app.api import music

        try:
            interval = int(time.time() // 21600)
            rows = await asyncio.to_thread(music.catalogue, "charts", "", interval)
        except Exception:
            return []
        return rows if isinstance(rows, list) else []

    return await _cached(("charts", account), CHART_CACHE_TTL, factory)


async def _safe(coro):
    try:
        return await coro
    except asyncio.CancelledError:
        raise
    except Exception:
        return None


async def _network_enrich(seeds: list[tuple[str, str, str]], account: str):
    loop = asyncio.get_running_loop()
    deadline = loop.time() + NETWORK_BUDGET
    unique_seeds: list[tuple[str, str, str]] = []
    seen_seeds: set[tuple[str, str]] = set()
    for seed_key, kind, value in seeds or ():
        marker = (kind, value)
        if not value or marker in seen_seeds:
            continue
        seen_seeds.add(marker)
        unique_seeds.append((seed_key, kind, value))
        if len(unique_seeds) >= MAX_NETWORK_SEEDS:
            break
    seeds = unique_seeds
    result = {
        "tracks": [],
        "likes": [],
        "playlist_tracks": [],
        "followed": set(),
    }

    async def run_tasks(specs):
        entries = [
            (asyncio.create_task(_safe(coro)), meta)
            for coro, meta in specs
        ]
        remaining = deadline - loop.time()
        if remaining <= 0:
            tasks = [task for task, _ in entries]
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            return []
        done, pending = await asyncio.wait(
            [task for task, _ in entries], timeout=remaining
        )
        for task in pending:
            task.cancel()
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)
        return [
            (meta, task.result())
            for task, meta in entries
            if task in done and not task.cancelled()
        ]

    specs = [
        (_fetch_youtube_library(account), ("ytlib",)),
        (_fetch_subscriptions(account), ("subs",)),
    ]
    for seed_key, kind, value in seeds:
        if kind == "radio":
            specs.append((_fetch_radio(account, value), ("radio", seed_key)))
        elif kind == "sc":
            specs.append((_fetch_soundcloud(account, value), ("sc", seed_key)))

    seed_results = 0
    for meta, value in await run_tasks(specs):
        if not value:
            continue
        kind = meta[0]
        if kind == "ytlib" and isinstance(value, dict):
            result["likes"].extend(value.get("likes") or [])
            result["playlist_tracks"].extend(value.get("playlist_tracks") or [])
        elif kind == "subs" and isinstance(value, dict):
            for name in value.get("names") or []:
                normalized = text_match.normalize(name)
                if normalized:
                    result["followed"].add(normalized)
        elif kind in ("radio", "sc") and isinstance(value, list):
            seed_key = meta[1]
            for row in value:
                track = _external_track(row, related=seed_key)
                if track:
                    result["tracks"].append(track)
                    seed_results += 1

    if seed_results == 0 and deadline - loop.time() > 0:
        for meta, value in await run_tasks([(_fetch_charts(account), ("charts",))]):
            if meta[0] == "charts" and isinstance(value, list):
                for row in value:
                    track = _external_track(row)
                    if track:
                        result["tracks"].append(track)
    if result["likes"]:
        try:
            await asyncio.to_thread(sync_youtube_likes, list(result["likes"]), complete=False)
        except Exception:
            pass
    return result


# ---------------------------------------------------------------------------
# HTTP API.
# ---------------------------------------------------------------------------


@router.post("/next")
async def next_tracks(payload: NextRequest):
    mixmod = _mix()
    account = _account_key()

    # Локальный снимок: все SQLite-соединения закрываются до любой сети.
    library = await asyncio.to_thread(scan_library, False)
    sources, playlist_paths = await _db_snapshot()
    legacy_history = await asyncio.to_thread(_legacy_history)
    sound_events, ratings, hidden = await asyncio.to_thread(_read_sound_tables)
    youtube_likes = await asyncio.to_thread(_youtube_likes_map)
    ratings = _merge_youtube_likes(ratings, youtube_likes)
    events = _merge_events(mixmod, legacy_history, sound_events)

    candidates: dict[str, dict] = {}
    local_keys: list[str] = []
    local_key_set: set[str] = set()
    for item in library:
        relative_path = str(_get(item, "relative_path", "") or "")
        source = sources.get(relative_path) if isinstance(sources, dict) else None
        track = _library_track(item, source)
        flags = {}
        if relative_path in playlist_paths:
            flags["playlist"] = True
        key = _add_track(candidates, track, flags=flags)
        if key:
            local_key_set.add(key)
            if key not in local_keys:
                local_keys.append(key)

    for row in legacy_history:
        if not isinstance(row, dict):
            continue
        track = _history_track(row)
        if track is not None:
            _add_track(candidates, track)

    hidden_keys = {row["key"] for row in hidden}
    hidden_keys.update(key for key, value in ratings.items() if value < 0)
    liked_keys = [key for key, value in ratings.items() if value > 0]
    if payload.discover and not payload.local_only:
        # A track liked from the menu may never have entered playback history.
        if any(key not in candidates for key in liked_keys):
            for row in await asyncio.to_thread(_liked_rating_rows):
                if row["key"] not in candidates:
                    track = _external_track({**row, "id": row["key"]})
                    if track:
                        _add_track(candidates, track)
        seeds = _pick_seeds(
            candidates, payload, events, local_keys,
            liked=liked_keys, hidden=hidden_keys,
        )
        network = await _network_enrich(seeds, account)
        avoid = hidden_keys | set(payload.exclude)

        def add_network(track: dict, flags: dict | None = None) -> None:
            try:
                key = _key(track)
            except HTTPException:
                return
            if key and key not in avoid:
                _merge_into(candidates, key, track, flags=flags)

        for track in network["tracks"]:
            add_network(track)
        for raw in network["likes"]:
            normalized = _external_track(raw)
            if normalized:
                add_network(normalized, {"liked": True})
        for raw in network["playlist_tracks"]:
            normalized = _external_track(raw)
            if normalized:
                add_network(normalized, {"playlist": True})
        followed = network["followed"]
    else:
        followed = set()

    # Локальные оценки/лайки, скрытые треки, подписки.
    for key, rating in ratings.items():
        track = candidates.get(key)
        if rating == 1:
            if track is not None:
                track["liked"] = True
            else:
                # Оценённый трек мог отсутствовать в библиотеке.
                continue
        elif rating == -1:
            hidden_keys.add(key)
    if followed:
        for track in candidates.values():
            if _artist_followed(str(track.get("artist") or ""), followed):
                track["followed"] = True

    if payload.local_only:
        candidates = {
            key: track
            for key, track in candidates.items()
            if key in local_key_set and track.get("relative_path")
        }

    exclude: list[str] = []
    seen_exclude: set[str] = set()
    for key in list(payload.exclude) + sorted(hidden_keys):
        if key and key not in seen_exclude:
            seen_exclude.add(key)
            exclude.append(key)

    tracks = list(candidates.values())
    ranked = mixmod.rank(
        tracks,
        events,
        dict(ratings),
        mode=payload.mode,
        previous=tuple(payload.previous),
        seed=payload.seed,
        exclude=tuple(exclude),
        offset=payload.offset,
        count=RESULT_COUNT,
    )
    output = []
    for item in ranked or []:
        if not isinstance(item, dict):
            continue
        row = dict(item)
        try:
            key = str(row.get("key") or mixmod.key(row))
        except Exception:
            continue
        row["key"] = key
        row["reason"] = str(row.get("reason") or "")
        row["rating"] = int(ratings.get(key, 0))
        output.append(row)
    return {"tracks": output, "hidden": hidden}


@router.post("/event")
def record_event(payload: SoundEvent):
    mixmod = _mix()
    track = payload.track
    key = _key(_safe_track_payload(track))
    duration = _safe_duration(track.duration) or 0.0
    weight = int(
        mixmod.listen_weight(
            float(payload.played), duration, bool(payload.skipped), bool(payload.repeat)
        )
    )
    _store_event(
        play_id=payload.play_id,
        key=key,
        artist=(track.artist or "")[:512],
        title=track.title[:512],
        at=int(time.time()),
        weight=weight,
        played=float(payload.played),
        skipped=bool(payload.skipped),
        repeat=bool(payload.repeat),
        session=payload.session,
    )
    return {"key": key, "weight": weight}


@router.post("/rate")
def rate_track(payload: RateRequest):
    mixmod = _mix()
    track = payload.track
    safe = _safe_track_payload(track)
    key = _key(safe)
    rating = int(payload.rating)
    video_id = _youtube_video_id(safe)
    title = track.title[:512]
    artist = (track.artist or "")[:512]
    metadata = (
        _rating_metadata({**safe, "thumbnail": track.thumbnail})
        if rating == 1
        else {}
    )

    linked = False
    if video_id and rating in (0, 1):
        try:
            session = youtube_session.current()
        except Exception:
            session = None
        if session:
            try:
                artists.set_liked(video_id, rating == 1)
                linked = True
            except HTTPException:
                raise
            except Exception as error:
                raise HTTPException(502, "Не удалось изменить оценку трека") from error

    if linked:
        # Лайк теперь живёт в YouTube Music и в локальном зеркале.
        _store_rating(key, 0, title, artist)
        _store_youtube_like(key, video_id, title, artist, liked=rating == 1)
        clear_cache()
        return {"key": key, "rating": rating}

    _store_rating(key, rating, title, artist, **metadata)
    return {"key": key, "rating": rating}


@router.get("/likes")
async def liked_tracks():
    return {"tracks": await _liked_tracks()}


def _liked_rating_rows() -> list[dict]:
    with closing(_db()) as db:
        with db:
            _ensure_sound_tables(db)
        rows = db.execute(
            """
            SELECT key, title, artist, thumbnail, duration, source_url,
                   source, source_id
            FROM sound_ratings
            WHERE rating = 1
            ORDER BY updated_at DESC, rowid DESC
            """
        ).fetchall()
        result = []
        for row in rows:
            source = str(row["source"] or "").lower()
            source_id = str(row["source_id"] or "")
            if not (
                (source == "soundcloud" and _SOUNDCLOUD_ID.fullmatch(source_id))
                or (source == "youtube" and _YOUTUBE_ID.fullmatch(source_id))
            ):
                source, source_id = "", ""
            result.append(
                {
                    "key": str(row["key"]),
                    "title": str(row["title"]),
                    "artist": str(row["artist"]),
                    "thumbnail": https_url(row["thumbnail"]),
                    "duration": _safe_duration(row["duration"]),
                    "source_url": _canonical_source_url(row["source_url"]) or "",
                    "source": source,
                    "source_id": source_id,
                }
            )
        return result


def _history_like_metadata() -> dict[str, dict]:
    out: dict[str, dict] = {}
    for row in _legacy_history():
        if not isinstance(row, dict):
            continue
        track = _history_track(row)
        if track is None:
            continue
        try:
            key = _key(track)
        except HTTPException:
            continue
        meta = {
            "thumbnail": https_url(track.get("thumbnail")),
            "duration": _safe_duration(track.get("duration")),
            "source_url": _canonical_source_url(track.get("source_url")) or "",
        }
        for name in (key, str(track.get("id") or "")):
            if name and name not in out:
                out[name] = meta
    return out


def _merge_like_metadata(base: dict, extra: dict | None) -> None:
    if not extra:
        return
    if not base.get("thumbnail") and extra.get("thumbnail"):
        base["thumbnail"] = extra["thumbnail"]
    if base.get("duration") is None and extra.get("duration") is not None:
        base["duration"] = extra["duration"]
    if not base.get("source_url") and extra.get("source_url"):
        base["source_url"] = extra["source_url"]


async def _liked_tracks() -> list[dict]:
    rows = await asyncio.to_thread(_liked_rating_rows)
    if not rows:
        return []
    library = await asyncio.to_thread(scan_library, False)
    sources, _ = await _db_snapshot()
    library_by_key: dict[str, dict] = {}
    for item in library:
        relative_path = str(_get(item, "relative_path", "") or "")
        source = sources.get(relative_path) if isinstance(sources, dict) else None
        track = _library_track(item, source)
        try:
            key = _key(track)
        except HTTPException:
            continue
        if key and key not in library_by_key:
            library_by_key[key] = track

    history = await asyncio.to_thread(_history_like_metadata)
    tracks: list[dict] = []
    for row in rows:
        key = row["key"]
        meta = {
            "thumbnail": row["thumbnail"],
            "duration": row["duration"],
            "source_url": row["source_url"],
        }
        _merge_like_metadata(meta, history.get(key))

        if key in library_by_key:
            track = dict(library_by_key[key])
            if not track.get("duration") and meta["duration"] is not None:
                track["duration"] = meta["duration"]
            if not track.get("thumbnail") and meta["thumbnail"]:
                track["thumbnail"] = meta["thumbnail"]
            if not track.get("source_url") and meta["source_url"]:
                track["source_url"] = meta["source_url"]
        else:
            if row["source"] and row["source_id"]:
                source, source_id = row["source"], row["source_id"]
            elif key.startswith("soundcloud:"):
                source, source_id = "soundcloud", key[len("soundcloud:"):]
            elif key.startswith("youtube:"):
                source, source_id = "youtube", key[len("youtube:"):]
            elif meta["source_url"]:
                soundcloud_id = _soundcloud_id_from_url(meta["source_url"])
                youtube_id = _youtube_id_from_url(meta["source_url"])
                source, source_id = (
                    ("soundcloud", soundcloud_id)
                    if soundcloud_id
                    else ("youtube", youtube_id or "")
                )
            else:
                continue
            track = _external_track(
                {
                    "id": key,
                    "title": row["title"],
                    "artist": row["artist"],
                    "source": source,
                    "source_id": source_id,
                    "duration": meta["duration"],
                    "thumbnail": meta["thumbnail"],
                    "source_url": meta["source_url"],
                }
            )
            if track is None:
                continue

        track["key"] = key
        track["rating"] = 1
        track["liked"] = True
        tracks.append(track)
    return tracks


@router.post("/unhide")
def unhide_track(payload: UnhideRequest):
    _unhide(payload.key)
    return {"key": payload.key, "hidden": False}


@router.get("/hidden")
def hidden_tracks():
    return _hidden_rows()
