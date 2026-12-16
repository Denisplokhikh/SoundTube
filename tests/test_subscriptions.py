import copy
import json

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from app.api import music
from app.core import artists, web_library, youtube_session

ARTIST_ID = "UCmMUZbaYdNH0bEd1PAlAqsA"
TITLE_ID = "UCtitleonly000000000"
CHANNEL_ONLY_ID = "UCchannelonly00000000"
PRECEDENCE_ID = "UCprecedence000000000"
NEW_ARTIST_ID = "UCnewartist000000000000"
SECRET = "secret-token"

SAMPLE_ROWS = [
    {
        "browseId": ARTIST_ID,
        "artist": "Oasis",
        "subscribers": "3.86M",
        "thumbnails": [
            {"url": "https://example.org/oasis-small.jpg"},
            {"url": "https://example.org/oasis-big.jpg"},
            {"width": 544},
        ],
    },
    {
        "browseId": TITLE_ID,
        "title": "Title Only Artist",
        "subscribers": "",
        "thumbnails": [
            {"url": "https://example.org/title-first.jpg"},
            {"url": "https://example.org/title-last.jpg"},
        ],
    },
    {
        "channelId": CHANNEL_ONLY_ID,
        "name": "Name Only Artist",
        "subscribers": 42,
        "thumbnails": [],
    },
    {
        "browseId": PRECEDENCE_ID,
        "artist": "Artist Precedence",
        "title": "Lesser Title",
        "name": "Lesser Name",
        "thumbnails": [{"url": "https://example.org/precedence.jpg"}],
    },
    {"artist": "Missing Browse", "thumbnails": []},
    {"browseId": "bad.id", "artist": "Invalid Browse", "thumbnails": []},
    {"browseId": "x", "artist": "Short Browse", "thumbnails": []},
    {
        "browseId": "UCmissingtitle000000000",
        "subscribers": "1M",
        "thumbnails": [{"url": "https://example.org/no-title.jpg"}],
    },
    {
        "browseId": "UCemptytitle000000000",
        "artist": "",
        "title": "",
        "name": "",
        "thumbnails": [],
    },
]

EXPECTED_SAMPLE = [
    {
        "browse": ARTIST_ID,
        "kind": "artist",
        "title": "Oasis",
        "thumbnail": "https://example.org/oasis-big.jpg",
        "subscribers": "3.86M",
    },
    {
        "browse": TITLE_ID,
        "kind": "artist",
        "title": "Title Only Artist",
        "thumbnail": "https://example.org/title-last.jpg",
    },
    {
        "browse": CHANNEL_ONLY_ID,
        "kind": "artist",
        "title": "Name Only Artist",
        "thumbnail": "",
    },
    {
        "browse": PRECEDENCE_ID,
        "kind": "artist",
        "title": "Artist Precedence",
        "thumbnail": "https://example.org/precedence.jpg",
    },
]


class FakeApi:
    def __init__(self, rows=None):
        self.rows = copy.deepcopy(SAMPLE_ROWS if rows is None else rows)
        self.extra_artists = {}
        self.calls = []
        self.subscriptions_error = None
        self.artist_error = None
        self.subscribe_error = None

    def get_library_subscriptions(self, limit=None):
        self.calls.append(("get_library_subscriptions", limit))
        if self.subscriptions_error:
            raise self.subscriptions_error
        return copy.deepcopy(self.rows)

    def get_artist(self, channel_id):
        self.calls.append(("get_artist", channel_id))
        if self.artist_error:
            raise self.artist_error
        if channel_id in self.extra_artists:
            return copy.deepcopy(self.extra_artists[channel_id])
        return {
            "name": f"Artist {channel_id}",
            "channelId": channel_id,
            "subscribers": "",
            "thumbnails": [],
            "songs": {"results": []},
            "subscribed": False,
        }

    def subscribe_artist(self, channel_id):
        self.calls.append(("subscribe_artist", channel_id))
        if self.subscribe_error:
            raise self.subscribe_error
        return {"ok": True}

    def unsubscribe_artists(self, channel_ids):
        self.calls.append(("unsubscribe_artists", list(channel_ids)))
        if self.subscribe_error:
            raise self.subscribe_error
        return {"ok": True}


def write_session(tmp_path, **overrides):
    session = {
        "cookie": f"SAPISID={SECRET}; SID=x",
        "visitor_data": "VD",
        "data_sync_id": "ds",
        "auth_user": "0",
        "account_id": "ga-" + "a" * 32,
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


def connect(monkeypatch, tmp_path, fake, **session_overrides):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    session = write_session(tmp_path, **session_overrides)
    monkeypatch.setattr(web_library, "client", lambda: fake)
    return session


def subscription_calls(fake):
    return [call for call in fake.calls if call[0] == "get_library_subscriptions"]


def client():
    app = FastAPI()
    app.include_router(music.router)
    return TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 9000))


HEADERS = {"X-SoundTube": "desktop"}


@pytest.fixture(autouse=True)
def _clean():
    artists.clear_cache()
    web_library.clear_cache()
    music.catalogue.cache_clear()
    yield
    artists.clear_cache()
    web_library.clear_cache()
    music.catalogue.cache_clear()


def test_get_subscriptions_maps_rows_filters_invalid_and_uses_limit_none(
    monkeypatch, tmp_path
):
    fake = FakeApi()
    connect(monkeypatch, tmp_path, fake)

    result = artists.get_subscriptions()
    assert result == EXPECTED_SAMPLE
    assert fake.calls == [("get_library_subscriptions", None)]
    serialized = json.dumps(result, ensure_ascii=False)
    assert SECRET not in serialized and "cookie" not in serialized


def test_get_subscriptions_requires_session(monkeypatch, tmp_path):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    fake = FakeApi()
    monkeypatch.setattr(web_library, "client", lambda: fake)

    with pytest.raises(HTTPException) as exc:
        artists.get_subscriptions()
    assert exc.value.status_code == 401
    assert fake.calls == []

    with client() as c:
        response = c.get("/api/music/subscriptions", headers=HEADERS)
        assert response.status_code == 401
        assert SECRET not in response.text
    assert fake.calls == []


def test_get_subscriptions_cache_is_keyed_by_generation_and_invalidated(
    monkeypatch, tmp_path
):
    fake = FakeApi()
    connect(monkeypatch, tmp_path, fake, generation=1)

    first = artists.get_subscriptions()
    second = artists.get_subscriptions()
    assert first == second == EXPECTED_SAMPLE
    assert len(subscription_calls(fake)) == 1

    # A new session generation uses a fresh cache key.
    write_session(tmp_path, generation=2)
    artists.get_subscriptions()
    assert len(subscription_calls(fake)) == 2

    artists.clear_cache()
    artists.get_subscriptions()
    assert len(subscription_calls(fake)) == 3

    # Mutations invalidate the subscriptions cache as well.
    artists.set_subscribed(ARTIST_ID, True)
    assert ("subscribe_artist", ARTIST_ID) in fake.calls
    before_artist_reads = len(
        [call for call in fake.calls if call[0] == "get_artist"]
    )
    refreshed = artists.get_subscriptions()
    assert len(subscription_calls(fake)) == 4
    assert len([call for call in fake.calls if call[0] == "get_artist"]) == (
        before_artist_reads
    )
    assert any(row["browse"] == ARTIST_ID for row in refreshed)
    assert [row for row in refreshed if row["browse"] == ARTIST_ID] == [
        EXPECTED_SAMPLE[0]
    ]


def test_get_subscriptions_unsubscribe_override_filters_upstream_artists(
    monkeypatch, tmp_path
):
    fake = FakeApi()
    connect(monkeypatch, tmp_path, fake)

    initial = artists.get_subscriptions()
    assert {row["browse"] for row in initial} == {
        ARTIST_ID,
        TITLE_ID,
        CHANNEL_ONLY_ID,
        PRECEDENCE_ID,
    }
    assert len(subscription_calls(fake)) == 1

    artists.set_subscribed(ARTIST_ID, False)
    assert ("unsubscribe_artists", [ARTIST_ID]) in fake.calls
    after_artist = artists.get_subscriptions()
    assert len(subscription_calls(fake)) == 2
    assert {row["browse"] for row in after_artist} == {
        TITLE_ID,
        CHANNEL_ONLY_ID,
        PRECEDENCE_ID,
    }

    # A row identified only by channelId is matched by channel id override too.
    artists.set_subscribed(CHANNEL_ONLY_ID, False)
    assert ("unsubscribe_artists", [CHANNEL_ONLY_ID]) in fake.calls
    after_channel = artists.get_subscriptions()
    assert len(subscription_calls(fake)) == 3
    assert {row["browse"] for row in after_channel} == {TITLE_ID, PRECEDENCE_ID}


def test_get_subscriptions_subscribe_override_adds_missing_artist(
    monkeypatch, tmp_path
):
    fake = FakeApi()
    fake.extra_artists[NEW_ARTIST_ID] = {
        "name": "New Artist",
        "channelId": NEW_ARTIST_ID,
        "subscribers": "12K",
        "thumbnails": [
            {"url": "https://example.org/new-small.jpg"},
            {"url": "https://example.org/new-big.jpg"},
        ],
        "songs": {"results": []},
    }
    session = connect(monkeypatch, tmp_path, fake)
    key = artists._session_key(session)
    artists._subscription_overrides[f"{key}:{ARTIST_ID}"] = True
    artists._subscription_overrides[f"{key}:{NEW_ARTIST_ID}"] = True

    result = artists.get_subscriptions()
    assert [row for row in result if row["browse"] == ARTIST_ID] == [
        EXPECTED_SAMPLE[0]
    ]
    added = [row for row in result if row["browse"] == NEW_ARTIST_ID]
    assert added == [
        {
            "browse": NEW_ARTIST_ID,
            "kind": "artist",
            "title": "New Artist",
            "thumbnail": "https://example.org/new-big.jpg",
            "subscribers": "12K",
        }
    ]
    assert len(result) == len(EXPECTED_SAMPLE) + 1
    assert [call for call in fake.calls if call[0] == "get_artist"] == [
        ("get_artist", NEW_ARTIST_ID)
    ]


def test_get_subscriptions_ignores_get_artist_failure_for_missing_override(
    monkeypatch, tmp_path
):
    fake = FakeApi(rows=[copy.deepcopy(SAMPLE_ROWS[0])])
    session = connect(monkeypatch, tmp_path, fake)
    key = artists._session_key(session)
    artists._subscription_overrides[f"{key}:{NEW_ARTIST_ID}"] = True
    fake.artist_error = RuntimeError("upstream get_artist failed " + SECRET)

    result = artists.get_subscriptions()
    assert result == [EXPECTED_SAMPLE[0]]
    assert ("get_artist", NEW_ARTIST_ID) in fake.calls
    assert SECRET not in json.dumps(result, ensure_ascii=False)


def test_get_subscriptions_returns_deep_copy(monkeypatch, tmp_path):
    fake = FakeApi()
    connect(monkeypatch, tmp_path, fake)

    first = artists.get_subscriptions()
    original = copy.deepcopy(first)
    first[0]["browse"] = "tampered"
    first[0]["title"] = "Tampered"
    first.append(
        {"browse": "UCevil", "kind": "artist", "title": "Evil", "thumbnail": ""}
    )
    first.clear()

    second = artists.get_subscriptions()
    assert second == original
    assert len(subscription_calls(fake)) == 1


def test_subscriptions_api_guard_and_success(monkeypatch, tmp_path):
    fake = FakeApi()
    connect(monkeypatch, tmp_path, fake)

    with client() as c:
        assert c.get("/api/music/subscriptions").status_code == 403
        assert (
            c.get(
                "/api/music/subscriptions", headers={"X-SoundTube": "web"}
            ).status_code
            == 403
        )
        assert (
            c.get(
                "/api/music/subscriptions",
                headers={**HEADERS, "Origin": "http://evil.example"},
            ).status_code
            == 403
        )

        response = c.get("/api/music/subscriptions", headers=HEADERS)
        assert response.status_code == 200
        assert response.json() == {"artists": EXPECTED_SAMPLE}
        assert SECRET not in response.text and "cookie" not in response.text
        assert len(subscription_calls(fake)) == 1

        # Matching Origin/Host is allowed and the cached list is reused.
        cached = c.get(
            "/api/music/subscriptions",
            headers={**HEADERS, "Origin": "http://127.0.0.1"},
        )
        assert cached.status_code == 200
        assert cached.json() == {"artists": EXPECTED_SAMPLE}
        assert len(subscription_calls(fake)) == 1

    outside_app = FastAPI()
    outside_app.include_router(music.router)
    with TestClient(
        outside_app, base_url="http://127.0.0.1", client=("192.168.1.7", 9000)
    ) as outside:
        assert (
            outside.get("/api/music/subscriptions", headers=HEADERS).status_code
            == 403
        )
    assert len(subscription_calls(fake)) == 1


def test_subscriptions_api_hides_upstream_errors(monkeypatch, tmp_path):
    fake = FakeApi()
    connect(monkeypatch, tmp_path, fake)
    fake.subscriptions_error = RuntimeError("upstream failure " + SECRET)

    with client() as c:
        response = c.get("/api/music/subscriptions", headers=HEADERS)
        assert response.status_code == 502
        assert response.json()["detail"] == "Не удалось загрузить подписки"
        assert SECRET not in response.text
        assert "upstream failure" not in response.text

        fake.subscriptions_error = None
        recovered = c.get("/api/music/subscriptions", headers=HEADERS)
        assert recovered.status_code == 200
        assert recovered.json() == {"artists": EXPECTED_SAMPLE}
