import json

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import music
from app.core import innertube, online, youtube_session


def test_validation_errors_never_echo_cookie_secret(monkeypatch, tmp_path):
    from fastapi.exceptions import RequestValidationError

    from app.main import validation_error_handler

    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    app = FastAPI()
    app.add_exception_handler(RequestValidationError, validation_error_handler)
    app.include_router(music.router)
    headers = {"X-SoundTube": "desktop"}
    secret = "SECRET-COOKIE-VALUE-" * 10
    with TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 9000)) as client:
        oversized = client.post(
            "/api/music/youtube-session", headers=headers, json={"cookie": secret * 1200}
        )
        assert oversized.status_code == 422
        assert "SECRET" not in oversized.text
        assert "input" not in oversized.text

        wrong_type = client.post(
            "/api/music/youtube-session", headers=headers, json={"cookie": {"token": secret}}
        )
        assert wrong_type.status_code == 422
        assert "SECRET" not in wrong_type.text

        bad_id = client.post(
            "/api/music/youtube-session/accounts/switch",
            headers=headers,
            json={"id": "not-an-account-id"},
        )
        assert bad_id.status_code == 422
        assert "not-an-account-id" not in bad_id.text

        bad_remove = client.delete(
            "/api/music/youtube-session/accounts/../../etc", headers=headers
        )
        assert bad_remove.status_code in (404, 405, 422)


def test_cookie_parser_rejects_non_ascii_and_control_values():
    for bad in ("SAPISID=caf\u00e9", "SAPISID=abc\x7f", "SAPISID=abc\ndef"):
        with pytest.raises(youtube_session.SessionError):
            youtube_session._clean_cookie(bad)


@pytest.mark.asyncio
async def test_clear_stops_helper_before_deleting_and_restarts_after(monkeypatch, tmp_path):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    session = {
        "cookie": "SAPISID=abc; SID=x",
        "visitor_data": "vd",
        "data_sync_id": "ds",
        "auth_user": "0",
        "name": "Listener",
        "channel_id": "UC1",
        "generation": 1,
    }
    (tmp_path / "youtube_session.json").write_text(json.dumps(session), encoding="utf-8")
    events = []

    async def stop():
        events.append(("stop", youtube_session.current() is not None))

    async def start():
        events.append(("start", youtube_session.current() is not None))

    def clear():
        events.append(("clear", None))
        (tmp_path / "youtube_session.json").unlink()

    monkeypatch.setattr(innertube, "available", lambda: True)
    monkeypatch.setattr(innertube, "stop", stop)
    monkeypatch.setattr(innertube, "start", start)
    monkeypatch.setattr(online, "clear_streams", lambda: events.append(("streams", None)))
    monkeypatch.setattr(youtube_session, "clear", clear)
    app = FastAPI()
    app.include_router(music.router)
    with TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 9000)) as client:
        response = client.delete("/api/music/youtube-session", headers={"X-SoundTube": "desktop"})
        assert response.status_code == 200 and response.json() == {"connected": False}
    assert events[0] == ("stop", True)
    assert events[1] == ("clear", None)
    assert events[2] == ("streams", None)
    assert events[3] == ("start", False)
