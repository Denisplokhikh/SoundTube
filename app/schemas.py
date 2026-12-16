from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.config import AUDIO_FORMATS


class ImportRequest(BaseModel):
    url: str = Field(min_length=4, max_length=2048)
    audio_format: str | None = None

    @field_validator("url")
    @classmethod
    def _validate_url(cls, value: str) -> str:
        value = value.strip()
        if not value.startswith(("http://", "https://")):
            value = f"https://{value}"
        return value

    @field_validator("audio_format")
    @classmethod
    def _validate_format(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = value.lower().strip()
        if value not in AUDIO_FORMATS:
            raise ValueError(f"audio_format must be one of {AUDIO_FORMATS}")
        return value


class TrackOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    position: int
    title: str
    artist: str | None = None
    album: str | None = None
    duration: float | None = None
    status: str
    error: str | None = None
    file_path: str | None = None
    source_url: str


class JobSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    url: str
    platform: str
    kind: str
    title: str
    thumbnail: str | None = None
    audio_format: str
    status: str
    total: int
    completed: int
    failed: int
    error: str | None = None
    created_at: datetime
    updated_at: datetime


class JobOut(JobSummary):
    tracks: list[TrackOut] = Field(default_factory=list)


class LibraryEntry(BaseModel):
    source_url: str | None = None
    rating: int = 0
    model_config = ConfigDict(from_attributes=True)

    id: str
    relative_path: str
    title: str
    artist: str
    album: str | None = None
    duration: float | None = None
    size: int
    modified: datetime
    extension: str


class LibraryResponse(BaseModel):
    root: str
    total: int
    total_size: int
    entries: list[LibraryEntry]


class SimilarTrack(BaseModel):
    title: str
    artist: str
    match: float = 0
    in_library: bool = False
    path: str | None = None
    track: dict | None = None


SimilarOnlineStatus = Literal["complete", "pending", "timeout", "failed"]


class SimilarResponse(BaseModel):
    title: str
    artist: str
    items: list[SimilarTrack]
    online_status: SimilarOnlineStatus = "complete"


class PlaylistSummary(BaseModel):
    id: str
    name: str
    track_count: int
    cover_path: str | None = None


class PlaylistDetail(PlaylistSummary):
    entries: list[LibraryEntry] = Field(default_factory=list)
    missing: int = 0


class PlaylistCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)

    @field_validator("name")
    @classmethod
    def _clean_name(cls, value: str) -> str:
        value = " ".join(value.split())
        if not value:
            raise ValueError("Название не может быть пустым")
        return value


class PlaylistRename(PlaylistCreate):
    pass


class PlaylistAddTracks(BaseModel):
    paths: list[str] = Field(min_length=1, max_length=2000)


class SettingsOut(BaseModel):
    music_dir: str
    data_dir: str
    audio_format: str
    is_default_music_dir: bool


class SettingsUpdate(BaseModel):
    # None — сбросить папку на значение из окружения/умолчания.
    music_dir: str | None = Field(default=None, max_length=1024)


class AuthLogin(BaseModel):
    pin: str = Field(min_length=1, max_length=64)


class AuthStatus(BaseModel):
    authenticated: bool
    local: bool
    pin_required: bool
    lan_enabled: bool
    url: str | None = None


class LanInfo(BaseModel):
    enabled: bool
    host: str
    port: int
    url: str | None = None
    pin: str | None = None
    candidates: list[str] = Field(default_factory=list)


class SyncTrack(BaseModel):
    url: str = Field(min_length=1, max_length=2048)
    title: str | None = Field(default=None, max_length=1024)
    artist: str | None = Field(default=None, max_length=1024)
    platform: str | None = Field(default=None, max_length=32)
    relative_path: str | None = Field(default=None, max_length=2048)


class SyncImportPlaylist(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    tracks: list[str] = Field(default_factory=list, max_length=5000)


class SyncImportRequest(BaseModel):
    version: int | None = None
    exportedAt: str | None = Field(default=None, max_length=64)
    tracks: list[SyncTrack] = Field(default_factory=list, max_length=10000)
    playlists: list[SyncImportPlaylist] = Field(default_factory=list, max_length=500)


class SyncImportResponse(BaseModel):
    playlists_created: int = 0
    playlists_updated: int = 0
    tracks_added: int = 0
    tracks_skipped: int = 0
    sources_updated: int = 0
    # Одна задача «Импорт библиотеки» на все отсутствующие треки.
    download_jobs_created: int = 0
    tracks_queued: int = 0
    job_id: str | None = None


class LyricLineOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    time: float
    text: str


class LyricsResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    path: str
    found: bool
    synced: bool = False
    instrumental: bool = False
    source: str | None = None
    plain: str | None = None
    lrc: str | None = None
    lines: list[LyricLineOut] = Field(default_factory=list)
