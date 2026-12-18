import copy
import json
import sqlite3
import time
from datetime import datetime, timezone

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import music, sound
from app.core import similar, text_match
from app.core.library import LibraryTrack

HEADERS = {"X-SoundTube": "desktop"}


class FakeMix:
    def __init__(self):
        self.calls = []

    @staticmethod
    def key(track):
        return text_match.key(track.get("artist"), track.get("title"))

    @staticmethod
    def listen_weight(played, duration, skipped, repeat):
        if skipped:
            return -int(min(played, 10))
        value = int(played)
        if duration:
            value = min(value, int(duration))
        if repeat:
            value *= 2
        return value

    def rank(self, tracks, events, ratings, **kwargs):
        self.calls.append(
            {
                "tracks": copy.deepcopy(tracks),
                "events": copy.deepcopy(events),
                "ratings": copy.deepcopy(ratings),
                **kwargs,
            }
        )
        exclude = set(kwargs.get("exclude") or ())
        output = []
        for track in tracks:
            key = self.key(track)
            if key in exclude:
                continue
            row = dict(track)
            row["reason"] = "test"
            row["key"] = key
            output.append(row)
        offset = kwargs.get("offset") or 0
        count = kwargs.get("count") or 20
        return output[offset : offset + count]


class FakeSources:
    def __init__(self, rows):
        self.rows = rows

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return False

    async def execute(self, query):
        class Result:
            def all(self_inner):
                return []

        return Result()


def make_track(directory, title="Song", artist="Artist", relative="Artist/Album/Song.mp3"):
    return LibraryTrack(
        id=directory,
        relative_path=relative,
        title=title,
        artist=artist,
        album="Album",
        duration=200.0,
        size=10,
        modified=datetime.now(timezone.utc),
        extension="mp3",
    )


def play(title="Song", artist="Artist", **extra):
    payload = {
        "id": "youtube:abcdefghijk",
        "title": title,
        "artist": artist,
        "source": "youtube",
        "source_id": "abcdefghijk",
        "duration": 200.0,
    }
    payload.update(extra)
    return payload


@pytest.fixture
def fake_mix(monkeypatch):
    mix = FakeMix()
    monkeypatch.setattr(sound, "mix", mix)
    sound.clear_cache()
    yield mix
    sound.clear_cache()


@pytest.fixture
def app_client(monkeypatch, tmp_path, fake_mix):
    data_dir = tmp_path / "data"
    data_dir.mkdir()
    monkeypatch.setattr(music.settings, "data_dir", data_dir)
    monkeypatch.setattr(sound.settings, "data_dir", data_dir)
    monkeypatch.setattr(sound, "scan_library", lambda force=False: [])

    async def snapshot():
        return {}, set()

    monkeypatch.setattr(sound, "_db_snapshot", snapshot)
    app = FastAPI()
    app.include_router(music.router)
    with TestClient(
        app,
        base_url="http://127.0.0.1",
        client=("127.0.0.1", 9000),
    ) as client:
        yield client, app


def test_local_guard_and_validation(app_client):
    client, app = app_client
    with TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 9000)) as bare:
        assert bare.post("/api/music/sound/next", json={}).status_code == 403
        assert bare.get("/api/music/sound/hidden").status_code == 403
    with TestClient(app, base_url="http://127.0.0.1", client=("192.168.1.5", 9000)) as remote:
        assert remote.get("/api/music/sound/hidden", headers=HEADERS).status_code == 403

    assert client.post("/api/music/sound/next", headers=HEADERS, json={"mode": "bad"}).status_code == 422
    assert client.post("/api/music/sound/next", headers=HEADERS, json={"offset": -1}).status_code == 422
    assert client.post(
        "/api/music/sound/rate",
        headers=HEADERS,
        json={"track": play(), "rating": 2},
    ).status_code == 422
    assert client.post(
        "/api/music/sound/event",
        headers=HEADERS,
        json={"track": play(), "play_id": "", "session": "s", "played": 1},
    ).status_code == 422
    assert client.post("/api/music/sound/unhide", headers=HEADERS, json={"key": ""}).status_code == 422
    assert client.post("/api/music/sound/event", headers=HEADERS, json={
        "track": play(relative_path="a\x00b"), "play_id": "p", "played": 1,
    }).status_code == 422


def test_local_only_fast_answer_uses_library_and_likes(app_client, monkeypatch, fake_mix):
    client, _ = app_client
    track = make_track("lib1")
    monkeypatch.setattr(sound, "scan_library", lambda force=False: [track])

    async def snapshot():
        return {
            track.relative_path: {
                "source_url": "https://www.youtube.com/watch?v=abcdefghijk",
                "platform": "youtube",
            }
        }, {track.relative_path}

    monkeypatch.setattr(sound, "_db_snapshot", snapshot)

    def no_network(*args, **kwargs):
        raise AssertionError("network is forbidden when discover=false")

    monkeypatch.setattr(similar, "soundcloud_related", no_network)
    monkeypatch.setattr(music, "catalogue", no_network)

    rated = client.post(
        "/api/music/sound/rate",
        headers=HEADERS,
        json={"track": play(), "rating": 1},
    )
    assert rated.status_code == 200
    key = text_match.key("Artist", "Song")
    assert rated.json() == {"key": key, "rating": 1}

    response = client.post(
        "/api/music/sound/next",
        headers=HEADERS,
        json={"mode": "balanced", "local_only": True, "discover": False, "offset": 0},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["hidden"] == []
    assert len(body["tracks"]) == 1
    row = body["tracks"][0]
    assert row["key"] == key and row["reason"] == "test" and row["rating"] == 1
    assert row["relative_path"] == track.relative_path
    assert row["source"] == "youtube" and row["source_id"] == "abcdefghijk"
    assert row["source_url"] == "https://www.youtube.com/watch?v=abcdefghijk"

    sent = fake_mix.calls[-1]
    assert sent["mode"] == "balanced"
    assert sent["offset"] == 0 and sent["count"] == 20
    assert sent["ratings"] == {key: 1}
    candidate = sent["tracks"][0]
    assert candidate["liked"] is True and candidate["playlist"] is True
    assert candidate["duration"] == 200.0


def test_events_upsert_cap_and_history_delete(app_client, monkeypatch):
    client, _ = app_client
    history_path = client.post(
        "/api/music/history",
        headers=HEADERS,
        json={"id": "youtube:abcdefghijk", "title": "Old", "artist": "Old Artist"},
    )
    assert history_path.status_code == 200

    first = client.post(
        "/api/music/sound/event",
        headers=HEADERS,
        json={
            "track": play(relative_path="secret/path.mp3", source_url="http://untrusted"),
            "play_id": "p1",
            "session": "s1",
            "played": 30,
            "skipped": False,
            "repeat": False,
        },
    )
    assert first.status_code == 200
    assert first.json()["weight"] == 30
    second = client.post(
        "/api/music/sound/event",
        headers=HEADERS,
        json={
            "track": play(),
            "play_id": "p1",
            "session": "s1",
            "played": 20,
            "skipped": True,
            "repeat": False,
        },
    )
    assert second.status_code == 200
    assert second.json()["weight"] == -10

    db_path = sound.settings.data_dir / "history.db"
    with sqlite3.connect(db_path) as db:
        assert db.execute("SELECT count(*) FROM sound_events").fetchone()[0] == 1
        assert db.execute("SELECT weight FROM sound_events").fetchone()[0] == -10
        # Старая история не тронута.
        assert db.execute("SELECT count(*) FROM plays").fetchone()[0] == 1

    monkeypatch.setattr(sound, "MAX_EVENTS", 2)
    for play_id in ("p2", "p3"):
        assert client.post(
            "/api/music/sound/event",
            headers=HEADERS,
            json={"track": play(), "play_id": play_id, "session": "s", "played": 5},
        ).is_success
    with sqlite3.connect(db_path) as db:
        assert db.execute("SELECT count(*) FROM sound_events").fetchone()[0] == 2

    assert client.delete("/api/music/history", headers=HEADERS).is_success
    with sqlite3.connect(db_path) as db:
        assert db.execute("SELECT count(*) FROM plays").fetchone()[0] == 0
        assert db.execute("SELECT count(*) FROM sound_events").fetchone()[0] == 0


def test_old_history_signal_is_not_doubled(app_client, monkeypatch, fake_mix):
    client, _ = app_client
    db_path = sound.settings.data_dir / "history.db"
    db_path.parent.mkdir(parents=True, exist_ok=True)
    with music.history_db() as db:
        db.execute(
            "INSERT INTO plays VALUES (?, ?)",
            (1000, json.dumps({"id": "youtube:abcdefghijk", "title": "Song",
                               "artist": "Artist", "duration": 200})),
        )
    monkeypatch.setattr(sound.time, "time", lambda: 1000)
    assert client.post(
        "/api/music/sound/event",
        headers=HEADERS,
        json={"track": play(), "play_id": "same-play", "session": "s1", "played": 40},
    ).is_success

    response = client.post(
        "/api/music/sound/next",
        headers=HEADERS,
        json={"discover": False, "local_only": False},
    )
    assert response.status_code == 200
    events = fake_mix.calls[-1]["events"]
    relevant = [event for event in events if event["key"] == text_match.key("Artist", "Song")]
    assert len(relevant) == 1
    assert relevant[0]["weight"] == 40
    assert relevant[0]["session"] == "s1"


def test_rating_hidden_unhide_and_untrusted_paths(app_client, fake_mix):
    client, _ = app_client
    key = text_match.key("Artist", "Song")
    assert client.post(
        "/api/music/sound/rate",
        headers=HEADERS,
        json={"track": play(relative_path="../../etc/passwd", source_url="http://evil"), "rating": 1},
    ).json() == {"key": key, "rating": 1}

    other_key = text_match.key("Artist", "Other")
    assert client.post(
        "/api/music/sound/rate",
        headers=HEADERS,
        json={"track": play(title="Other"), "rating": -1},
    ).json() == {"key": other_key, "rating": -1}
    hidden = client.get("/api/music/sound/hidden", headers=HEADERS)
    assert hidden.status_code == 200
    assert hidden.json() == [{"key": other_key, "title": "Other", "artist": "Artist"}]

    response = client.post(
        "/api/music/sound/next",
        headers=HEADERS,
        json={"discover": False},
    )
    assert other_key in fake_mix.calls[-1]["exclude"]
    assert response.json()["hidden"] == [
        {"key": other_key, "title": "Other", "artist": "Artist"}
    ]

    assert client.post(
        "/api/music/sound/unhide",
        headers=HEADERS,
        json={"key": other_key},
    ).is_success
    assert client.get("/api/music/sound/hidden", headers=HEADERS).json() == []
    response = client.post("/api/music/sound/next", headers=HEADERS, json={"discover": False})
    assert other_key not in fake_mix.calls[-1]["exclude"]
    assert fake_mix.calls[-1]["ratings"][other_key] == 0

    assert client.post(
        "/api/music/sound/rate",
        headers=HEADERS,
        json={"track": play(title="Other"), "rating": 0},
    ).json()["rating"] == 0
    assert client.get("/api/music/sound/hidden", headers=HEADERS).json() == []


def test_discover_enriches_caches_and_never_sends_local_paths(app_client, monkeypatch, fake_mix):
    client, _ = app_client
    local = make_track("lib1", title="Local Seed", artist="Seed Artist",
                       relative="secret/local/path.mp3")
    followed_track = make_track(
        "lib2", title="Followed Song", artist="Followed Artist",
        relative="followed/song.mp3",
    )
    monkeypatch.setattr(sound, "scan_library", lambda force=False: [local, followed_track])

    async def snapshot():
        return {
            local.relative_path: {
                "source_url": "https://soundcloud.com/artist/local-seed",
                "platform": "soundcloud",
            }
        }, {followed_track.relative_path}

    monkeypatch.setattr(sound, "_db_snapshot", snapshot)
    sc_calls = []

    def sc_related(url, limit):
        sc_calls.append((url, limit))
        return [{
            "id": "soundcloud:123",
            "source": "soundcloud",
            "source_id": "123",
            "source_url": "https://soundcloud.com/other/pick",
            "title": "SC Pick",
            "artist": "Other",
            "duration": 100,
        }]

    monkeypatch.setattr(similar, "soundcloud_related", sc_related)
    monkeypatch.setattr(sound.web_library, "available", lambda: True)
    monkeypatch.setattr(sound.web_library, "library", lambda interval: {
        "connected": True,
        "likes": [{
            "id": "youtube:zzzzzzzzzzz",
            "source": "youtube",
            "source_id": "zzzzzzzzzzz",
            "source_url": "https://www.youtube.com/watch?v=zzzzzzzzzzz",
            "title": "Liked Online",
            "artist": "Online Artist",
            "duration": 150,
        }],
        "playlists": [],
    })
    monkeypatch.setattr(sound.artists, "get_subscriptions", lambda: [{"title": "Followed Artist"}])
    monkeypatch.setattr(sound.youtube_session, "current", lambda: {"account_id": "acc1"})

    seed_key = text_match.key("Seed Artist", "Local Seed")
    response = client.post(
        "/api/music/sound/next",
        headers=HEADERS,
        json={"discover": True, "seed": seed_key, "local_only": False},
    )
    assert response.status_code == 200
    assert sc_calls == [("https://soundcloud.com/artist/local-seed", 20)]
    assert "secret" not in repr(sc_calls)
    keys = {row["key"] for row in response.json()["tracks"]}
    assert text_match.key("Other", "SC Pick") in keys
    assert text_match.key("Online Artist", "Liked Online") in keys
    assert text_match.key("Followed Artist", "Followed Song") in keys

    sent = fake_mix.calls[-1]["tracks"]
    by_key = {fake_mix.key(track): track for track in sent}
    sc_pick = by_key[text_match.key("Other", "SC Pick")]
    assert sc_pick["related"] == [seed_key]
    assert by_key[text_match.key("Online Artist", "Liked Online")]["liked"] is True
    followed = by_key[text_match.key("Followed Artist", "Followed Song")]
    assert followed["followed"] is True and followed["playlist"] is True
    assert sc_pick["relative_path"] is None

    # Повторный запрос берёт результат из кэша.
    assert client.post(
        "/api/music/sound/next",
        headers=HEADERS,
        json={"discover": True, "seed": seed_key},
    ).is_success
    assert len(sc_calls) == 1

    # Смена аккаунта не использует чужой кэш.
    monkeypatch.setattr(sound.youtube_session, "current", lambda: {"account_id": "acc2"})
    assert client.post(
        "/api/music/sound/next",
        headers=HEADERS,
        json={"discover": True, "seed": seed_key},
    ).is_success
    assert len(sc_calls) == 2

    # Явный сброс кэша (вызывается также при смене аккаунта в music.py).
    calls_before = len(sc_calls)
    assert client.post("/api/music/refresh", headers=HEADERS).is_success
    assert client.post(
        "/api/music/sound/next",
        headers=HEADERS,
        json={"discover": True, "seed": seed_key},
    ).is_success
    assert len(sc_calls) == calls_before + 1


def test_discover_charts_fallback_after_empty_radio(app_client, monkeypatch, fake_mix):
    client, _ = app_client
    local = make_track("lib1", title="YT Seed", artist="Artist",
                       relative="Artist/YT Seed.mp3")
    monkeypatch.setattr(sound, "scan_library", lambda force=False: [local])

    async def snapshot():
        return {
            local.relative_path: {
                "source_url": "https://www.youtube.com/watch?v=abcdefghijk",
                "platform": "youtube",
            }
        }, set()

    monkeypatch.setattr(sound, "_db_snapshot", snapshot)
    monkeypatch.setattr(sound.web_library, "available", lambda: False)
    monkeypatch.setattr(sound.artists, "get_subscriptions", lambda: [])
    calls = []

    def catalogue(kind, q, interval):
        calls.append((kind, q))
        if kind == "charts":
            return [{
                "id": "youtube:qqqqqqqqqqq",
                "source": "youtube",
                "source_id": "qqqqqqqqqqq",
                "source_url": "https://www.youtube.com/watch?v=qqqqqqqqqqq",
                "title": "Chart Hit",
                "artist": "Chart Artist",
                "duration": 120,
            }]
        return []

    monkeypatch.setattr(music, "catalogue", catalogue)
    monkeypatch.setattr(sound.youtube_session, "current", lambda: {"account_id": "acc1"})
    response = client.post(
        "/api/music/sound/next",
        headers=HEADERS,
        json={"discover": True, "seed": text_match.key("Artist", "YT Seed")},
    )
    assert response.status_code == 200
    assert ("radio", "abcdefghijk") in calls
    assert ("charts", "") in calls
    keys = {row["key"] for row in response.json()["tracks"]}
    assert text_match.key("Chart Artist", "Chart Hit") in keys


def test_canonical_seed_key_triggers_radio_without_local_candidate(app_client, monkeypatch):
    client, _ = app_client
    monkeypatch.setattr(sound.web_library, "available", lambda: False)
    monkeypatch.setattr(sound.artists, "get_subscriptions", lambda: [])
    monkeypatch.setattr(sound.youtube_session, "current", lambda: {"account_id": "acc1"})
    calls = []

    def catalogue(kind, q, interval):
        calls.append((kind, q))
        if kind == "radio" and q == "abcdefghijk":
            return [{
                "id": "youtube:zzzzzzzzzzz",
                "source": "youtube",
                "source_id": "zzzzzzzzzzz",
                "source_url": "https://www.youtube.com/watch?v=zzzzzzzzzzz",
                "title": "Radio Pick",
                "artist": "Radio Artist",
                "duration": 100,
            }]
        return []

    monkeypatch.setattr(music, "catalogue", catalogue)
    response = client.post(
        "/api/music/sound/next",
        headers=HEADERS,
        json={"discover": True, "seed": "youtube:abcdefghijk"},
    )
    assert response.status_code == 200
    assert ("radio", "abcdefghijk") in calls
    keys = {row["key"] for row in response.json()["tracks"]}
    assert text_match.key("Radio Artist", "Radio Pick") in keys


def test_real_mix_stable_keys_across_library_entry_and_wave(app_client, monkeypatch):
    from app.core import mix as real_mix

    client, _ = app_client
    monkeypatch.setattr(sound, "mix", real_mix)
    track = make_track("lib1")
    monkeypatch.setattr(sound, "scan_library", lambda force=False: [track])

    async def snapshot():
        return {
            track.relative_path: {
                "source_url": "https://www.youtube.com/watch?v=abcdefghijk",
                "platform": "youtube",
            }
        }, set()

    monkeypatch.setattr(sound, "_db_snapshot", snapshot)
    response = client.post(
        "/api/music/sound/next",
        headers=HEADERS,
        json={"discover": False, "local_only": True},
    )
    assert response.status_code == 200
    wave_track = response.json()["tracks"][0]
    expected = "youtube:abcdefghijk"
    assert wave_track["key"] == expected
    assert real_mix.key(wave_track) == expected

    # Старый формат записи библиотеки: id-хеш, без source/source_id, но с source_url.
    rated = client.post(
        "/api/music/sound/rate",
        headers=HEADERS,
        json={
            "track": {
                "id": "lib1",
                "title": "Song",
                "artist": "Artist",
                "relative_path": track.relative_path,
                "source_url": "https://www.youtube.com/watch?v=abcdefghijk",
                "duration": 200,
            },
            "rating": 1,
        },
    )
    assert rated.status_code == 200
    assert rated.json() == {"key": expected, "rating": 1}

    event = client.post(
        "/api/music/sound/event",
        headers=HEADERS,
        json={
            "track": {
                "id": "lib1",
                "title": "Song",
                "artist": "Artist",
                "relative_path": track.relative_path,
                "source_url": "https://www.youtube.com/watch?v=abcdefghijk",
                "duration": 200,
            },
            "play_id": "real-p1",
            "session": "s",
            "played": 200,
        },
    )
    assert event.status_code == 200
    assert event.json()["key"] == expected
    response = client.post(
        "/api/music/sound/next",
        headers=HEADERS,
        json={"discover": False, "local_only": True},
    )
    row = response.json()["tracks"][0]
    assert row["key"] == expected and row["rating"] == 1


def test_network_budget_is_bounded(app_client, monkeypatch):
    client, _ = app_client
    local = make_track("lib1", title="Slow Seed", artist="Artist", relative="slow.mp3")
    monkeypatch.setattr(sound, "scan_library", lambda force=False: [local])

    async def snapshot():
        return {
            local.relative_path: {
                "source_url": "https://www.youtube.com/watch?v=abcdefghijk",
                "platform": "youtube",
            }
        }, set()

    monkeypatch.setattr(sound, "_db_snapshot", snapshot)
    monkeypatch.setattr(sound, "NETWORK_BUDGET", 0.1)
    monkeypatch.setattr(sound.web_library, "available", lambda: False)
    monkeypatch.setattr(sound.artists, "get_subscriptions", lambda: [])
    monkeypatch.setattr(sound.youtube_session, "current", lambda: {"account_id": "acc1"})

    def slow_catalogue(kind, q, interval):
        time.sleep(0.5)
        return []

    monkeypatch.setattr(music, "catalogue", slow_catalogue)
    started = time.monotonic()
    response = client.post(
        "/api/music/sound/next",
        headers=HEADERS,
        json={"discover": True, "seed": text_match.key("Artist", "Slow Seed")},
    )
    elapsed = time.monotonic() - started
    assert response.status_code == 200
    assert elapsed < 0.4


def test_rate_syncs_youtube_like_and_unlike(app_client, monkeypatch):
    client, _ = app_client
    calls = []
    monkeypatch.setattr(sound.youtube_session, "current", lambda: {"account_id": "acc"})
    monkeypatch.setattr(
        sound.artists,
        "set_liked",
        lambda video_id, liked: calls.append((video_id, liked))
        or {"video_id": video_id, "liked": liked},
    )
    key = text_match.key("Artist", "Song")

    liked = client.post(
        "/api/music/sound/rate",
        headers=HEADERS,
        json={"track": play(), "rating": 1},
    )
    assert liked.status_code == 200
    assert liked.json() == {"key": key, "rating": 1}
    assert calls == [("abcdefghijk", True)]
    assert sound._read_sound_tables()[1] == {key: 0}
    assert sound._youtube_likes_map() == {key: "abcdefghijk"}

    unliked = client.post(
        "/api/music/sound/rate",
        headers=HEADERS,
        json={"track": play(), "rating": 0},
    )
    assert unliked.json() == {"key": key, "rating": 0}
    assert calls[-1] == ("abcdefghijk", False)
    assert sound._youtube_likes_map() == {}

    disliked = client.post(
        "/api/music/sound/rate",
        headers=HEADERS,
        json={"track": play(title="Other"), "rating": -1},
    )
    assert disliked.json()["rating"] == -1
    assert calls[-1] == ("abcdefghijk", False)
    other_key = text_match.key("Artist", "Other")
    assert sound._read_sound_tables()[1][other_key] == -1
    assert other_key not in sound._youtube_likes_map()


def test_rate_without_youtube_session_stays_local(app_client, monkeypatch):
    client, _ = app_client
    calls = []
    monkeypatch.setattr(sound.youtube_session, "current", lambda: None)
    monkeypatch.setattr(
        sound.artists,
        "set_liked",
        lambda video_id, liked: calls.append((video_id, liked)),
    )
    key = text_match.key("Artist", "Song")
    rated = client.post(
        "/api/music/sound/rate",
        headers=HEADERS,
        json={"track": play(relative_path="Artist/Album/Song.mp3"), "rating": 1},
    )
    assert rated.status_code == 200
    assert rated.json() == {"key": key, "rating": 1}
    assert calls == []
    assert sound._read_sound_tables()[1][key] == 1
    assert sound._youtube_likes_map() == {}


def test_rate_reports_youtube_failure_and_keeps_local_state(app_client, monkeypatch):
    client, _ = app_client
    monkeypatch.setattr(sound.youtube_session, "current", lambda: {"account_id": "acc"})

    def fail(video_id, liked):
        raise RuntimeError("upstream unavailable")

    monkeypatch.setattr(sound.artists, "set_liked", fail)
    key = text_match.key("Artist", "Song")
    response = client.post(
        "/api/music/sound/rate",
        headers=HEADERS,
        json={"track": play(), "rating": 1},
    )
    assert response.status_code == 502
    assert key not in sound._read_sound_tables()[1]
    assert sound._youtube_likes_map() == {}


def test_account_syncs_youtube_likes_into_mirror_and_music_api_rate(app_client, monkeypatch):
    client, _ = app_client
    key = text_match.key("Online Artist", "Liked Online")
    monkeypatch.setattr(music.web_library, "available", lambda: True)
    likes = [{
        "id": "youtube:zzzzzzzzzzz",
        "source": "youtube",
        "source_id": "zzzzzzzzzzz",
        "source_url": "https://www.youtube.com/watch?v=zzzzzzzzzzz",
        "title": "Liked Online",
        "artist": "Online Artist",
        "duration": 150,
        "thumbnail": "",
    }]
    monkeypatch.setattr(
        music.web_library,
        "library",
        lambda interval: {"connected": True, "likes": likes, "likes_count": 1, "playlists": []},
    )
    response = client.get("/api/music/account", headers=HEADERS)
    assert response.status_code == 200
    assert sound._youtube_likes_map() == {key: "zzzzzzzzzzz"}

    # Downloaded YouTube copy sees the like from YouTube in player/My Sound state.
    local = make_track(
        "lib1", title="Liked Online", artist="Online Artist",
        relative="Online Artist/Album/Song.mp3",
    )
    monkeypatch.setattr(sound, "scan_library", lambda force=False: [local])

    async def snapshot():
        return {
            local.relative_path: {
                "source_url": "https://www.youtube.com/watch?v=zzzzzzzzzzz",
                "platform": "youtube",
            }
        }, set()

    monkeypatch.setattr(sound, "_db_snapshot", snapshot)
    listed = client.post(
        "/api/music/sound/next",
        headers=HEADERS,
        json={"discover": False, "local_only": True},
    )
    row = listed.json()["tracks"][0]
    assert row["key"] == key and row["rating"] == 1

    entries = [{
        "id": local.id,
        "title": "Liked Online",
        "artist": "Online Artist",
        "source_url": "https://www.youtube.com/watch?v=zzzzzzzzzzz",
    }]
    sound.apply_library_ratings(entries)
    assert entries[0]["rating"] == 1

    # A complete empty list means the like was removed on the phone.
    monkeypatch.setattr(
        music.web_library,
        "library",
        lambda interval: {"connected": True, "likes": [], "likes_count": 0, "playlists": []},
    )
    client.get("/api/music/account", headers=HEADERS)
    assert sound._youtube_likes_map() == {}
    listed = client.post(
        "/api/music/sound/next",
        headers=HEADERS,
        json={"discover": False, "local_only": True},
    )
    assert listed.json()["tracks"][0]["rating"] == 0

    # The direct artist/library like endpoint also updates the mirror.
    monkeypatch.setattr(
        music.artists,
        "set_liked",
        lambda video_id, liked: {"video_id": video_id, "liked": liked},
    )
    rated = client.post(
        "/api/music/rate",
        headers=HEADERS,
        json={"video_id": "abcdefghijk", "liked": True},
    )
    assert rated.status_code == 200
    assert sound._youtube_likes_map() == {"youtube:abcdefghijk": "abcdefghijk"}


def test_likes_returns_old_soundcloud_ratings_with_history_metadata(app_client):
    client, _ = app_client
    db_path = sound.settings.data_dir / "history.db"
    db_path.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(db_path) as db:
        db.execute(
            "CREATE TABLE sound_ratings ("
            "key TEXT PRIMARY KEY, rating INTEGER NOT NULL, "
            "title TEXT NOT NULL, artist TEXT NOT NULL, updated_at INTEGER NOT NULL)"
        )
        db.executemany(
            "INSERT INTO sound_ratings VALUES (?, ?, ?, ?, ?)",
            [
                ("soundcloud:999", 1, "Bare Cloud", "Bare Artist", 20),
                ("soundcloud:123", 1, "History Cloud", "History Artist", 30),
                (text_match.key("History Artist", "History Cloud"), 1, "Ignored", "Ignored", 10),
            ],
        )
        db.execute("CREATE TABLE plays (at INTEGER, track TEXT)")
        db.execute(
            "INSERT INTO plays VALUES (?, ?)",
            (
                30,
                json.dumps(
                    {
                        "id": "soundcloud:123",
                        "source": "soundcloud",
                        "source_id": "123",
                        "title": "History Cloud",
                        "artist": "History Artist",
                        "duration": 187.5,
                        "thumbnail": "https://i1.sndcdn.com/artwork.jpg",
                        "source_url": "http://evil.example/track",
                        "relative_path": "../../secret.mp3",
                    }
                ),
            ),
        )

    response = client.get("/api/music/sound/likes", headers=HEADERS)
    assert response.status_code == 200
    rows = {row["key"]: row for row in response.json()["tracks"]}

    bare = rows["soundcloud:999"]
    assert bare["id"] == "soundcloud:999"
    assert bare["title"] == "Bare Cloud" and bare["artist"] == "Bare Artist"
    assert bare["source"] == "soundcloud" and bare["source_id"] == "999"
    assert bare["source_url"] == "https://api.soundcloud.com/tracks/999"
    assert bare["rating"] == 1 and bare["liked"] is True
    assert bare["relative_path"] is None

    enriched = rows["soundcloud:123"]
    assert enriched["source"] == "soundcloud" and enriched["source_id"] == "123"
    assert enriched["source_url"] == "https://api.soundcloud.com/tracks/123"
    assert enriched["duration"] == 187.5
    assert enriched["thumbnail"] == "https://i1.sndcdn.com/artwork.jpg"
    assert enriched["rating"] == 1 and enriched["liked"] is True
    assert enriched["relative_path"] is None
    assert "evil.example" not in repr(response.json())
    assert "secret.mp3" not in repr(response.json())


def test_new_like_saves_metadata_and_disappears_after_unlike(app_client):
    client, _ = app_client
    payload = play(
        title="Cloud Song",
        artist="Cloud Artist",
        id="soundcloud:456",
        source="soundcloud",
        source_id="456",
        source_url="https://soundcloud.com/cloud/song?si=tracking",
        thumbnail="https://i1.sndcdn.com/cover.jpg",
        duration=142.5,
        relative_path="../../secret.mp3",
    )
    rated = client.post(
        "/api/music/sound/rate",
        headers=HEADERS,
        json={"track": payload, "rating": 1},
    )
    assert rated.status_code == 200

    response = client.get("/api/music/sound/likes", headers=HEADERS)
    assert response.status_code == 200
    rows = response.json()["tracks"]
    assert len(rows) == 1
    row = rows[0]
    assert row["title"] == "Cloud Song" and row["artist"] == "Cloud Artist"
    assert row["source"] == "soundcloud" and row["source_id"] == "456"
    assert row["source_url"] == "https://soundcloud.com/cloud/song"
    assert row["thumbnail"] == "https://i1.sndcdn.com/cover.jpg"
    assert row["duration"] == 142.5
    assert row["rating"] == 1 and row["liked"] is True
    assert "relative_path" not in row or row["relative_path"] is None
    assert "secret.mp3" not in repr(response.json())

    with sqlite3.connect(sound.settings.data_dir / "history.db") as db:
        saved = db.execute(
            "SELECT thumbnail, duration, source_url FROM sound_ratings WHERE key = ?",
            (row["key"],),
        ).fetchone()
        assert saved == (
            "https://i1.sndcdn.com/cover.jpg",
            142.5,
            "https://soundcloud.com/cloud/song",
        )

        # A mirror like from another account is neither returned nor modified.
        db.execute(
            "CREATE TABLE IF NOT EXISTS sound_youtube_likes ("
            "key TEXT PRIMARY KEY, video_id TEXT NOT NULL, "
            "title TEXT NOT NULL, artist TEXT NOT NULL, updated_at INTEGER NOT NULL)"
        )
        db.execute(
            "INSERT INTO sound_youtube_likes VALUES (?, ?, ?, ?, ?)",
            ("youtube:zzzzzzzzzzz", "zzzzzzzzzzz", "Mirror", "Account", 1),
        )

    response = client.get("/api/music/sound/likes", headers=HEADERS)
    assert [item["source"] for item in response.json()["tracks"]] == ["soundcloud"]
    with sqlite3.connect(sound.settings.data_dir / "history.db") as db:
        assert db.execute("SELECT count(*) FROM sound_youtube_likes").fetchone()[0] == 1

    assert client.post(
        "/api/music/sound/rate",
        headers=HEADERS,
        json={"track": payload, "rating": 0},
    ).status_code == 200
    assert client.get("/api/music/sound/likes", headers=HEADERS).json() == {"tracks": []}

    assert client.post(
        "/api/music/sound/rate",
        headers=HEADERS,
        json={"track": payload, "rating": 1},
    ).status_code == 200
    assert len(client.get("/api/music/sound/likes", headers=HEADERS).json()["tracks"]) == 1
    assert client.post(
        "/api/music/sound/rate",
        headers=HEADERS,
        json={"track": payload, "rating": -1},
    ).status_code == 200
    assert client.get("/api/music/sound/likes", headers=HEADERS).json() == {"tracks": []}


def test_likes_match_library_for_local_and_downloaded_files(app_client, monkeypatch):
    from app.core import mix as real_mix

    client, _ = app_client
    monkeypatch.setattr(sound, "mix", real_mix)
    local = make_track(
        "lib1", title="Local Song", artist="Local Artist",
        relative="Local Artist/Album/Local Song.mp3",
    )
    downloaded = make_track(
        "lib2", title="Cloud Copy", artist="Cloud Artist",
        relative="Cloud Artist/Album/Cloud Copy.mp3",
    )
    monkeypatch.setattr(sound, "scan_library", lambda force=False: [local, downloaded])

    async def snapshot():
        return {
            downloaded.relative_path: {
                "source_url": "https://soundcloud.com/cloud/copy",
                "platform": "soundcloud",
            }
        }, set()

    monkeypatch.setattr(sound, "_db_snapshot", snapshot)

    local_payload = play(
        title="Local Song",
        artist="Local Artist",
        id=local.id,
        source=None,
        source_id=None,
        source_url="http://evil.example/not-allowed",
        relative_path="../../secret/live.mp3",
    )
    assert client.post(
        "/api/music/sound/rate",
        headers=HEADERS,
        json={"track": local_payload, "rating": 1},
    ).status_code == 200

    downloaded_payload = play(
        title="Cloud Copy",
        artist="Cloud Artist",
        id=downloaded.id,
        source=None,
        source_id=None,
        source_url="https://soundcloud.com/cloud/copy",
        relative_path="../../secret/cloud.mp3",
    )
    assert client.post(
        "/api/music/sound/rate",
        headers=HEADERS,
        json={"track": downloaded_payload, "rating": 1},
    ).status_code == 200

    response = client.get("/api/music/sound/likes", headers=HEADERS)
    assert response.status_code == 200
    rows = {row["key"]: row for row in response.json()["tracks"]}
    row_keys = set(rows)
    assert row_keys

    local_row = rows[local.id]
    assert local_row["relative_path"] == local.relative_path
    assert local_row["source"] == "local" and local_row["source_id"] == local.id
    assert local_row["rating"] == 1 and local_row["liked"] is True

    slug_key = "soundcloud:soundcloud.com/cloud/copy"
    assert slug_key in row_keys
    cloud_row = rows[slug_key]
    assert cloud_row["relative_path"] == downloaded.relative_path
    assert cloud_row["source"] == "soundcloud"
    assert cloud_row["source_id"] == "soundcloud.com/cloud/copy"
    assert cloud_row["source_url"] == "https://soundcloud.com/cloud/copy"
    assert cloud_row["rating"] == 1 and cloud_row["liked"] is True
    assert "evil.example" not in repr(response.json())
    assert "secret/" not in repr(response.json())
