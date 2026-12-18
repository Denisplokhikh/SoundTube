from __future__ import annotations

import copy
import json

from app.api import music
from app.core import artists, downloader, online, similar, web_library
from app.core import ytdlp


SOUNDCLOUD_THUMBNAILS = [
    {"id": "mini", "url": "https://i1.sndcdn.com/artworks-abc-mini.jpg", "width": 16, "height": 16},
    {"id": "small", "url": "https://i1.sndcdn.com/artworks-abc-small.jpg", "width": 32, "height": 32},
    {"id": "large", "url": "https://i1.sndcdn.com/artworks-abc-large.jpg", "width": 100, "height": 100},
    {
        "id": "t300x300",
        "url": "https://i1.sndcdn.com/artworks-abc-t300x300.jpg",
        "width": 300,
        "height": 300,
    },
    {
        "id": "t500x500",
        "url": "https://i1.sndcdn.com/artworks-abc-t500x500.jpg",
        "width": 500,
        "height": 500,
    },
    {
        "id": "original",
        "url": "https://i1.sndcdn.com/artworks-abc-original.png",
        "preference": 10,
    },
]


def _soundcloud_entry(**extra):
    entry = {
        "id": "42",
        "title": "Cloud track",
        "uploader": "Cloud Artist",
        "webpage_url": "https://soundcloud.com/cloud/track",
        "thumbnail": "https://i1.sndcdn.com/artworks-abc-original.png",
        "thumbnails": copy.deepcopy(SOUNDCLOUD_THUMBNAILS),
    }
    entry.update(extra)
    return entry


def test_online_search_prefers_soundcloud_jpg_cover(monkeypatch):
    def extract(self, url, download):
        return {"entries": [_soundcloud_entry()]}

    monkeypatch.setattr(online.yt_dlp.YoutubeDL, "extract_info", extract)
    online._search.cache_clear()
    try:
        rows = online._search("soundcloud", "cloud track", 1)
    finally:
        online._search.cache_clear()
    assert rows[0]["thumbnail"] == "https://i1.sndcdn.com/artworks-abc-t500x500.jpg"
    assert rows[0]["thumbnails"][:2] == [
        "https://i1.sndcdn.com/artworks-abc-t500x500.jpg",
        "https://i1.sndcdn.com/artworks-abc-large.jpg",
    ]
    assert all(url.startswith("https://") for url in rows[0]["thumbnails"])


def test_online_search_ignores_non_https_thumbnail(monkeypatch):
    def extract(self, url, download):
        return {
            "entries": [
                {
                    "id": "42",
                    "title": "Cloud track",
                    "thumbnail": "http://i1.sndcdn.com/artworks-abc-t500x500.jpg",
                    "thumbnails": [
                        {"id": "large", "url": "https://i1.sndcdn.com/artworks-abc-large.jpg"}
                    ],
                }
            ]
        }

    monkeypatch.setattr(online.yt_dlp.YoutubeDL, "extract_info", extract)
    online._search.cache_clear()
    try:
        rows = online._search("soundcloud", "cloud track", 1)
    finally:
        online._search.cache_clear()
    assert rows[0]["thumbnail"] == "https://i1.sndcdn.com/artworks-abc-large.jpg"


def test_similar_soundcloud_related_selects_and_enriches_covers(monkeypatch):
    calls = []

    def fake_extract(url, source, limit):
        return [
            {
                "id": 42,
                "title": "First",
                "url": "https://soundcloud.com/cloud/first",
                "thumbnails": copy.deepcopy(SOUNDCLOUD_THUMBNAILS),
                "thumbnail": "https://i1.sndcdn.com/artworks-abc-original.png",
            },
            {
                "id": 43,
                "title": "Second",
                "url": "https://soundcloud.com/cloud/second",
                "thumbnails": None,
            },
        ]

    def fake_meta(ids):
        calls.append(list(ids))
        return {
            "43": {
                "id": 43,
                "artwork_url": "https://i1.sndcdn.com/artworks-def-large.jpg",
            }
        }

    monkeypatch.setattr(similar, "_extract", fake_extract)
    monkeypatch.setattr(ytdlp, "soundcloud_track_meta", fake_meta)
    rows = similar.soundcloud_related("https://soundcloud.com/cloud/first", 10)
    assert calls == [["43"]]
    assert rows[0]["thumbnail"] == "https://i1.sndcdn.com/artworks-abc-t500x500.jpg"
    assert rows[0]["thumbnails"][1] == "https://i1.sndcdn.com/artworks-abc-large.jpg"
    assert rows[1]["thumbnail"] == "https://i1.sndcdn.com/artworks-def-t500x500.jpg"
    assert rows[1]["thumbnails"][:2] == [
        "https://i1.sndcdn.com/artworks-def-t500x500.jpg",
        "https://i1.sndcdn.com/artworks-def-large.jpg",
    ]


def test_soundcloud_related_uses_existing_thumbnails_without_metadata_request(monkeypatch):
    def fake_extract(url, source, limit):
        return [{
            "id": 42,
            "title": "First",
            "url": "https://soundcloud.com/cloud/first",
            "thumbnails": copy.deepcopy(SOUNDCLOUD_THUMBNAILS),
        }]

    monkeypatch.setattr(similar, "_extract", fake_extract)
    monkeypatch.setattr(
        ytdlp,
        "soundcloud_track_meta",
        lambda ids: (_ for _ in ()).throw(AssertionError("unexpected metadata request")),
    )
    rows = similar.soundcloud_related("https://soundcloud.com/cloud/first", 10)
    assert rows[0]["thumbnail"] == "https://i1.sndcdn.com/artworks-abc-t500x500.jpg"


def test_downloader_cover_url_avoids_soundcloud_original(monkeypatch):
    info = {
        "thumbnail": "https://i1.sndcdn.com/artworks-xyz-original.png",
        "thumbnails": [
            {
                "id": "original",
                "url": "https://i1.sndcdn.com/artworks-xyz-original.png",
                "preference": 10,
            }
        ],
    }
    assert downloader._cover_url(info) == "https://i1.sndcdn.com/artworks-xyz-t500x500.jpg"


def test_catalogue_album_tracks_inherit_album_cover(monkeypatch):
    class Catalog:
        def get_album(self, browse_id):
            assert browse_id == "MPREalbum"
            return {
                "thumbnails": [
                    {"url": "https://example.org/album-60.jpg", "width": 60, "height": 60},
                    {"url": "https://example.org/album-500.jpg", "width": 500, "height": 500},
                ],
                "tracks": [
                    {
                        "videoId": "abcdefgh123",
                        "title": "Own cover",
                        "artists": [{"name": "Artist"}],
                        "thumbnails": [{"url": "https://example.org/own.jpg"}],
                    },
                    {
                        "videoId": "zyxwvutsrqp",
                        "title": "Album cover",
                        "artists": [{"name": "Artist"}],
                        "thumbnails": None,
                    },
                ],
            }

    monkeypatch.setattr(music, "YTMusic", lambda **kwargs: Catalog())
    music.catalogue.cache_clear()
    try:
        rows = music.catalogue("album", "MPREalbum", 0)
    finally:
        music.catalogue.cache_clear()
    assert rows[0]["thumbnail"] == "https://example.org/own.jpg"
    assert rows[1]["thumbnail"] == "https://example.org/album-500.jpg"
    assert rows[1]["thumbnails"] == [
        "https://example.org/album-500.jpg",
        "https://example.org/album-60.jpg",
    ]


def test_song_uses_https_fallback_for_watch_thumbnail_list():
    row = music.song({
        "videoId": "abcdefgh123",
        "title": "Song",
        "artists": [{"name": "Artist"}],
        "thumbnail": [
            {"url": "https://example.org/ok.jpg"},
            {"url": "http://example.org/bad.jpg"},
        ],
    })
    assert row["thumbnail"] == "https://example.org/ok.jpg"


def test_web_library_map_track_filters_non_https_and_exposes_fallbacks():
    row = {
        "videoId": "abcdefgh123",
        "title": "Track",
        "artists": [{"name": "Artist"}],
        "thumbnails": [
            {"url": "https://example.org/old.jpg"},
            {"url": "http://example.org/bad.jpg"},
            {"url": "https://example.org/new.jpg"},
        ],
    }
    track = web_library.map_track(row)
    assert track["thumbnail"] == "https://example.org/new.jpg"
    assert track["thumbnails"] == [
        "https://example.org/new.jpg",
        "https://example.org/old.jpg",
    ]


def test_web_library_saved_track_inherits_playlist_cover(monkeypatch, tmp_path):
    monkeypatch.setattr(web_library.youtube_session.settings, "data_dir", tmp_path)
    session = {
        "cookie": "SAPISID=abc; SID=x",
        "visitor_data": "VD",
        "data_sync_id": "ds",
        "auth_user": "0",
        "name": "Listener",
        "handle": "@listener",
        "email": "a@b.c",
        "thumbnail": "https://example.org/a.jpg",
        "channel_id": "UC1",
        "generation": 1,
    }
    (tmp_path / "youtube_session.json").write_text(
        json.dumps(session), encoding="utf-8"
    )

    class FakeApi:
        def get_playlist(self, playlist_id, limit=500):
            return {
                "thumbnails": [{"url": "https://example.org/playlist.jpg"}],
                "tracks": [
                    {
                        "videoId": "track123456",
                        "title": "Playlist track",
                        "artists": [{"name": "Artist"}],
                        "thumbnails": None,
                    }
                ],
            }

    monkeypatch.setattr(web_library, "client", lambda: FakeApi())
    rows = web_library.saved("PL1")
    assert rows[0]["thumbnail"] == "https://example.org/playlist.jpg"


def test_artists_filters_non_https_and_exposes_collection_fallbacks():
    raw = {
        "thumbnails": [
            {"url": "https://example.org/artist.jpg"},
            {"url": "http://example.org/artist-bad.jpg"},
        ]
    }
    assert artists._thumbnail_urls(raw) == ["https://example.org/artist.jpg"]

    collection = artists._map_collection(
        {
            "title": "Album",
            "browseId": "MPREb_1",
            "thumbnails": [
                {"url": "https://example.org/cover-60.jpg", "width": 60, "height": 60},
                {"url": "https://example.org/cover-500.jpg", "width": 500, "height": 500},
                {"url": "http://example.org/cover-bad.jpg"},
            ],
        },
        "album",
    )
    assert collection["thumbnail"] == "https://example.org/cover-500.jpg"
    assert collection["thumbnails"] == [
        "https://example.org/cover-500.jpg",
        "https://example.org/cover-60.jpg",
    ]
