import json

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import music
from app.core import innertube, online, web_library, youtube_session


def session_for(sapisid, name, channel):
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


def test_account_store_add_switch_remove_and_refresh_guard(monkeypatch, tmp_path):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    first = session_for("s1", "Alice", "UC1")
    second = session_for("s2", "Bob", "UC2")
    current = {"value": first}
    monkeypatch.setattr(youtube_session, "validate_cookie", lambda cookie: dict(current["value"]))

    status = youtube_session.save_from_cookie(first["cookie"])
    alice_id = status["id"]
    assert alice_id.startswith("ga-") and "s1" not in alice_id
    current["value"] = second
    status = youtube_session.save_from_cookie(second["cookie"])
    bob_id = status["id"]
    assert bob_id != alice_id and status["name"] == "Bob"
    accounts = youtube_session.list_accounts()
    assert [a["name"] for a in accounts] == ["Alice", "Bob"]
    assert [a["active"] for a in accounts] == [False, True]

    current["value"] = first
    switched = youtube_session.switch_account(alice_id)
    assert switched["name"] == "Alice" and switched["id"] == alice_id
    assert youtube_session.current()["generation"] == 3
    assert [a["active"] for a in youtube_session.list_accounts()] == [True, False]

    # Refresh with Bob's cookie must be rejected while Alice is active.
    with pytest.raises(youtube_session.AccountMismatchError):
        youtube_session.refresh_from_cookie(second["cookie"])
    assert youtube_session.current()["name"] == "Alice"

    rotated = dict(first, cookie="SAPISID=s1; __Secure-3PAPISID=s1; SID=y; __Secure-3PSIDTS=rotated",
                   visitor_data="VD-Alice-new")
    current["value"] = rotated
    refreshed = youtube_session.refresh_from_cookie(rotated["cookie"])
    assert refreshed["name"] == "Alice" and refreshed["generation"] == 4
    stored = youtube_session.current()
    assert "__Secure-3PSIDTS=rotated" in stored["cookie"] and stored["added_at"] > 0

    assert youtube_session.remove_account(bob_id) is True
    assert [a["name"] for a in youtube_session.list_accounts()] == ["Alice"]
    assert youtube_session.remove_account(alice_id) is True
    assert youtube_session.current() is None
    assert youtube_session.list_accounts() == []


def test_relogin_with_rotated_sapisid_merges_duplicate_account(monkeypatch, tmp_path):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    first = session_for("s1", "Alice", "UC1")
    first["email"] = "alice@example.invalid"
    current = {"value": first}
    monkeypatch.setattr(youtube_session, "validate_cookie", lambda cookie: dict(current["value"]))
    old = youtube_session.save_from_cookie(first["cookie"])
    old_added = youtube_session.list_accounts()[0]["added_at"]
    second = dict(first)
    second["cookie"] = "SAPISID=s2; __Secure-3PAPISID=s2; SID=x"
    current["value"] = second
    new = youtube_session.save_from_cookie(second["cookie"])
    assert new["id"] != old["id"]
    accounts = youtube_session.list_accounts()
    assert len(accounts) == 1 and accounts[0]["id"] == new["id"] and accounts[0]["active"]
    assert accounts[0]["added_at"] == old_added
    youtube_session.clear()


def test_clear_keeps_saved_accounts(monkeypatch, tmp_path):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    first = session_for("s1", "Alice", "UC1")
    monkeypatch.setattr(youtube_session, "validate_cookie", lambda cookie: dict(first))
    youtube_session.save_from_cookie(first["cookie"])
    youtube_session.clear()
    assert youtube_session.current() is None
    accounts = youtube_session.list_accounts()
    assert len(accounts) == 1 and accounts[0]["name"] == "Alice" and not accounts[0]["active"]


@pytest.mark.asyncio
async def test_accounts_api_switch_refresh_guard_and_remove(monkeypatch, tmp_path):
    monkeypatch.setattr(youtube_session.settings, "data_dir", tmp_path)
    first = session_for("s1", "Alice", "UC1")
    second = session_for("s2", "Bob", "UC2")
    current = {"value": first}
    monkeypatch.setattr(youtube_session, "validate_cookie", lambda cookie: dict(current["value"]))
    youtube_session.save_from_cookie(first["cookie"])
    current["value"] = second
    bob_id = youtube_session.save_from_cookie(second["cookie"])["id"]
    alice_id = next(a["id"] for a in youtube_session.list_accounts() if a["name"] == "Alice")

    restarts, clears = [], []

    async def restart():
        restarts.append(True)

    monkeypatch.setattr(innertube, "restart", restart)
    monkeypatch.setattr(online, "clear_streams", lambda: clears.append(True))
    app = FastAPI()
    app.include_router(music.router)
    headers = {"X-SoundTube": "desktop"}
    with TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 9000)) as client:
        listed = client.get("/api/music/youtube-session/accounts", headers=headers).json()["accounts"]
        assert [a["name"] for a in listed] == ["Alice", "Bob"]
        assert "cookie" not in listed[0] and "s2" not in json.dumps(listed)

        # Invalid refresh from another account is a conflict and keeps Bob active.
        response = client.post(
            "/api/music/youtube-session/refresh",
            headers=headers,
            json={"cookie": first["cookie"]},
        )
        assert response.status_code == 409
        assert youtube_session.current()["name"] == "Bob"

        current["value"] = first
        response = client.post(
            "/api/music/youtube-session/accounts/switch",
            headers=headers,
            json={"id": alice_id},
        )
        assert response.status_code == 200 and response.json()["name"] == "Alice"
        assert restarts and clears

        response = client.delete(
            f"/api/music/youtube-session/accounts/{bob_id}", headers=headers
        )
        assert response.status_code == 200
        assert [a["name"] for a in response.json()["accounts"]] == ["Alice"]
    web_library.clear_cache()
    youtube_session.clear()
