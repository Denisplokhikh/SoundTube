import hashlib
import json

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import music
from app.core import innertube, youtube_session


def test_sapisid_hash_shape():
    value = youtube_session.sapisid_hash("MY_SAPISID", "https://music.youtube.com", timestamp=1700000000)
    digest = hashlib.sha1(b"1700000000 MY_SAPISID https://music.youtube.com").hexdigest()
    assert value == f"SAPISIDHASH 1700000000_{digest}"


def test_clean_cookie_drops_garbage_and_duplicates():
    cookie = youtube_session._clean_cookie(
        "SAPISID=abc; SID=one; bad name=x; SID=two;\r\n PREF=en"
    )
    assert cookie == "SAPISID=abc; SID=two; PREF=en"
    assert youtube_session.cookie_sapisid("SID=one; PREF=x") is None
    with pytest.raises(youtube_session.SessionError):
        youtube_session._clean_cookie("SAPISID=abc\r\nX: y")


def test_validate_cookie_parses_account_and_identity(monkeypatch):
    seen = []

    def reply(request):
        seen.append(request)
        if request.url.path.endswith("/account/account_menu"):
            return httpx.Response(
                200,
                json={
                    "responseContext": {
                        "visitorData": "VISITOR-1",
                        "mainAppWebResponseContext": {"datasyncId": "personal||device"},
                    },
                    "actions": [
                        {
                            "openPopupAction": {
                                "popup": {
                                    "multiPageMenuRenderer": {
                                        "sections": [
                                            {
                                                "activeAccountHeaderRenderer": {
                                                    "accountName": {"runs": [{"text": "Personal channel"}]},
                                                    "channelHandle": {"runs": [{"text": "@personal"}]},
                                                    "accountPhoto": {
                                                        "thumbnails": [
                                                            {"url": "https://example.org/s.jpg"},
                                                            {"url": "https://example.org/b.jpg"},
                                                        ]
                                                    },
                                                    "navigationEndpoint": {
                                                        "browseEndpoint": {"browseId": "UCPERSONAL"}
                                                    },
                                                }
                                            }
                                        ]
                                    }
                                }
                            }
                        }
                    ],
                },
            )
        if request.url.path.endswith("/account/accounts_list"):
            return httpx.Response(
                200,
                json={
                    "actions": [
                        {
                            "getMultiPageMenuAction": {
                                "menu": {
                                    "multiPageMenuRenderer": {
                                        "sections": [
                                            {
                                                "accountSectionListRenderer": {
                                                    "header": {
                                                        "googleAccountHeaderRenderer": {
                                                            "email": {"runs": [{"text": "listener@example.invalid"}]}
                                                        }
                                                    },
                                                    "contents": [
                                                        {
                                                            "accountItemSectionRenderer": {
                                                                "contents": [
                                                                    {
                                                                        "accountItem": {
                                                                            "accountName": {"simpleText": "Brand"},
                                                                            "hasChannel": True,
                                                                            "isSelected": True,
                                                                            "serviceEndpoint": {
                                                                                "selectActiveIdentityEndpoint": {
                                                                                    "supportedTokens": [
                                                                                        {
                                                                                            "datasyncIdToken": {
                                                                                                "datasyncIdToken": "brand-sync||ignored"
                                                                                            }
                                                                                        }
                                                                                    ]
                                                                                }
                                                                            },
                                                                        }
                                                                    }
                                                                ]
                                                            }
                                                        }
                                                    ],
                                                }
                                            }
                                        ]
                                    }
                                }
                            }
                        }
                    ]
                },
            )
        raise AssertionError(request.url)

    transport = httpx.MockTransport(reply)
    cookie = "SAPISID=secret; SID=abc"
    session = youtube_session.validate_cookie(cookie, transport=transport)
    assert session["name"] == "Brand"
    assert session["data_sync_id"] == "brand-sync"
    assert session["visitor_data"] == "VISITOR-1"
    assert session["thumbnail"] == "https://example.org/b.jpg"
    assert session["email"] == "listener@example.invalid"
    assert seen[0].headers["authorization"].startswith("SAPISIDHASH ")
    assert "secret" not in seen[0].headers["authorization"]
    assert seen[0].headers["cookie"] == cookie
    body = json.loads(seen[0].content)
    assert body["context"]["client"]["clientName"] == "WEB_REMIX"
    assert body["context"]["client"]["clientVersion"] == youtube_session.CLIENT_VERSION
    assert seen[0].headers["x-youtube-client-name"] == "67"


def test_validate_cookie_rejects_missing_sapisid():
    with pytest.raises(youtube_session.SessionError):
        youtube_session.validate_cookie("SID=abc; PREF=x")


def test_session_storage_roundtrip(monkeypatch, tmp_path):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    monkeypatch.setattr(
        youtube_session,
        "validate_cookie",
        lambda cookie: {
            "cookie": youtube_session._clean_cookie(cookie),
            "visitor_data": "vd",
            "data_sync_id": "ds",
            "auth_user": "0",
            "name": "Listener",
            "handle": "@listener",
            "email": "a@b.c",
            "thumbnail": "https://example.org/a.jpg",
            "channel_id": "UC1",
        },
    )
    before = youtube_session.status()
    assert before == {"connected": False}
    first = youtube_session.save_from_cookie("SAPISID=secret; SID=x")
    assert first["connected"] and first["name"] == "Listener" and first["generation"] == 1
    assert "cookie" not in first and "secret" not in json.dumps(first)
    second = youtube_session.save_from_cookie("SAPISID=secret2; SID=x")
    assert second["generation"] == 2
    payload = youtube_session.helper_session()
    assert payload == {
        "cookie": "SAPISID=secret2; SID=x",
        "visitorData": "vd",
        "dataSyncId": "ds",
        "authUser": "0",
        "generation": 2,
    }
    youtube_session.clear()
    assert youtube_session.current() is None
    assert youtube_session.status() == {"connected": False}


@pytest.mark.asyncio
async def test_music_session_api_hides_cookie(monkeypatch, tmp_path):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    def fake_validate(cookie):
        clean = youtube_session._clean_cookie(cookie)
        if not youtube_session.cookie_sapisid(clean):
            raise youtube_session.SessionError("В cookie нет SAPISID")
        return {
            "cookie": clean,
            "visitor_data": "vd",
            "data_sync_id": "ds",
            "auth_user": "0",
            "name": "Listener",
            "thumbnail": "https://example.org/a.jpg",
        }

    monkeypatch.setattr(youtube_session, "validate_cookie", fake_validate)

    async def restart():
        return None

    monkeypatch.setattr(innertube, "restart", restart)
    app = FastAPI()
    app.include_router(music.router)
    headers = {"X-SoundTube": "desktop"}
    with TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 9000)) as client:
        assert client.get("/api/music/youtube-session").status_code == 403
        assert client.get("/api/music/youtube-session", headers=headers).json() == {"connected": False}
        response = client.post(
            "/api/music/youtube-session",
            headers=headers,
            json={"cookie": "SAPISID=secret; SID=abc"},
        )
        assert response.status_code == 200
        assert response.json()["connected"] is True
        assert "secret" not in response.text
        assert client.post(
            "/api/music/youtube-session", headers=headers, json={"cookie": "SID=nope"}
        ).status_code == 401
        assert client.delete("/api/music/youtube-session", headers=headers).is_success
        assert youtube_session.current() is None


def test_netscape_cookie_file_for_ytdlp_fallback(monkeypatch, tmp_path):
    from app.core import ytdlp

    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    monkeypatch.setattr(youtube_session.settings, "youtube_cookies", None)
    session = {
        "cookie": "SAPISID=secret; SID=abc",
        "visitor_data": "vd",
        "data_sync_id": "",
        "auth_user": "0",
        "generation": 4,
    }
    (tmp_path / "youtube_session.json").write_text(json.dumps(session), encoding="utf-8")
    jar = youtube_session.netscape_cookie_file()
    assert jar is not None and jar.is_file()
    text = jar.read_text(encoding="utf-8")
    assert "generation 4" in text
    assert ".youtube.com\tTRUE\t/\tTRUE\t" in text
    assert "\tSAPISID\tsecret" in text
    options = ytdlp.base_options("youtube")
    assert options["cookiefile"] == str(jar)
    assert ytdlp.base_options("soundcloud").get("cookiefile") is None
    youtube_session.clear()
    assert not jar.exists()


def test_helper_session_overrides_legacy_jar(monkeypatch, tmp_path):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    session = {
        "cookie": "SAPISID=new; SID=abc",
        "visitor_data": "vd",
        "data_sync_id": "ds",
        "auth_user": "0",
        "generation": 3,
    }
    (tmp_path / "youtube_session.json").write_text(json.dumps(session), encoding="utf-8")
    assert innertube._session_payload() == {
        "cookie": "SAPISID=new; SID=abc",
        "visitorData": "vd",
        "dataSyncId": "ds",
        "authUser": "0",
        "generation": 3,
    }
    youtube_session.clear()
    monkeypatch.setattr(innertube, "_session", lambda: "SAPISID=legacy")
    assert innertube._session_payload()["cookie"] == "SAPISID=legacy"
    assert innertube._session_payload()["visitorData"] == ""
