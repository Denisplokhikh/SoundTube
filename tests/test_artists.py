import copy
import json

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from ytmusicapi.models.content.enums import LikeStatus

from app.api import music
from app.core import artists, web_library, youtube_session

ARTIST_ID = "UCmMUZbaYdNH0bEd1PAlAqsA"
SECRET = "secret-token"

SAMPLE_ARTIST = {
    "name": "Oasis",
    "description": "Rock band from Manchester",
    "subscribers": "3.86M",
    "monthlyListeners": "29.1M",
    "views": "3.7B views",
    "subscribed": False,
    "channelId": ARTIST_ID,
    "thumbnails": [
        {"url": "https://example.org/small.jpg"},
        {"url": "https://example.org/big.jpg"},
    ],
    "songs": {
        "results": [
            {
                "videoId": "ZrOKjDZOtkA",
                "title": "Wonderwall (Remastered)",
                "artists": [{"name": "Oasis"}],
                "album": {"name": "Morning Glory"},
                "thumbnails": [{"url": "https://example.org/song.jpg"}],
                "duration": "4:19",
                "duration_seconds": 259,
                "likeStatus": "LIKE",
            },
            {"videoId": "bad", "title": "Ignored"},
            {
                "videoId": "bx1Bh8ZvH84",
                "title": "Don't Look Back In Anger",
                "artists": [{"name": "Oasis"}],
                "thumbnails": [{"url": "https://example.org/song2.jpg"}],
                "likeStatus": "INDIFFERENT",
            },
        ]
    },
    "albums": {
        "results": [
            {
                "title": "Morning Glory",
                "browseId": "MPREb_123",
                "thumbnails": [{"url": "https://example.org/album.jpg"}],
                "year": "1995",
                "type": "Album",
            },
            {"title": "Broken row"},
        ]
    },
    "singles": {
        "results": [
            {
                "title": "Stand By Me",
                "browseId": "MPREb_456",
                "thumbnails": [{"url": "https://example.org/single.jpg"}],
                "year": "1997",
                "type": "Single",
            }
        ]
    },
    "playlists": {
        "results": [
            {
                "title": "Oasis Mix",
                "playlistId": "PL123",
                "thumbnails": [{"url": "https://example.org/pl.jpg"}],
            }
        ]
    },
    "related": {
        "results": [
            {
                "browseId": "UCt2KxZpY5D__kapeQ8cauQw",
                "title": "The Verve",
                "subscribers": "450K",
            }
        ]
    },
}


class FakeApi:
    def __init__(self, artist=None):
        self.artist = copy.deepcopy(artist or SAMPLE_ARTIST)
        self.calls = []
        self.artist_error = None
        self.subscribe_error = None
        self.rate_error = None

    def get_artist(self, channel_id):
        self.calls.append(("get_artist", channel_id))
        if self.artist_error:
            raise self.artist_error
        if channel_id == "MPLAlegacy":
            return {
                "name": "Legacy artist",
                "channelId": "UCrealchannel",
                "thumbnails": [],
                "songs": {"results": []},
                "subscribed": False,
            }
        return copy.deepcopy(self.artist)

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

    def rate_song(self, video_id, rating):
        self.calls.append(("rate_song", video_id, rating))
        if self.rate_error:
            raise self.rate_error
        return {"ok": True}

    def get_channel(self, channel_id):
        self.calls.append(("get_channel", channel_id))
        if channel_id != "UCuploader123":
            raise KeyError("musicImmersiveHeaderRenderer")
        return {
            "title": "RessyMusic",
            "thumbnails": [
                {"url": "https://example.org/res-small.jpg"},
                {"url": "https://example.org/res.jpg"},
            ],
            "videos": {
                "results": [
                    {
                        "title": "RessyMusic- Late Summer Shore",
                        "videoId": "4C_16B9GsJA",
                        "artists": [{"name": "RessyMusic"}],
                        "thumbnails": [{"url": "https://example.org/song1.jpg"}],
                    }
                ]
            },
        }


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
    (tmp_path / "youtube_session.json").write_text(json.dumps(session), encoding="utf-8")
    return session


@pytest.fixture(autouse=True)
def _clean():
    artists.clear_cache()
    web_library.clear_cache()
    music.catalogue.cache_clear()
    yield
    artists.clear_cache()
    web_library.clear_cache()
    music.catalogue.cache_clear()


def client():
    app = FastAPI()
    app.include_router(music.router)
    return TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 9000))


HEADERS = {"X-SoundTube": "desktop"}


def test_artist_mapping_uses_map_track_and_handles_missing_sections(monkeypatch, tmp_path):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    write_session(tmp_path)
    fake = FakeApi()
    monkeypatch.setattr(web_library, "client", lambda: fake)

    result = artists.get_artist(ARTIST_ID)
    assert result["browse_id"] == ARTIST_ID
    assert result["channel_id"] == ARTIST_ID
    assert result["name"] == "Oasis"
    assert result["thumbnail"] == "https://example.org/big.jpg"
    assert result["thumbnails"] == [
        "https://example.org/small.jpg",
        "https://example.org/big.jpg",
    ]
    assert result["description"] == "Rock band from Manchester"
    assert result["subscribers"] == "3.86M"
    assert result["monthly_listeners"] == "29.1M"
    assert result["views"] == "3.7B views"
    assert result["subscribed"] is False

    assert result["songs"][0] == {
        "id": "youtube:ZrOKjDZOtkA",
        "source": "youtube",
        "source_id": "ZrOKjDZOtkA",
        "source_url": "https://www.youtube.com/watch?v=ZrOKjDZOtkA",
        "title": "Wonderwall (Remastered)",
        "artist": "Oasis",
        "duration": 259,
        "thumbnail": "https://example.org/song.jpg",
        "liked": True,
    }
    assert len(result["songs"]) == 2
    assert result["songs"][1]["liked"] is False
    assert result["songs"][1]["artist"] == "Oasis"

    assert result["albums"] == [
        {
            "browse": "MPREb_123",
            "kind": "album",
            "title": "Morning Glory",
            "thumbnail": "https://example.org/album.jpg",
            "year": "1995",
            "type": "Album",
        }
    ]
    assert result["singles"][0]["browse"] == "MPREb_456"
    assert result["singles"][0]["kind"] == "album"
    assert result["playlists"] == [
        {
            "browse": "PL123",
            "kind": "playlist",
            "title": "Oasis Mix",
            "thumbnail": "https://example.org/pl.jpg",
        }
    ]
    assert result["related"] == [
        {
            "browse": "UCt2KxZpY5D__kapeQ8cauQw",
            "kind": "artist",
            "title": "The Verve",
            "thumbnail": "",
            "subscribers": "450K",
        }
    ]
    serialized = json.dumps(result)
    assert SECRET not in serialized and "cookie" not in serialized

    # Missing optional sections map to safe empty values.
    fake.artist = {"name": "Minimal", "channelId": "UCminimal"}
    artists.clear_cache()
    minimal = artists.get_artist("UCminimal")
    assert minimal["thumbnail"] == ""
    assert minimal["songs"] == [] and minimal["albums"] == [] and minimal["playlists"] == []
    assert minimal["subscribed"] is False


def test_channel_uploader_falls_back_to_channel_page(monkeypatch, tmp_path):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    write_session(tmp_path)
    fake = FakeApi()
    fake.artist_error = KeyError("musicImmersiveHeaderRenderer")
    monkeypatch.setattr(web_library, "client", lambda: fake)

    result = artists.get_artist("UCuploader123")
    assert result["browse_id"] == "UCuploader123"
    assert result["channel_id"] == "UCuploader123"
    assert result["name"] == "RessyMusic"
    assert result["thumbnail"] == "https://example.org/res.jpg"
    assert result["subscribed"] is False
    assert [song["source_id"] for song in result["songs"]] == ["4C_16B9GsJA"]
    assert result["songs"][0]["title"] == "RessyMusic- Late Summer Shore"
    assert result["songs"][0]["artist"] == "RessyMusic"
    assert ("get_channel", "UCuploader123") in fake.calls


def test_artist_cache_is_keyed_by_session_generation(monkeypatch, tmp_path):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    write_session(tmp_path, generation=1)
    fake = FakeApi()
    monkeypatch.setattr(web_library, "client", lambda: fake)

    assert artists.get_artist(ARTIST_ID)["name"] == "Oasis"
    assert artists.get_artist(ARTIST_ID)["name"] == "Oasis"
    assert [call for call in fake.calls if call[0] == "get_artist"] == [
        ("get_artist", ARTIST_ID)
    ]

    write_session(tmp_path, generation=2)
    artists.get_artist(ARTIST_ID)
    assert len([call for call in fake.calls if call[0] == "get_artist"]) == 2

    artists.clear_cache()
    artists.get_artist(ARTIST_ID)
    assert len([call for call in fake.calls if call[0] == "get_artist"]) == 3


def test_subscribe_and_unsubscribe_use_web_session_and_clear_cache(monkeypatch, tmp_path):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    write_session(tmp_path)
    fake = FakeApi()
    monkeypatch.setattr(web_library, "client", lambda: fake)

    artists.get_artist(ARTIST_ID)
    assert fake.calls == [("get_artist", ARTIST_ID)]
    subscribed = artists.set_subscribed(ARTIST_ID, True)
    assert subscribed == {
        "browse_id": ARTIST_ID,
        "channel_id": ARTIST_ID,
        "subscribed": True,
    }
    assert fake.calls[-1] == ("subscribe_artist", ARTIST_ID)
    assert len([call for call in fake.calls if call[0] == "get_artist"]) == 1

    # Cache was cleared, and the local override reflects the mutation immediately even
    # while the upstream browse response still says subscribed: false.
    refreshed = artists.get_artist(ARTIST_ID)
    assert refreshed["subscribed"] is True
    assert len([call for call in fake.calls if call[0] == "get_artist"]) == 2

    unsubscribed = artists.set_subscribed(ARTIST_ID, False)
    assert unsubscribed["subscribed"] is False
    assert fake.calls[-1] == ("unsubscribe_artists", [ARTIST_ID])
    assert artists.get_artist(ARTIST_ID)["subscribed"] is False


def test_subscribe_resolves_legacy_mpla_browse_id_to_channel(monkeypatch, tmp_path):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    write_session(tmp_path)
    fake = FakeApi()
    monkeypatch.setattr(web_library, "client", lambda: fake)

    result = artists.set_subscribed("MPLAlegacy", True)
    assert result["channel_id"] == "UCrealchannel"
    assert ("subscribe_artist", "UCrealchannel") in fake.calls
    assert fake.calls[0] == ("get_artist", "MPLAlegacy")


def test_like_unlike_validation_and_mutations(monkeypatch, tmp_path):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    write_session(tmp_path)
    fake = FakeApi()
    monkeypatch.setattr(web_library, "client", lambda: fake)

    liked = artists.set_liked("ZrOKjDZOtkA", True)
    assert liked == {"video_id": "ZrOKjDZOtkA", "liked": True}
    assert fake.calls[-1][0] == "rate_song"
    assert fake.calls[-1][1] == "ZrOKjDZOtkA"
    assert fake.calls[-1][2] == LikeStatus.LIKE
    # The artist read cache was invalidated by the mutation.
    artists.get_artist(ARTIST_ID)
    assert len([call for call in fake.calls if call[0] == "get_artist"]) == 1
    # The like override applies to the song even though SAMPLE_ARTIST has INDIFFERENT.
    # (Track 2 is INDIFFERENT upstream; after toggling it must reflect liked state.)
    artists.set_liked("bx1Bh8ZvH84", True)
    refreshed = artists.get_artist(ARTIST_ID)
    second = next(track for track in refreshed["songs"] if track["source_id"] == "bx1Bh8ZvH84")
    assert second["liked"] is True

    unliked = artists.set_liked("bx1Bh8ZvH84", False)
    assert unliked == {"video_id": "bx1Bh8ZvH84", "liked": False}
    assert fake.calls[-1][2] == LikeStatus.INDIFFERENT
    refreshed = artists.get_artist(ARTIST_ID)
    second = next(track for track in refreshed["songs"] if track["source_id"] == "bx1Bh8ZvH84")
    assert second["liked"] is False

    with pytest.raises(ValueError):
        artists.set_liked("short", True)
    with pytest.raises(ValueError):
        artists.set_subscribed("bad.id", True)


def test_search_artists_maps_browse_id_and_title(monkeypatch):
    class CatalogApi:
        def search(self, q, filter=None, limit=15):
            assert q == "Oasis" and filter == "artists" and limit == 15
            return [
                {
                    "artist": "Oasis",
                    "browseId": ARTIST_ID,
                    "thumbnails": [{"url": "https://example.org/a.jpg"}],
                    "subscribers": "3.86M",
                },
                {"artist": "No browse id", "thumbnails": []},
                {
                    "title": "Weird title",
                    "browseId": "UCother",
                    "thumbnails": [{"url": "https://example.org/b.jpg"}],
                },
            ]

    monkeypatch.setattr(music, "YTMusic", lambda **kwargs: CatalogApi())
    rows = music.catalogue("artists", "Oasis", 0)
    assert rows == [
        {
            "browse": ARTIST_ID,
            "kind": "artist",
            "title": "Oasis",
            "thumbnail": "https://example.org/a.jpg",
            "subscribers": "3.86M",
        },
        {
            "browse": "UCother",
            "kind": "artist",
            "title": "Weird title",
            "thumbnail": "https://example.org/b.jpg",
        },
    ]


def test_artist_api_local_guard_and_validation(monkeypatch, tmp_path):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    write_session(tmp_path)
    fake = FakeApi()
    monkeypatch.setattr(web_library, "client", lambda: fake)

    with client() as c:
        path = f"/api/music/artist/{ARTIST_ID}"
        assert c.get(path).status_code == 403
        assert c.post(f"{path}/subscribe", json={"subscribed": True}).status_code == 403
        assert c.post("/api/music/rate", json={"video_id": "abcdefgh123", "liked": True}).status_code == 403
        assert c.get(path, headers={**HEADERS, "Origin": "http://evil.example"}).status_code == 403

        assert c.get(path, headers=HEADERS).status_code == 200
        assert c.get(path, headers=HEADERS).json()["name"] == "Oasis"

        assert c.get("/api/music/artist/bad.id", headers=HEADERS).status_code == 422
        assert c.get("/api/music/artist/" + "a" * 129, headers=HEADERS).status_code == 422
        assert c.post("/api/music/artist/bad.id/subscribe", headers=HEADERS,
                      json={"subscribed": True}).status_code == 422
        assert c.post(f"{path}/subscribe", headers=HEADERS,
                      json={"subscribed": "not-bool?"}).status_code == 422
        assert c.post(f"{path}/subscribe", headers=HEADERS, json={}).status_code == 422

        for bad_video in ("short", "abcdefgh1234", "abcdefgh12!", ""):
            assert c.post("/api/music/rate", headers=HEADERS,
                          json={"video_id": bad_video, "liked": True}).status_code == 422
        assert c.post("/api/music/rate", headers=HEADERS,
                      json={"liked": True}).status_code == 422
        assert c.post("/api/music/rate", headers=HEADERS,
                      json={"video_id": "abcdefgh123"}).status_code == 422

    outside_app = FastAPI()
    outside_app.include_router(music.router)
    with TestClient(outside_app, base_url="http://127.0.0.1", client=("192.168.1.7", 9000)) as outside:
        assert outside.get(f"/api/music/artist/{ARTIST_ID}", headers=HEADERS).status_code == 403
        assert outside.post("/api/music/rate", headers=HEADERS,
                            json={"video_id": "abcdefgh123", "liked": True}).status_code == 403


def test_artist_api_requires_session_and_hides_upstream_errors(monkeypatch, tmp_path):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    path = f"/api/music/artist/{ARTIST_ID}"
    with pytest.raises(HTTPException) as exc:
        artists.get_artist(ARTIST_ID)
    assert exc.value.status_code == 401
    with client() as c:
        for response in (
            c.get(path, headers=HEADERS),
            c.post(f"{path}/subscribe", headers=HEADERS, json={"subscribed": True}),
            c.post("/api/music/rate", headers=HEADERS,
                   json={"video_id": "abcdefgh123", "liked": True}),
        ):
            assert response.status_code == 401
            assert SECRET not in response.text

    write_session(tmp_path)
    fake = FakeApi()
    fake.artist_error = RuntimeError("upstream failure " + SECRET)
    monkeypatch.setattr(web_library, "client", lambda: fake)
    with client() as c:
        response = c.get(path, headers=HEADERS)
        assert response.status_code == 502
        assert response.json()["detail"] == "Не удалось загрузить страницу исполнителя"
        assert SECRET not in response.text and "upstream failure" not in response.text

        fake.subscribe_error = RuntimeError("upstream failure " + SECRET)
        for body in ({"subscribed": True}, {"subscribed": False}):
            response = c.post(f"{path}/subscribe", headers=HEADERS, json=body)
            assert response.status_code == 502
            assert response.json()["detail"] == "Не удалось изменить подписку на исполнителя"
            assert SECRET not in response.text and "upstream failure" not in response.text

        fake.rate_error = RuntimeError("upstream failure " + SECRET)
        response = c.post("/api/music/rate", headers=HEADERS,
                          json={"video_id": "abcdefgh123", "liked": True})
        assert response.status_code == 502
        assert response.json()["detail"] == "Не удалось изменить оценку трека"
        assert SECRET not in response.text and "upstream failure" not in response.text


def test_artist_api_success_flow(monkeypatch, tmp_path):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    write_session(tmp_path)
    fake = FakeApi()
    monkeypatch.setattr(web_library, "client", lambda: fake)

    with client() as c:
        info = c.get(f"/api/music/artist/{ARTIST_ID}", headers=HEADERS)
        assert info.status_code == 200
        data = info.json()
        assert data["name"] == "Oasis" and data["browse_id"] == ARTIST_ID

        sub = c.post(f"/api/music/artist/{ARTIST_ID}/subscribe", headers=HEADERS,
                     json={"subscribed": True})
        assert sub.status_code == 200
        assert sub.json()["subscribed"] is True
        assert fake.calls[-1] == ("subscribe_artist", ARTIST_ID)

        unsub = c.post(f"/api/music/artist/{ARTIST_ID}/subscribe", headers=HEADERS,
                       json={"subscribed": False})
        assert unsub.status_code == 200 and unsub.json()["subscribed"] is False
        assert fake.calls[-1] == ("unsubscribe_artists", [ARTIST_ID])

        rate = c.post("/api/music/rate", headers=HEADERS,
                      json={"video_id": "abcdefgh123", "liked": True})
        assert rate.status_code == 200 and rate.json() == {
            "video_id": "abcdefgh123",
            "liked": True,
        }
        assert fake.calls[-1][2] == LikeStatus.LIKE
        unlike = c.post("/api/music/rate", headers=HEADERS,
                        json={"video_id": "abcdefgh123", "liked": False})
        assert unlike.status_code == 200 and fake.calls[-1][2] == LikeStatus.INDIFFERENT
