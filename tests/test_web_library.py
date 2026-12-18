import json

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import music
from app.core import youtube_session, web_library


def write_session(tmp_path, **overrides):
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
    session.update(overrides)
    (tmp_path / "youtube_session.json").write_text(json.dumps(session), encoding="utf-8")
    return session


def test_browser_auth_headers_add_secure_sapisid_alias(monkeypatch, tmp_path):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    write_session(tmp_path)
    headers = web_library.auth_headers()
    assert "__Secure-3PAPISID=abc" in headers["cookie"]
    assert headers["x-goog-authuser"] == "0"
    assert headers["authorization"].startswith("SAPISIDHASH ")
    assert headers["x-origin"] == "https://music.youtube.com"
    client = web_library.client()
    from ytmusicapi.auth.types import AuthType

    assert client.auth_type == AuthType.BROWSER
    assert client.sapisid == "abc"
    assert client.context["context"]["user"]["onBehalfOfUser"] == "ds"


def test_web_library_maps_playlists_likes_and_uploads(monkeypatch, tmp_path):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    write_session(tmp_path)

    class FakeApi:
        def get_library_playlists(self, limit=None):
            assert limit is None
            return [
                {
                    "playlistId": "PL1",
                    "title": "Road trip",
                    "thumbnails": [{"url": "https://example.org/p1.jpg"}],
                },
                {"title": "Broken row"},
            ]

        def get_liked_songs(self, limit=100):
            assert limit is None
            return {
                "trackCount": 1234,
                "tracks": [
                    {
                        "videoId": "abcdefgh123",
                        "title": "Liked song",
                        "artists": [{"name": "Alice"}, {"name": "Bob"}],
                        "duration": "3:05",
                        "thumbnails": [{"url": "https://example.org/s.jpg"}],
                    },
                    {"videoId": "short", "title": "ignored"},
                ],
            }

        def get_library_upload_songs(self, limit=None):
            return [
                {
                    "videoId": "uploaded123",
                    "title": "My upload",
                    "artists": [{"name": "Me"}],
                    "thumbnails": [{"url": "https://example.org/u.jpg"}],
                }
            ]

        def get_playlist(self, playlist_id, limit=500):
            assert playlist_id == "PL1" and limit == 500
            return {
                "tracks": [
                    {
                        "videoId": "track123456",
                        "title": "Playlist track",
                        "artists": [{"name": "Artist"}],
                        "thumbnails": [{"url": "https://example.org/t.jpg"}],
                    }
                ]
            }

    monkeypatch.setattr(web_library, "client", lambda: FakeApi())
    web_library.clear_cache()
    user = web_library.library(0)
    assert user["connected"] and user["source"] == "web"
    assert user["name"] == "Listener" and user["avatar"] == "https://example.org/a.jpg"
    assert user["likes_count"] == 1234
    assert [p["browse"] for p in user["playlists"]] == ["PL1", web_library.UPLOADS_BROWSE_ID]
    assert user["likes"] == [
        {
            "id": "youtube:abcdefgh123",
            "source": "youtube",
            "source_id": "abcdefgh123",
            "source_url": "https://www.youtube.com/watch?v=abcdefgh123",
            "title": "Liked song",
            "artist": "Alice, Bob",
            "duration": 185,
            "thumbnail": "https://example.org/s.jpg",
        }
    ]
    tracks = web_library.saved("PL1")
    assert tracks[0]["source_id"] == "track123456" and tracks[0]["artist"] == "Artist"
    uploads = web_library.saved(web_library.UPLOADS_BROWSE_ID)
    assert uploads[0]["source_id"] == "uploaded123" and uploads[0]["title"] == "My upload"
    web_library.clear_cache()


def test_account_uses_only_web_session_and_falls_back_to_session_profile(monkeypatch, tmp_path):
    from fastapi import HTTPException

    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    write_session(tmp_path)
    monkeypatch.setattr(web_library, "available", lambda: True)
    monkeypatch.setattr(web_library, "library", lambda interval: {"connected": True, "source": "web", "likes": [], "playlists": []})
    assert music.account()["source"] == "web"

    def broken_library(interval):
        raise RuntimeError("web broken")

    monkeypatch.setattr(web_library, "library", broken_library)
    profile = music.account()
    assert profile["connected"] is True and profile["source"] == "web"
    assert profile["name"] == "Listener" and profile["library_error"] is True
    assert profile["likes"] == [] and profile["playlists"] == []

    def broken_saved(playlist):
        raise RuntimeError("web broken")

    monkeypatch.setattr(web_library, "saved", broken_saved)
    with pytest.raises(HTTPException) as exc:
        music.saved_tracks("PL1")
    assert exc.value.status_code == 502
    monkeypatch.setattr(web_library, "available", lambda: False)
    assert music.account() == {"connected": False}
    with pytest.raises(HTTPException) as exc:
        music.saved_tracks("PL1")
    assert exc.value.status_code == 401
    web_library.clear_cache()


@pytest.mark.asyncio
async def test_session_rotation_does_not_restart_helper_for_same_account(monkeypatch, tmp_path):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    write_session(tmp_path, channel_id="UC1", data_sync_id="ds", generation=1)
    responses = [
        # Google rotates short-lived SIDTS cookies; SAPISID stays the same account key.
        {"cookie": "SAPISID=abc; SID=x; __Secure-3PSIDTS=rotated", "visitor_data": "VD2",
         "data_sync_id": "ds", "auth_user": "0", "name": "Listener", "channel_id": "UC1"},
        {"cookie": "SAPISID=other; SID=x", "visitor_data": "VD3", "data_sync_id": "ds2",
         "auth_user": "0", "name": "Other", "channel_id": "UC2"},
    ]
    monkeypatch.setattr(youtube_session, "validate_cookie", lambda cookie: responses.pop(0))
    restarts, clears = [], []

    async def restart():
        restarts.append(True)

    monkeypatch.setattr(music.innertube, "restart", restart)
    monkeypatch.setattr(music.online, "clear_streams", lambda: clears.append(True))
    app = FastAPI()
    app.include_router(music.router)
    headers = {"X-SoundTube": "desktop"}
    with TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 9000)) as client:
        response = client.post("/api/music/youtube-session", headers=headers,
                               json={"cookie": "SAPISID=abc; SID=x; __Secure-3PSIDTS=rotated"})
        assert response.status_code == 200
        assert response.json()["connected"] is True
        assert restarts == [] and clears == []
        saved = youtube_session.current()
        assert saved["cookie"].startswith("SAPISID=abc") and "rotated" in saved["cookie"]
        assert saved["generation"] == 2
        response = client.post("/api/music/youtube-session", headers=headers, json={"cookie": "SAPISID=other; SID=x"})
        assert response.status_code == 200
        assert restarts == [True] and clears == [True]
    web_library.clear_cache()
    youtube_session.clear()
