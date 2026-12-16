"""Persistent YouTube web session (cookie) used for authenticated InnerTube playback.

The login webview in the Tauri shell captures the Google/YouTube cookies for
music.youtube.com and hands the Cookie header to the local sidecar. This module
validates that cookie against InnerTube (WEB_REMIX account menu), resolves the
delegated channel identity (dataSyncId) and keeps the session on disk. Secrets
never leave the sidecar through the status endpoint.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import threading
import time
from pathlib import Path

import httpx
from fastapi import HTTPException

from app.config import settings

ORIGIN = "https://music.youtube.com"
API_BASE = ORIGIN + "/youtubei/v1/"
CLIENT_NAME = "WEB_REMIX"
CLIENT_VERSION = "1.20260213.01.00"
CLIENT_ID = "67"
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) "
    "Gecko/20100101 Firefox/140.0"
)
SAPISID_NAMES = ("SAPISID", "__Secure-3PAPISID", "__Secure-1PAPISID")

_lock = threading.RLock()


class SessionError(ValueError):
    """The supplied cookie could not be validated as a YouTube session."""


class AccountMismatchError(SessionError):
    """The refreshed cookie belongs to another Google account than the active one."""


def _clean_cookie(raw: str) -> str:
    if not raw:
        raise SessionError("Пустая cookie-сессия")
    pairs: list[tuple[str, str]] = []
    seen: dict[str, int] = {}
    for part in raw.split(";"):
        part = part.strip()
        if not part or "=" not in part:
            continue
        name, value = part.split("=", 1)
        name, value = name.strip(), value.strip()
        if any(ord(ch) < 32 or ord(ch) > 126 for ch in name + value):
            raise SessionError("Некорректная cookie-сессия")
        if not re.fullmatch(r"[A-Za-z0-9_.-]+", name) or not value:
            continue
        if any(ch in value for ch in " ;,"):
            raise SessionError("Некорректная cookie-сессия")
        if name in seen:
            pairs[seen[name]] = (name, value)
        else:
            seen[name] = len(pairs)
            pairs.append((name, value))
    if not pairs:
        raise SessionError("Пустая cookie-сессия")
    return "; ".join(f"{name}={value}" for name, value in pairs)


def cookie_map(cookie: str) -> dict[str, str]:
    result: dict[str, str] = {}
    for part in cookie.split(";"):
        if "=" in part:
            name, value = part.split("=", 1)
            result[name.strip()] = value.strip()
    return result


def cookie_sapisid(cookie: str) -> str | None:
    values = cookie_map(cookie)
    for name in SAPISID_NAMES:
        value = values.get(name)
        if value:
            return value
    return None


def sapisid_hash(sapisid: str, origin: str = ORIGIN, timestamp: int | None = None) -> str:
    stamp = int(time.time() if timestamp is None else timestamp)
    digest = hashlib.sha1(f"{stamp} {sapisid} {origin}".encode()).hexdigest()
    return f"SAPISIDHASH {stamp}_{digest}"


def _context(visitor_data: str | None = None, data_sync_id: str | None = None) -> dict:
    client = {
        "clientName": CLIENT_NAME,
        "clientVersion": CLIENT_VERSION,
        "gl": "US",
        "hl": "en",
    }
    if visitor_data:
        client["visitorData"] = visitor_data
    user: dict = {"lockedSafetyMode": False}
    if data_sync_id:
        user["onBehalfOfUser"] = data_sync_id
    return {
        "client": client,
        "user": user,
        "request": {"useSsl": True, "internalExperimentFlags": []},
    }


def _headers(cookie: str, visitor_data: str | None = None) -> dict[str, str]:
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "X-YouTube-Client-Name": CLIENT_ID,
        "X-YouTube-Client-Version": CLIENT_VERSION,
        "X-Origin": ORIGIN,
        "Origin": ORIGIN,
        "Referer": ORIGIN + "/",
        "User-Agent": USER_AGENT,
        "Accept-Language": "en-US,en;q=0.9",
        "Cookie": cookie,
    }
    if visitor_data:
        headers["X-Goog-Visitor-Id"] = visitor_data
    sapisid = cookie_sapisid(cookie)
    if sapisid:
        headers["Authorization"] = sapisid_hash(sapisid)
    return headers


def _find_all(node, key: str):
    found = []
    if isinstance(node, dict):
        for k, value in node.items():
            if k == key:
                found.append(value)
            found.extend(_find_all(value, key))
    elif isinstance(node, list):
        for item in node:
            found.extend(_find_all(item, key))
    return found


def _runs_text(value) -> str | None:
    if isinstance(value, str):
        return value.strip() or None
    if isinstance(value, dict):
        if isinstance(value.get("simpleText"), str) and value["simpleText"].strip():
            return value["simpleText"].strip()
        runs = value.get("runs")
        if isinstance(runs, list):
            text = "".join(
                str(run.get("text", "")) for run in runs if isinstance(run, dict)
            ).strip()
            if text:
                return text
    return None


def _last_thumbnail(node) -> str | None:
    node = node or {}
    images = node.get("thumbnails") or []
    if not isinstance(images, list):
        return None
    for item in reversed(images):
        if isinstance(item, dict) and isinstance(item.get("url"), str) and item["url"]:
            return item["url"]
    return None


def _channel_id(node) -> str | None:
    node = node or {}
    for endpoint in _find_all(node, "browseEndpoint"):
        if isinstance(endpoint, dict):
            browse = endpoint.get("browseId")
            if isinstance(browse, str) and browse.startswith("UC"):
                return browse
    return None


def _normalize_data_sync_id(raw) -> str | None:
    if not isinstance(raw, str):
        return None
    raw = raw.strip()
    if not raw:
        return None
    if "||" in raw:
        before, after = raw.split("||", 1)
        value = before or after
        return value.strip() or None
    return raw


def _response_data_sync_id(root: dict) -> str | None:
    context = root.get("responseContext") or {}
    main = context.get("mainAppWebResponseContext") or {}
    return _normalize_data_sync_id(main.get("datasyncId") or main.get("dataSyncId"))


def parse_account_menu(root: dict) -> dict:
    headers = _find_all(root, "activeAccountHeaderRenderer")
    header = headers[0] if headers and isinstance(headers[0], dict) else {}
    name = _runs_text(header.get("accountName"))
    return {
        "name": name,
        "handle": _runs_text(header.get("channelHandle")),
        "email": _runs_text(header.get("email")),
        "thumbnail": _last_thumbnail(header.get("accountPhoto")) or _last_thumbnail(header),
        "channel_id": _channel_id(header),
        "data_sync_id": _response_data_sync_id(root),
        "visitor_data": ((root.get("responseContext") or {}).get("visitorData") or None),
    }


def parse_account_identities(root: dict) -> list[dict]:
    response_id = _response_data_sync_id(root)
    identities: list[dict] = []

    def add(item: dict, email: str | None) -> None:
        if not isinstance(item, dict):
            return
        if item.get("isDisabled") is True or item.get("hasChannel") is False:
            return
        name = _runs_text(item.get("accountName"))
        if not name:
            return
        tokens = (
            ((item.get("serviceEndpoint") or {}).get("selectActiveIdentityEndpoint") or {})
            .get("supportedTokens")
            or []
        )
        token_id = None
        page_id = None
        for token in tokens if isinstance(tokens, list) else []:
            if not isinstance(token, dict):
                continue
            data = token.get("datasyncIdToken") or token.get("dataSyncIdToken")
            if isinstance(data, dict) and token_id is None:
                token_id = _normalize_data_sync_id(
                    data.get("datasyncIdToken") or data.get("datasyncId") or data.get("dataSyncId")
                )
            page = token.get("pageIdToken")
            if isinstance(page, dict) and isinstance(page.get("pageId"), str) and page["pageId"]:
                page_id = page_id or page["pageId"]
        is_selected = item.get("isSelected") is True
        data_sync_id = token_id or page_id or (response_id if is_selected else None)
        if not data_sync_id:
            return
        if any(existing["data_sync_id"] == data_sync_id for existing in identities):
            return
        identities.append(
            {
                "name": name,
                "handle": _runs_text(item.get("channelHandle")),
                "email": email,
                "thumbnail": _last_thumbnail(item.get("accountPhoto")) or _last_thumbnail(item),
                "channel_id": _channel_id(item),
                "data_sync_id": data_sync_id,
                "page_id": page_id,
                "is_selected": is_selected,
            }
        )

    sections = _find_all(root, "accountSectionListRenderer")
    if not sections:
        for item in _find_all(root, "accountItem"):
            add(item, None)
        return identities
    for section in sections:
        if not isinstance(section, dict):
            continue
        email = None
        for header in _find_all(section, "googleAccountHeaderRenderer"):
            email = _runs_text((header or {}).get("email"))
            if email:
                break
        for item in _find_all(section, "accountItem"):
            add(item, email)
    return identities


def _post_inner_tube(
    endpoint: str,
    cookie: str,
    *,
    visitor_data: str | None = None,
    data_sync_id: str | None = None,
    transport: httpx.BaseTransport | None = None,
) -> dict:
    body = {"context": _context(visitor_data, data_sync_id)}
    params = {"prettyPrint": "false"}
    kwargs: dict = {
        "timeout": 15,
        "proxy": settings.proxy or None,
        "follow_redirects": True,
        "headers": _headers(cookie, visitor_data),
    }
    if transport is not None:
        kwargs["transport"] = transport
    with httpx.Client(**kwargs) as client:
        response = client.post(API_BASE + endpoint, params=params, json=body)
        if response.status_code in (401, 403):
            raise SessionError("YouTube отклонил сессию")
        response.raise_for_status()
        data = response.json()
        if not isinstance(data, dict):
            raise SessionError("Некорректный ответ YouTube")
        return data


def validate_cookie(cookie: str, *, transport: httpx.BaseTransport | None = None) -> dict:
    clean = _clean_cookie(cookie)
    if not cookie_sapisid(clean):
        raise SessionError("В cookie нет SAPISID — войдите в аккаунт Google заново")
    try:
        menu_root = _post_inner_tube(
            "account/account_menu", clean, transport=transport
        )
    except (httpx.HTTPError, ValueError, UnicodeError, OSError) as exc:
        raise SessionError("Не удалось проверить сессию YouTube") from exc
    info = parse_account_menu(menu_root)
    if not info["name"]:
        raise SessionError("Сессия не подтверждена YouTube")
    identities: list[dict] = []
    try:
        list_root = _post_inner_tube(
            "account/accounts_list",
            clean,
            visitor_data=info.get("visitor_data"),
            transport=transport,
        )
        identities = parse_account_identities(list_root)
    except (httpx.HTTPError, SessionError, ValueError, UnicodeError, OSError):
        identities = []
    chosen = None
    if identities:
        chosen = next(
            (
                item
                for item in identities
                if info.get("data_sync_id")
                and item.get("data_sync_id") == info["data_sync_id"]
            ),
            None,
        ) or next((item for item in identities if item.get("is_selected")), None) or identities[0]
    session = {
        "cookie": clean,
        "visitor_data": info.get("visitor_data"),
        "data_sync_id": (chosen or {}).get("data_sync_id") or info.get("data_sync_id"),
        "auth_user": "0",
        "name": (chosen or {}).get("name") or info.get("name"),
        "handle": (chosen or {}).get("handle") or info.get("handle"),
        "email": (chosen or {}).get("email") or info.get("email"),
        "thumbnail": (chosen or {}).get("thumbnail") or info.get("thumbnail"),
        "channel_id": (chosen or {}).get("channel_id") or info.get("channel_id"),
    }
    return session


def session_path() -> Path:
    return Path(settings.data_dir) / "youtube_session.json"


def accounts_path() -> Path:
    return Path(settings.data_dir) / "youtube_accounts.json"


def _read_file(path: Path) -> dict | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict) or not isinstance(data.get("cookie"), str):
        return None
    return data


def _restrict_permissions(path: Path) -> None:
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass


def _write_private_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    # Create the temp file as 0600 so secrets are never briefly world-readable.
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        _restrict_permissions(tmp)
        handle.write(text)
    _restrict_permissions(tmp)
    os.replace(tmp, path)
    _restrict_permissions(path)


def _write_private_json(path: Path, payload: dict) -> None:
    _write_private_text(path, json.dumps(payload, ensure_ascii=False))


def account_key(cookie: str) -> str:
    sapisid = cookie_sapisid(cookie)
    if not sapisid:
        raise SessionError("В cookie нет SAPISID")
    digest = hashlib.md5(f"soundtube-google-account-v1\0{sapisid}".encode()).hexdigest()
    return f"ga-{digest}"


def _read_accounts() -> dict[str, dict]:
    try:
        data = json.loads(accounts_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    accounts = data.get("accounts") if isinstance(data, dict) else None
    if not isinstance(accounts, dict):
        return {}
    return {key: value for key, value in accounts.items() if isinstance(value, dict) and value.get("cookie")}


def _write_accounts(accounts: dict[str, dict]) -> None:
    _write_private_json(accounts_path(), {"accounts": accounts})


def current() -> dict | None:
    with _lock:
        return _read_file(session_path())


def _active_account_id(session: dict | None) -> str | None:
    if not session:
        return None
    if session.get("account_id"):
        return str(session["account_id"])
    try:
        return account_key(session["cookie"])
    except SessionError:
        return None


def status() -> dict:
    session = current()
    if not session:
        return {"connected": False}
    return {
        "connected": True,
        "id": _active_account_id(session),
        "name": session.get("name"),
        "handle": session.get("handle"),
        "email": session.get("email"),
        "avatar": session.get("thumbnail"),
        "generation": session.get("generation", 0),
        "updated_at": session.get("updated_at"),
    }


def _store_active(validated: dict, account_id: str, added_at: int) -> dict:
    path = session_path()
    previous = _read_file(path) or {}
    stored = dict(validated)
    stored["account_id"] = account_id
    accounts = _read_accounts()
    # A fresh Google sign-in can issue a new SAPISID for the same account/channel.
    # Merge that duplicate instead of showing the same Google account twice.
    email = (validated.get("email") or "").strip().lower()
    data_sync_id = validated.get("data_sync_id") or ""
    for old_id, old in list(accounts.items()):
        if old_id == account_id:
            continue
        same_email = bool(email and (old.get("email") or "").strip().lower() == email)
        same_channel = (old.get("data_sync_id") or "") == data_sync_id
        if same_email and same_channel:
            added_at = min(added_at, int(old.get("added_at") or added_at))
            del accounts[old_id]
    stored["added_at"] = added_at
    accounts[account_id] = dict(stored)
    _write_accounts(accounts)
    stored["generation"] = int(previous.get("generation", 0)) + 1
    stored["updated_at"] = int(time.time())
    _write_private_json(path, stored)
    return status()


def save_from_cookie(cookie: str) -> dict:
    validated = validate_cookie(cookie)
    key = account_key(validated["cookie"])
    with _lock:
        existing = _read_accounts().get(key) or {}
        added_at = int(existing.get("added_at") or time.time())
        return _store_active(validated, key, added_at)


def refresh_from_cookie(cookie: str) -> dict:
    """Persist a rotated cookie only if it still belongs to the active Google account."""
    active = current()
    if not active:
        raise SessionError("Вход в YouTube Music не выполнен")
    new_key = account_key(_clean_cookie(cookie))
    if new_key != _active_account_id(active):
        raise AccountMismatchError("В окне обновления другой Google-аккаунт")
    return save_from_cookie(cookie)


def list_accounts() -> list[dict]:
    with _lock:
        accounts = _read_accounts()
        active = _read_file(session_path())
        active_id = _active_account_id(active)
        if active and active_id and active_id not in accounts:
            accounts = {**accounts, active_id: dict(active)}
        active_email = ((active or {}).get("email") or "").strip().lower()
        active_channel = (active or {}).get("data_sync_id") or ""
        rows = []
        for key, session in accounts.items():
            if key != active_id and active:
                same_email = bool(
                    active_email and (session.get("email") or "").strip().lower() == active_email
                )
                same_channel = (session.get("data_sync_id") or "") == active_channel
                if same_email and same_channel:
                    # Hide legacy duplicate rows created when a re-login rotated SAPISID.
                    continue
            rows.append(
                {
                    "id": key,
                    "name": session.get("name"),
                    "handle": session.get("handle"),
                    "email": session.get("email"),
                    "avatar": session.get("thumbnail"),
                    "active": key == active_id,
                    "added_at": session.get("added_at") or 0,
                }
            )
        rows.sort(key=lambda row: (row["added_at"], row["id"]))
        return rows


def switch_account(account_id: str) -> dict:
    with _lock:
        entry = _read_accounts().get(account_id)
        if not entry:
            raise SessionError("Сохранённый аккаунт не найден")
        cookie = entry["cookie"]
    validated = validate_cookie(cookie)
    if account_key(validated["cookie"]) != account_id:
        raise SessionError("Cookie не соответствует сохранённому аккаунту")
    with _lock:
        entry = _read_accounts().get(account_id)
        if not entry:
            raise SessionError("Сохранённый аккаунт не найден")
        return _store_active(validated, account_id, int(entry.get("added_at") or time.time()))


def remove_account(account_id: str) -> bool:
    with _lock:
        accounts = _read_accounts()
        removed = accounts.pop(account_id, None) is not None
        if removed:
            _write_accounts(accounts)
        active = _read_file(session_path())
        if _active_account_id(active) == account_id:
            _remove_active_files()
        return removed


def _remove_active_files() -> None:
    paths = [
        session_path(),
        _cookie_file_path(),
        session_path().with_suffix(".json.tmp"),
        accounts_path().with_suffix(".json.tmp"),
        _cookie_file_path().with_suffix(".txt.tmp"),
    ]
    for path in paths:
        try:
            path.unlink()
        except FileNotFoundError:
            pass
        except OSError:
            pass


def clear() -> None:
    """Sign out of the active playback session while keeping saved accounts."""
    with _lock:
        _remove_active_files()


def _cookie_file_path() -> Path:
    return Path(settings.data_dir) / "youtube_session.cookies.txt"


def netscape_cookie_file() -> Path | None:
    """Write the stored session as a private Netscape jar for yt-dlp fallback."""
    session = current()
    if not session:
        return None
    path = _cookie_file_path()
    marker = f"# SoundTube session generation {session.get('generation', 0)}\n"
    try:
        if path.is_file() and path.read_text(encoding="utf-8").startswith(marker):
            _restrict_permissions(path)
            return path
    except OSError:
        pass
    expires = int(time.time()) + 30 * 24 * 3600
    lines = ["# Netscape HTTP Cookie File\n", marker]
    for part in session["cookie"].split(";"):
        if "=" not in part:
            continue
        name, value = part.split("=", 1)
        name, value = name.strip(), value.strip()
        if not name or not value or any(ch in name + value for ch in "\t\r\n"):
            continue
        lines.append(f".youtube.com\tTRUE\t/\tTRUE\t{expires}\t{name}\t{value}\n")
    try:
        _write_private_text(path, "".join(lines))
        return path
    except OSError:
        return None


def helper_session() -> dict | None:
    session = current()
    if not session:
        return None
    return {
        "cookie": session["cookie"],
        "visitorData": session.get("visitor_data") or "",
        "dataSyncId": session.get("data_sync_id") or "",
        "authUser": str(session.get("auth_user") or "0"),
        "generation": int(session.get("generation") or 0),
    }


def require_session() -> dict:
    session = current()
    if not session:
        raise HTTPException(401, "Вход в YouTube Music не выполнен")
    return session
