import asyncio
import hashlib
import json
from types import SimpleNamespace

import pytest
import requests
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from app.api import music
from app.core import innertube, online, web_library, youtube_session

HEADERS = {"X-SoundTube": "desktop"}
STATUS_KEYS = {
    "connected",
    "id",
    "name",
    "handle",
    "email",
    "avatar",
    "generation",
    "updated_at",
}
ACCOUNT_KEYS = {
    "id",
    "name",
    "handle",
    "email",
    "avatar",
    "active",
    "added_at",
}


@pytest.fixture(autouse=True)
def _isolate_music_state():
    online._streams.clear()
    online._blocks.clear()
    online._resolving.clear()
    online._failures.clear()
    web_library.clear_cache()
    yield
    online._streams.clear()
    online._blocks.clear()
    online._resolving.clear()
    online._failures.clear()
    web_library.clear_cache()


def _session_for(sapisid, name, channel):
    return {
        "cookie": f"SAPISID={sapisid}; __Secure-3PAPISID={sapisid}; SID=x",
        "visitor_data": "VD-" + name,
        "data_sync_id": "ds-" + channel,
        "auth_user": "0",
        "name": name,
        "handle": "@" + name.lower(),
        "email": name.lower() + "@example.invalid",
        "thumbnail": "https://example.org/" + name + ".jpg",
        "channel_id": channel,
    }


def _write_session(tmp_path, **overrides):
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
    (tmp_path / "youtube_session.json").write_text(
        json.dumps(session), encoding="utf-8"
    )
    return session


def _client():
    app = FastAPI()
    app.include_router(music.router)
    return TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 9000))


def _install_restart_spies(monkeypatch):
    restarts, clears = [], []

    async def restart():
        restarts.append(True)

    monkeypatch.setattr(innertube, "restart", restart)
    monkeypatch.setattr(online, "clear_streams", lambda: clears.append(True))
    return restarts, clears


# --- /api/music/youtube-session/refresh -------------------------------------


def test_refresh_api_same_account_preserves_added_at_merges_rotation_and_aliases(
    monkeypatch, tmp_path
):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    alice = _session_for("s1", "Alice", "UC1")
    validation = {"value": alice}

    def fake_validate(cookie):
        clean = youtube_session._clean_cookie(cookie)
        if not youtube_session.cookie_sapisid(clean):
            raise youtube_session.SessionError("В cookie нет SAPISID")
        return {**validation["value"], "cookie": clean}

    monkeypatch.setattr(youtube_session, "validate_cookie", fake_validate)
    clock = {"now": 1_700_000_000}
    monkeypatch.setattr(
        youtube_session, "time", SimpleNamespace(time=lambda: clock["now"])
    )

    saved = youtube_session.save_from_cookie(alice["cookie"])
    alice_id = saved["id"]
    assert saved["generation"] == 1
    assert saved["updated_at"] == 1_700_000_000
    assert youtube_session.current()["added_at"] == 1_700_000_000
    jar = youtube_session.netscape_cookie_file()
    assert jar is not None
    assert "# SoundTube session generation 1\n" in jar.read_text(encoding="utf-8")

    restarts, clears = _install_restart_spies(monkeypatch)
    clock["now"] = 1_700_000_123
    rotated = (
        "SAPISID=s1; __Secure-3PAPISID=s1; SID=old; SID=new; "
        "__Secure-3PSIDTS=rot1; __Secure-3PSIDTS=rot2; PREF=en"
    )
    with _client() as client:
        response = client.post(
            "/api/music/youtube-session/refresh",
            headers=HEADERS,
            json={"cookie": rotated},
        )
        assert response.status_code == 200
        body = response.json()
        assert body["connected"] is True
        assert body["id"] == alice_id
        assert body["name"] == "Alice"
        assert body["generation"] == 2
        assert body["updated_at"] == 1_700_000_123
        assert set(body) == STATUS_KEYS
        assert "cookie" not in response.text
        assert "SAPISID" not in response.text
        assert "s1" not in response.text

        assert restarts == [] and clears == []

        stored = youtube_session.current()
        assert stored["cookie"] == (
            "SAPISID=s1; __Secure-3PAPISID=s1; SID=new; "
            "__Secure-3PSIDTS=rot2; PREF=en"
        )
        assert stored["generation"] == 2
        assert stored["added_at"] == 1_700_000_000
        assert stored["updated_at"] == 1_700_000_123

        accounts = youtube_session.list_accounts()
        assert len(accounts) == 1
        assert accounts[0]["id"] == alice_id
        assert accounts[0]["added_at"] == 1_700_000_000

        regenerated = youtube_session.netscape_cookie_file()
        assert regenerated == jar
        jar_text = jar.read_text(encoding="utf-8")
        assert "# SoundTube session generation 2\n" in jar_text
        assert "\tSID\tnew" in jar_text and "\tSID\told" not in jar_text
        assert "\t__Secure-3PSIDTS\trot2" in jar_text
        assert "rot1" not in jar_text

        # A rotated cookie without __Secure-3PAPISID is persisted as-is and
        # web_library adds the alias ytmusicapi needs.
        second = "SAPISID=s1; SID=fresh; __Secure-3PSIDTS=rot3"
        response = client.post(
            "/api/music/youtube-session/refresh",
            headers=HEADERS,
            json={"cookie": second},
        )
        assert response.status_code == 200
        assert response.json()["generation"] == 3
        assert restarts == [] and clears == []
        assert youtube_session.current()["added_at"] == 1_700_000_000
        assert youtube_session.current()["cookie"] == second
        web_headers = web_library.auth_headers()
        assert web_headers is not None
        assert web_headers["cookie"] == second + "; __Secure-3PAPISID=s1"
        assert web_headers["authorization"].startswith("SAPISIDHASH ")

        # __Secure-3PAPISID is accepted as an alias of SAPISID for the same
        # account when the rotated cookie carries only that name.
        alias_only = "__Secure-3PAPISID=s1; SID=alias-only"
        response = client.post(
            "/api/music/youtube-session/refresh",
            headers=HEADERS,
            json={"cookie": alias_only},
        )
        assert response.status_code == 200
        assert response.json()["id"] == alice_id
        assert response.json()["generation"] == 4
        assert youtube_session.current()["cookie"] == alias_only
        assert youtube_session.current()["added_at"] == 1_700_000_000
        assert restarts == [] and clears == []


def test_refresh_api_rejects_invalid_cookie_and_other_account(monkeypatch, tmp_path):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    alice = _session_for("s1", "Alice", "UC1")
    bob = _session_for("s2", "Bob", "UC2")
    state = {"value": alice, "reject": False}

    def fake_validate(cookie):
        if state["reject"]:
            raise youtube_session.SessionError("YouTube отклонил сессию")
        clean = youtube_session._clean_cookie(cookie)
        if not youtube_session.cookie_sapisid(clean):
            raise youtube_session.SessionError("В cookie нет SAPISID")
        return {**state["value"], "cookie": clean}

    monkeypatch.setattr(youtube_session, "validate_cookie", fake_validate)
    youtube_session.save_from_cookie(alice["cookie"])
    original = youtube_session.current()
    restarts, clears = _install_restart_spies(monkeypatch)

    with _client() as client:
        response = client.post(
            "/api/music/youtube-session/refresh",
            headers=HEADERS,
            json={"cookie": "SID=no-sapisid"},
        )
        assert response.status_code == 401
        assert "SID=no-sapisid" not in response.text

        state["reject"] = True
        response = client.post(
            "/api/music/youtube-session/refresh",
            headers=HEADERS,
            json={"cookie": "SAPISID=s1; SID=x"},
        )
        assert response.status_code == 401
        state["reject"] = False

        response = client.post(
            "/api/music/youtube-session/refresh",
            headers=HEADERS,
            json={"cookie": bob["cookie"]},
        )
        assert response.status_code == 409
        assert "s2" not in response.text

        assert youtube_session.current() == original
        assert youtube_session.current()["generation"] == 1
        assert youtube_session.list_accounts() == [
            {
                "id": youtube_session.status()["id"],
                "name": "Alice",
                "handle": "@alice",
                "email": "alice@example.invalid",
                "avatar": "https://example.org/Alice.jpg",
                "active": True,
                "added_at": original["added_at"],
            }
        ]
        assert restarts == [] and clears == []

        youtube_session.clear()
        response = client.post(
            "/api/music/youtube-session/refresh",
            headers=HEADERS,
            json={"cookie": alice["cookie"]},
        )
        assert response.status_code == 401
        assert restarts == [] and clears == []


def test_refresh_same_sapisid_with_changed_channel_restarts_helper(monkeypatch, tmp_path):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    alice = _session_for("s1", "Alice", "UC1")
    other_channel = {
        **alice,
        "channel_id": "UC2",
        "data_sync_id": "ds-UC2",
    }
    state = {"value": alice}

    def fake_validate(cookie):
        clean = youtube_session._clean_cookie(cookie)
        return {**state["value"], "cookie": clean}

    monkeypatch.setattr(youtube_session, "validate_cookie", fake_validate)
    alice_id = youtube_session.save_from_cookie(alice["cookie"])["id"]
    state["value"] = other_channel
    restarts, clears = _install_restart_spies(monkeypatch)

    with _client() as client:
        response = client.post(
            "/api/music/youtube-session/refresh",
            headers=HEADERS,
            json={"cookie": "SAPISID=s1; SID=x; __Secure-3PSIDTS=rot"},
        )
        assert response.status_code == 200
        body = response.json()
        assert body["id"] == alice_id
        assert body["generation"] == 2
        assert restarts == [True] and clears == [True]


# --- /api/music/youtube-session/accounts ------------------------------------


def test_accounts_endpoints_enforce_local_desktop_guard(monkeypatch, tmp_path):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    app = FastAPI()
    app.include_router(music.router)
    accounts_path = "/api/music/youtube-session/accounts"

    with TestClient(
        app, base_url="http://127.0.0.1", client=("127.0.0.1", 9000)
    ) as client:
        assert client.get(accounts_path).status_code == 403
        assert client.post(
            "/api/music/youtube-session/accounts/switch",
            json={"id": "ga-test"},
        ).status_code == 403
        assert client.delete(accounts_path + "/ga-test").status_code == 403
        assert client.get(
            accounts_path,
            headers={**HEADERS, "Origin": "https://evil.example"},
        ).status_code == 403
        assert client.get(
            accounts_path,
            headers={**HEADERS, "Host": "localhost:8765"},
        ).status_code == 403
        assert client.get(accounts_path, headers=HEADERS).status_code == 200

    with TestClient(
        app, base_url="http://127.0.0.1", client=("192.168.1.7", 9000)
    ) as client:
        assert client.get(accounts_path, headers=HEADERS).status_code == 403
        assert client.post(
            "/api/music/youtube-session/accounts/switch",
            headers=HEADERS,
            json={"id": "ga-test"},
        ).status_code == 403
        assert client.delete(
            accounts_path + "/ga-test", headers=HEADERS
        ).status_code == 403


def test_removing_inactive_account_keeps_runtime_removing_active_restarts(
    monkeypatch, tmp_path
):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    alice = _session_for("s1", "Alice", "UC1")
    bob = _session_for("s2", "Bob", "UC2")
    state = {"value": alice}

    def fake_validate(cookie):
        return {**state["value"], "cookie": youtube_session._clean_cookie(cookie)}

    monkeypatch.setattr(youtube_session, "validate_cookie", fake_validate)
    youtube_session.save_from_cookie(alice["cookie"])
    state["value"] = bob
    youtube_session.save_from_cookie(bob["cookie"])
    by_name = {row["name"]: row["id"] for row in youtube_session.list_accounts()}
    restarts, clears = _install_restart_spies(monkeypatch)

    with _client() as client:
        response = client.delete(
            f"/api/music/youtube-session/accounts/{by_name['Alice']}",
            headers=HEADERS,
        )
        assert response.status_code == 200
        body = response.json()
        assert body["connected"] is True
        assert body["name"] == "Bob"
        assert [row["name"] for row in body["accounts"]] == ["Bob"]
        assert restarts == [] and clears == []
        assert youtube_session.current()["name"] == "Bob"

        response = client.delete(
            f"/api/music/youtube-session/accounts/{by_name['Bob']}",
            headers=HEADERS,
        )
        assert response.status_code == 200
        assert response.json() == {"accounts": [], "connected": False}
        assert restarts == [True] and clears == [True]
        assert youtube_session.current() is None


def test_account_responses_never_expose_cookie_or_sapisid(monkeypatch, tmp_path):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    alice = _session_for("SECRET-SAPISID-A", "Alice", "UC1")
    bob = _session_for("SECRET-SAPISID-B", "Bob", "UC2")
    state = {"value": alice}

    def fake_validate(cookie):
        return {**state["value"], "cookie": youtube_session._clean_cookie(cookie)}

    monkeypatch.setattr(youtube_session, "validate_cookie", fake_validate)
    youtube_session.save_from_cookie(alice["cookie"])
    alice_id = youtube_session.status()["id"]
    state["value"] = bob
    bob_id = youtube_session.save_from_cookie(bob["cookie"])["id"]
    restarts, clears = _install_restart_spies(monkeypatch)

    with _client() as client:
        responses = [
            client.get("/api/music/youtube-session", headers=HEADERS),
            client.get("/api/music/youtube-session/accounts", headers=HEADERS),
        ]
        state["value"] = alice
        responses.append(
            client.post(
                "/api/music/youtube-session/accounts/switch",
                headers=HEADERS,
                json={"id": alice_id},
            )
        )
        responses.append(
            client.delete(
                f"/api/music/youtube-session/accounts/{bob_id}", headers=HEADERS
            )
        )
        responses.append(
            client.post(
                "/api/music/youtube-session/refresh",
                headers=HEADERS,
                json={"cookie": "SAPISID=SECRET-SAPISID-A; SID=rotated"},
            )
        )

    for response in responses:
        assert response.status_code == 200
        text = response.text
        for forbidden in (
            "SAPISID",
            "cookie",
            "__Secure",
            "SECRET-SAPISID-A",
            "SECRET-SAPISID-B",
        ):
            assert forbidden not in text
        data = response.json()
        if "accounts" in data:
            if "connected" in data:
                assert set(data) == STATUS_KEYS | {"accounts"}
            else:
                assert set(data) == {"accounts"}
            for row in data["accounts"]:
                assert set(row) == ACCOUNT_KEYS
        else:
            assert set(data) == STATUS_KEYS


# --- web_library ------------------------------------------------------------


def test_map_track_parses_durations_and_tolerates_missing_metadata():
    def row(video_id, **extra):
        value = {"videoId": video_id, "title": "Track " + video_id}
        value.update(extra)
        return value

    assert web_library.map_track(row("abcdefgh123", duration="1:02:03"))["duration"] == 3723
    assert web_library.map_track(row("abcdefgh123", duration="4:05"))["duration"] == 245
    assert web_library.map_track(row("abcdefgh123", duration="0:07"))["duration"] == 7
    assert web_library.map_track(row("abcdefgh123", duration="bad:data"))["duration"] is None
    assert web_library.map_track(row("abcdefgh123", duration="123"))["duration"] is None
    assert (
        web_library.map_track(
            row("abcdefgh123", duration="9:99", duration_seconds=191.5)
        )["duration"]
        == 191.5
    )
    assert web_library.map_track(row("abcdefgh123", duration_seconds=0))["duration"] == 0

    minimal = web_library.map_track(
        {"video_id": "zyxwvuts987", "title": "Minimal"}
    )
    assert minimal == {
        "id": "youtube:zyxwvuts987",
        "source": "youtube",
        "source_id": "zyxwvuts987",
        "source_url": "https://www.youtube.com/watch?v=zyxwvuts987",
        "title": "Minimal",
        "artist": "",
        "duration": None,
        "thumbnail": "",
    }

    mixed = web_library.map_track(
        row(
            "abcdefgh123",
            artists=[{"name": "Alice"}, {"missing": "name"}, "Guest", {"name": ""}],
            thumbnails=[
                None,
                {"url": 5},
                {"url": "https://example.org/old.jpg"},
                {"url": "https://example.org/new.jpg"},
            ],
        )
    )
    assert mixed["artist"] == "Alice, Guest"
    assert mixed["thumbnail"] == "https://example.org/new.jpg"

    no_thumbnails = web_library.map_track(
        row("abcdefgh123", thumbnails="not-a-list")
    )
    assert no_thumbnails["thumbnail"] == ""

    assert web_library.map_track(None) is None
    assert web_library.map_track("row") is None
    assert web_library.map_track({}) is None
    assert web_library.map_track({"videoId": "short", "title": "Broken"}) is None
    assert web_library.map_track({"videoId": 12345678901, "title": "Broken"}) is None
    fallback_id = web_library.map_track(
        {"video_id": "abcdefgh123", "title": "Fallback id"}
    )
    assert fallback_id["source_id"] == "abcdefgh123"


def test_web_library_saved_uploads_and_playlists_skip_malformed_rows(
    monkeypatch, tmp_path
):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    _write_session(tmp_path)
    upload_limits = []
    playlist_calls = []

    class FakeApi:
        def get_library_upload_songs(self, limit=None):
            upload_limits.append(limit)
            return [
                None,
                "junk",
                {"videoId": "too-short", "title": "Broken"},
                {
                    "videoId": "uploaded001",
                    "title": "Upload with duration",
                    "artists": [{"name": "Uploader"}],
                    "duration": "2:03",
                },
                {
                    "videoId": "uploaded002",
                    "title": "Private upload",
                    "album": {"name": ""},
                    "thumbnails": [],
                },
            ]

        def get_playlist(self, playlist_id, limit=500):
            playlist_calls.append((playlist_id, limit))
            return {
                "tracks": [
                    None,
                    {"videoId": "bad", "title": "Broken"},
                    {
                        "videoId": "playlist001",
                        "title": "Playlist track",
                        "artists": [{"name": "Artist"}],
                        "duration_seconds": 200,
                        "thumbnails": [{"url": "https://example.org/p.jpg"}],
                    },
                ]
            }

    monkeypatch.setattr(web_library, "client", lambda: FakeApi())
    uploads = web_library.saved(web_library.UPLOADS_BROWSE_ID)
    assert [item["source_id"] for item in uploads] == ["uploaded001", "uploaded002"]
    assert uploads[0]["duration"] == 123
    assert uploads[0]["artist"] == "Uploader"
    assert uploads[0]["thumbnail"] == ""
    assert uploads[1]["artist"] == ""
    assert uploads[1]["thumbnail"] == ""
    assert uploads[1]["duration"] is None
    assert upload_limits == [None]

    playlist = web_library.saved("PL1")
    assert [item["source_id"] for item in playlist] == ["playlist001"]
    assert playlist[0]["duration"] == 200
    assert playlist_calls == [("PL1", 500)]


def test_web_library_is_the_only_account_source_and_surfaces_errors(
    monkeypatch, tmp_path
):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    _write_session(tmp_path)
    calls = []

    def broken_web_library(interval):
        calls.append(("web_library", interval))
        raise RuntimeError("web library unavailable")

    monkeypatch.setattr(web_library, "available", lambda: True)
    monkeypatch.setattr(web_library, "library", broken_web_library)
    # The profile from the web session stays visible, without silently using another account.
    profile = music.account()
    assert profile["connected"] is True and profile["source"] == "web"
    assert profile["name"] == "Listener" and profile["likes"] == []
    assert profile["playlists"] == [] and profile["library_error"] is True
    assert [name for name, _ in calls] == ["web_library"]

    def broken_web_saved(playlist):
        calls.append(("web_saved", playlist))
        raise RuntimeError("web saved unavailable")

    monkeypatch.setattr(web_library, "saved", broken_web_saved)
    with pytest.raises(HTTPException) as exc:
        music.saved_tracks("PL1")
    assert exc.value.status_code == 502
    with _client() as client:
        response = client.get(
            "/api/music/catalog",
            headers=HEADERS,
            params={"kind": "saved", "q": "PL2"},
        )
        assert response.status_code == 502

    monkeypatch.setattr(web_library, "available", lambda: False)
    assert music.account() == {"connected": False}
    with pytest.raises(HTTPException) as exc:
        music.saved_tracks("PL3")
    assert exc.value.status_code == 401


def test_auth_headers_requires_session_and_signs_requests(monkeypatch, tmp_path):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    assert web_library.auth_headers() is None
    assert web_library.available() is False
    with pytest.raises(RuntimeError):
        web_library.client()

    _write_session(tmp_path, cookie="SID=abc; PREF=en")
    assert web_library.auth_headers() is None
    with pytest.raises(RuntimeError):
        web_library.client()

    cookie = "SAPISID=synth_sapisid; SID=abc"
    _write_session(tmp_path, cookie=cookie, visitor_data="VD-1", auth_user="2")
    headers = web_library.auth_headers()
    assert headers["cookie"] == cookie + "; __Secure-3PAPISID=synth_sapisid"
    assert headers["x-goog-authuser"] == "2"
    assert headers["x-goog-visitor-id"] == "VD-1"
    assert headers["x-origin"] == headers["origin"] == "https://music.youtube.com"
    assert headers["x-youtube-client-name"] == "67"
    assert headers["x-youtube-client-version"] == youtube_session.CLIENT_VERSION
    assert headers["user-agent"] == youtube_session.USER_AGENT
    auth = headers["authorization"]
    assert auth.startswith("SAPISIDHASH ")
    stamp, digest = auth.split(" ", 1)[1].split("_", 1)
    expected = hashlib.sha1(
        f"{stamp} synth_sapisid https://music.youtube.com".encode()
    ).hexdigest()
    assert digest == expected

    _write_session(
        tmp_path, cookie="__Secure-3PAPISID=alias_secret; SID=abc", visitor_data=""
    )
    alias_headers = web_library.auth_headers()
    assert alias_headers["cookie"] == "__Secure-3PAPISID=alias_secret; SID=abc"
    assert "x-goog-visitor-id" not in alias_headers
    alias_auth = alias_headers["authorization"]
    stamp, digest = alias_auth.split(" ", 1)[1].split("_", 1)
    expected = hashlib.sha1(
        f"{stamp} alias_secret https://music.youtube.com".encode()
    ).hexdigest()
    assert digest == expected


def test_ytmusic_browser_auth_construction_uses_synthetic_cookie_without_network(
    monkeypatch, tmp_path
):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    monkeypatch.setattr(youtube_session.settings, "proxy", None)
    cookie = "SAPISID=synthetic-sapisid; SID=synthetic-sid; PREF=en"
    _write_session(
        tmp_path,
        cookie=cookie,
        visitor_data="VD-SYNTH",
        data_sync_id="DS-SYNTH",
        auth_user="0",
    )

    import ytmusicapi.ytmusic as ytm_module
    from ytmusicapi.auth.types import AuthType

    def no_network(*args, **kwargs):
        raise AssertionError("YTMusic construction must not perform network requests")

    monkeypatch.setattr(ytm_module, "get_visitor_id", no_network)
    monkeypatch.setattr(requests.Session, "send", no_network)

    client = web_library.client()
    assert client.auth_type == AuthType.BROWSER
    assert client.sapisid == "synthetic-sapisid"
    assert client.origin == "https://music.youtube.com"
    assert client.context["context"]["user"]["onBehalfOfUser"] == "DS-SYNTH"
    assert client.context["context"]["client"]["hl"] == "en"
    assert client.proxies is None
    headers = client.headers
    assert "__Secure-3PAPISID=synthetic-sapisid" in headers["cookie"]
    assert headers["x-goog-visitor-id"] == "VD-SYNTH"
    assert headers["authorization"].startswith("SAPISIDHASH ")
    assert "synthetic-sapisid" not in headers["authorization"]


# --- netscape_cookie_file ---------------------------------------------------


def test_netscape_cookie_file_skips_invalid_values_and_regenerates_on_generation_change(
    monkeypatch, tmp_path
):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    session = {
        "cookie": (
            "SAPISID=first; =empty; NOVAL=; BAD\tNAME=x; "
            "BADVALUE=y\tz; SID=abc"
        ),
        "visitor_data": "vd",
        "data_sync_id": "",
        "auth_user": "0",
        "generation": 1,
    }
    (tmp_path / "youtube_session.json").write_text(
        json.dumps(session), encoding="utf-8"
    )
    jar = youtube_session.netscape_cookie_file()
    assert jar == tmp_path / "youtube_session.cookies.txt"
    lines = jar.read_text(encoding="utf-8").splitlines()
    assert lines[0] == "# Netscape HTTP Cookie File"
    assert lines[1] == "# SoundTube session generation 1"
    assert len(lines) == 4
    assert lines[2].endswith("\tSAPISID\tfirst")
    assert lines[3].endswith("\tSID\tabc")
    text = "\n".join(lines)
    for skipped in ("empty", "NOVAL", "BAD\tNAME", "BADVALUE"):
        assert skipped not in text

    session["cookie"] = "SAPISID=second; SID=new"
    session["generation"] = 2
    (tmp_path / "youtube_session.json").write_text(
        json.dumps(session), encoding="utf-8"
    )
    regenerated = youtube_session.netscape_cookie_file()
    assert regenerated == jar
    text = jar.read_text(encoding="utf-8")
    assert "# SoundTube session generation 2\n" in text
    assert "\tSAPISID\tsecond" in text
    assert "\tSAPISID\tfirst" not in text
    assert "\tSID\tnew" in text
    assert "\tSID\tabc" not in text


def test_netscape_cookie_file_cleared_with_session(monkeypatch, tmp_path):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    _write_session(
        tmp_path,
        cookie="SAPISID=secret; SID=abc",
        generation=3,
    )
    jar = youtube_session.netscape_cookie_file()
    assert jar is not None and jar.is_file()
    youtube_session.clear()
    assert youtube_session.current() is None
    assert not jar.exists()
    assert youtube_session.netscape_cookie_file() is None


# --- online._race -----------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["error_payload", "exception"])
async def test_race_falls_back_to_ytdlp_when_primary_errors_quickly(
    monkeypatch, failure
):
    async def resolve(video):
        assert video == "abcdefgh123"
        if failure == "error_payload":
            return {"error": "unavailable"}
        raise RuntimeError("helper crashed")

    calls = []

    def backup(*args):
        calls.append(args)
        return {"url": "https://example.org/backup", "protocol": "https"}

    monkeypatch.setattr(online.innertube, "resolve", resolve)
    monkeypatch.setattr(online, "resolve_audio", backup)
    key = ("youtube", online.track_url("youtube", "abcdefgh123"))
    result = await online._race(key)
    assert result["url"] == "https://example.org/backup"
    assert calls == [key]


@pytest.mark.asyncio
async def test_race_primary_slow_uses_ytdlp_backup(monkeypatch):
    gate = asyncio.Event()

    async def resolve(video):
        await gate.wait()
        return {"error": "unavailable"}

    calls = []

    def backup(*args):
        calls.append(args)
        return {"url": "https://example.org/backup", "protocol": "https"}

    monkeypatch.setattr(online.innertube, "resolve", resolve)
    monkeypatch.setattr(online, "resolve_audio", backup)
    key = ("youtube", online.track_url("youtube", "abcdefgh123"))
    try:
        result = await online._race(key)
    finally:
        gate.set()
        await asyncio.sleep(0.05)
    assert result["url"] == "https://example.org/backup"
    assert calls == [key]


@pytest.mark.asyncio
async def test_race_primary_valid_skips_ytdlp_backup(monkeypatch):
    seen = []

    async def resolve(video):
        seen.append(video)
        return {"url": "https://example.org/primary", "protocol": "https"}

    def backup(*args):
        pytest.fail("yt-dlp must not be called when helper succeeds")

    monkeypatch.setattr(online.innertube, "resolve", resolve)
    monkeypatch.setattr(online, "resolve_audio", backup)
    key = ("youtube", online.track_url("youtube", "abcdefgh123"))
    result = await online._race(key)
    assert result["url"] == "https://example.org/primary"
    assert result["innertube"] is True
    assert seen == ["abcdefgh123"]


@pytest.mark.asyncio
async def test_helper_login_required_maps_to_403_and_records_login_problem(monkeypatch):
    async def resolve(video):
        return {"error": "login_required"}

    backup_calls = []

    def backup(*args):
        backup_calls.append(args)
        return {"url": "https://example.org/unused", "protocol": "https"}

    monkeypatch.setattr(online.innertube, "resolve", resolve)
    monkeypatch.setattr(online, "resolve_audio", backup)
    key = ("youtube", online.track_url("youtube", "abcdefgh123"))
    with pytest.raises(online.StreamLoginRequired):
        await online._race(key)
    assert backup_calls == []

    async def get_stream(stream_key):
        return await online._race(stream_key)

    monkeypatch.setattr(online, "_get_stream", get_stream)
    online._failures.clear()
    try:
        with pytest.raises(HTTPException) as exc:
            await online.stream_audio("youtube", "abcdefgh123", "bytes=0-")
        assert exc.value.status_code == 403
        assert exc.value.detail == "YouTube login required"
        assert online.playback_problem("abcdefgh123") == "login"
        assert backup_calls == []
    finally:
        online._failures.clear()
