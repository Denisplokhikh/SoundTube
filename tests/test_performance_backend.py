from __future__ import annotations

import io
import os
import time

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from app.api import routes
from app.config import settings
from app.core import artwork, library, lyrics, online
from app.core.artwork import _CoverCache


def _image_bytes(size, fmt="PNG"):
    image = Image.new("RGB", size, (30, 90, 160))
    buffer = io.BytesIO()
    image.save(buffer, format=fmt)
    return buffer.getvalue()


def test_cover_size_normalization_is_backward_compatible():
    assert artwork.normalize_cover_size(None) == 512
    assert artwork.normalize_cover_size(1) == 96
    assert artwork.normalize_cover_size(96) == 96
    assert artwork.normalize_cover_size(100) == 128
    assert artwork.normalize_cover_size(128) == 128
    assert artwork.normalize_cover_size(256) == 320
    assert artwork.normalize_cover_size(512) == 512
    assert artwork.normalize_cover_size(999) == 512
    assert artwork.normalize_cover_size("bad") == 512


def test_extract_cover_produces_sized_variant_and_reuses_caches(tmp_path, monkeypatch):
    track = tmp_path / "track.mp3"
    track.write_bytes(b"audio")
    prepared = artwork._prepare(_image_bytes((1024, 512)))
    assert prepared is not None
    calls = []

    def fake_extract(path):
        calls.append(path)
        return prepared

    monkeypatch.setattr(artwork, "_extract", fake_extract)
    monkeypatch.setattr(artwork, "_cache", _CoverCache(max_bytes=10_000_000, max_entries=20))
    monkeypatch.setattr(artwork, "_variant_cache", _CoverCache(max_bytes=10_000_000, max_entries=20))

    full = artwork.extract_cover(track)
    small = artwork.extract_cover(track, 96)
    assert full == prepared
    assert small and small != full
    with Image.open(io.BytesIO(small)) as image:
        assert max(image.size) <= 96

    assert artwork.extract_cover(track, 96) == small
    assert len(calls) == 1

    stat = track.stat()
    os.utime(track, (stat.st_atime, stat.st_mtime + 10))
    assert artwork.extract_cover(track, 96) is not None
    assert len(calls) == 2
    variants = artwork.extract_cover(track, 128)
    with Image.open(io.BytesIO(variants)) as image:
        assert max(image.size) <= 128


def test_artwork_route_accepts_size_and_keeps_default(monkeypatch):
    png = _image_bytes((10, 10))
    webp = _image_bytes((6, 6), fmt="WEBP")
    calls = []

    def fake_extract(_file, size=512):
        calls.append(size)
        return png if size == 512 else webp

    monkeypatch.setattr(routes, "extract_cover", fake_extract)
    monkeypatch.setattr(routes, "resolve_track_path", lambda _path: object())
    app = FastAPI()
    app.include_router(routes.router)
    client = TestClient(app)

    default = client.get("/api/artwork?path=track.mp3")
    assert default.status_code == 200
    assert calls == [512]
    small = client.get("/api/artwork?path=track.mp3&size=96")
    assert small.status_code == 200
    assert calls == [512, 96]
    assert small.headers["etag"] != default.headers["etag"]

    cached = client.get("/api/artwork?path=track.mp3&size=96", headers={"If-None-Match": small.headers["etag"]})
    assert cached.status_code == 304


def test_maintenance_trim_drops_runtime_caches(monkeypatch):
    calls = []
    monkeypatch.setattr(routes.lan_auth, "is_local_request", lambda _request: True)
    monkeypatch.setattr(routes, "trim_cover_caches", lambda: calls.append("covers"))
    monkeypatch.setattr(routes.online, "trim_caches", lambda: calls.append("online"))
    monkeypatch.setattr(routes, "clear_lyrics_cache", lambda: calls.append("lyrics"))
    monkeypatch.setattr(routes, "release_unused_memory", lambda: calls.append("memory"))
    app = FastAPI()
    app.include_router(routes.router)
    response = TestClient(app).post("/api/maintenance/trim")
    assert response.status_code == 200
    assert response.json() == {"ok": True}
    assert set(calls) == {"covers", "online", "lyrics", "memory"}


def test_cover_cache_limits_are_bounded_for_idle_memory():
    assert artwork.MAX_CACHE_BYTES <= 16 * 1024 * 1024
    assert artwork.MAX_VARIANT_CACHE_BYTES <= 8 * 1024 * 1024
    assert artwork.MAX_CACHE_ENTRIES <= 400
    assert artwork.MAX_VARIANT_CACHE_ENTRIES <= 1200


def test_release_unused_memory_trims_working_set_on_windows(monkeypatch):
    from app.core import memory

    monkeypatch.setattr(memory.os, "name", "nt")
    monkeypatch.setattr(memory, "_empty_working_set_windows", lambda: True)
    result = memory.release_unused_memory()
    assert result["trimmed"] is True
    assert isinstance(result["collected"], int)


def test_release_unused_memory_trims_heap_on_linux(monkeypatch):
    from app.core import memory

    monkeypatch.setattr(memory.os, "name", "posix")
    monkeypatch.setattr(memory.sys, "platform", "linux")
    monkeypatch.setattr(memory, "_malloc_trim_linux", lambda: True)
    result = memory.release_unused_memory()
    assert result == {"collected": result["collected"], "trimmed": True}


def test_scan_library_reuses_metadata_for_unchanged_files(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "music_dir", tmp_path)
    monkeypatch.setattr(library, "_cache", None)
    library._meta_cache.clear()
    track = tmp_path / "Artist" / "Album" / "Artist - Song.mp3"
    track.parent.mkdir(parents=True)
    track.write_bytes(b"audio")
    calls = []

    def fake_read_tags(path):
        calls.append(path)
        return ("Song", "Artist", "Album", 120.0)

    monkeypatch.setattr(library, "_read_tags", fake_read_tags)
    try:
        assert len(library.scan_library(force=True)) == 1
        assert len(calls) == 1
        assert len(library.scan_library(force=True)) == 1
        assert len(calls) == 1, "unchanged file metadata must come from cache"
        stat = track.stat()
        os.utime(track, (stat.st_atime, stat.st_mtime + 5))
        assert len(library.scan_library(force=True)) == 1
        assert len(calls) == 2, "changed mtime must refresh metadata"
    finally:
        library._meta_cache.clear()
        library._cache = None


def test_lyrics_miss_cache_is_bounded_lru():
    lyrics.clear_lyrics_cache()
    try:
        for index in range(lyrics.MISS_CACHE_LIMIT + 40):
            lyrics._remember_miss(f"track-{index}", False)
        assert len(lyrics._miss_cache) == lyrics.MISS_CACHE_LIMIT
        last = f"track-{lyrics.MISS_CACHE_LIMIT + 39}"
        assert "track-0" not in lyrics._miss_cache
        assert last in lyrics._miss_cache
        lyrics._remember_miss(last, True)
        assert lyrics._miss_cache[last][1] is True
        assert next(iter(lyrics._miss_cache)) != last
    finally:
        lyrics.clear_lyrics_cache()


def test_online_trim_removes_expired_streams_and_seek_blocks():
    online._streams.clear()
    online._failures.clear()
    online._blocks.clear()
    now = time.monotonic()
    try:
        online._streams[("youtube", "old")] = (now - 1, {"url": "old"})
        online._streams[("youtube", "live")] = (now + 60, {"url": "live"})
        online._failures["expired"] = (now - 1, "network")
        online._failures["active"] = (now + 20, "login")
        online._blocks[("old", 0, 1)] = ({}, b"x" * 1024)

        online.trim_caches()

        assert ("youtube", "old") not in online._streams
        assert online._streams[("youtube", "live")][1]["url"] == "live"
        assert "expired" not in online._failures
        assert online._failures["active"][1] == "login"
        assert not online._blocks
    finally:
        online.clear_streams()
        online._failures.clear()
