import asyncio
import json
import os
import secrets
import sys
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
import threading
from functools import lru_cache

import keyring
from fastapi import HTTPException
from google.auth.transport.requests import AuthorizedSession
from google.oauth2.credentials import Credentials
from google_auth_oauthlib.flow import InstalledAppFlow

from app.config import settings

SERVICE = "SoundTube YouTube"
SCOPE = ["https://www.googleapis.com/auth/youtube.readonly"]
_lock = threading.Lock()
_memory = None


def credentials(value=None):
    global _memory
    if value is None and _memory is not None:
        return _memory
    try:
        if value is None:
            return keyring.get_password(SERVICE, "desktop") or _memory
        if value:
            keyring.set_password(SERVICE, "desktop", value)
        elif keyring.get_password(SERVICE, "desktop"):
            keyring.delete_password(SERVICE, "desktop")
        _memory = None
    except keyring.errors.KeyringError:
        if value == "" and _memory is None:
            raise HTTPException(503, "Unlock the system keyring to sign out")
        if value is not None:
            _memory = value
        return _memory


_return = threading.Event()


async def wait_for_return():
    for _ in range(240):
        if _return.is_set():
            _return.clear()
            return True
        await asyncio.sleep(0.5)
    return False


def client_config():
    client_id = os.getenv("SOUNDTUBE_GOOGLE_CLIENT_ID")
    secret = os.getenv("SOUNDTUBE_GOOGLE_CLIENT_SECRET")
    if client_id and secret:
        return {"installed": {"client_id": client_id, "client_secret": secret,
                "auth_uri": "https://accounts.google.com/o/oauth2/auth",
                "token_uri": "https://oauth2.googleapis.com/token"}}
    for root in (settings.data_dir, Path(getattr(sys, "_MEIPASS", settings.data_dir))):
        path = root / "google-client.json"
        if path.is_file():
            return json.loads(path.read_text(encoding="utf-8-sig"))
    raise HTTPException(503, "Google OAuth не настроен в этой сборке SoundTube.")


def login():
    config = client_config()
    if not _lock.acquire(False):
        raise HTTPException(409, "Google login already active")
    try:
        _browser_login(config)
    except Exception:
        raise HTTPException(400, "Вход через Google не завершён.") from None
    finally:
        _lock.release()


def _browser_login(config):
    flow = InstalledAppFlow.from_client_config(config, SCOPE, autogenerate_code_verifier=True)
    ticket = secrets.token_urlsafe(32)
    _return.clear()

    class Callback(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass  # Do not log the authorization code.

        def page(self, title, html, status=200):
            body = f"""<!doctype html><html lang="ru"><meta charset="utf-8">
<meta name="referrer" content="no-referrer"><title>SoundTube</title>
<style>body{{background:#101016;color:#fafaff;font:16px system-ui;display:grid;place-items:center;min-height:94vh}}
main{{text-align:center;padding:36px}}button{{font:inherit;border:none;background:#b8a4ff;padding:14px 24px;border-radius:24px;cursor:pointer}}</style>
<main>SoundTube<h1>{title}</h1>{html}</main></html>""".encode()
            self.send_response(status)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            params = parse_qs(urlsplit(self.path).query)
            if self.server.done or params.get("state") != [state]:
                self.send_error(404)
                return
            self.server.done = True
            try:
                flow.fetch_token(code=params["code"][0], timeout=20)
                credentials(flow.credentials.to_json())
                library.cache_clear()
            except Exception:
                self.page("Вход не завершён", "Вернитесь в SoundTube и повторите попытку.", 400)
                return
            self.server.success = True
            self.page("Вход выполнен", f'<form method="post" action="/return/{ticket}"><button>Вернуться в SoundTube</button></form>')

        def do_POST(self):
            if not self.server.success or self.path != "/return/" + ticket:
                self.send_error(404)
                return
            self.server.returned = True
            _return.set()
            self.page("SoundTube", "Эту вкладку можно закрыть.")

    class LocalServer(HTTPServer):
        def get_request(self):
            connection, address = super().get_request()
            connection.settimeout(5)
            return connection, address

    server = LocalServer(("127.0.0.1", 0), Callback)
    server.returned = server.success = server.done = False
    server.timeout = 1
    try:
        flow.redirect_uri = f"http://127.0.0.1:{server.server_port}/"
        url, state = flow.authorization_url(prompt="consent")
        if not webbrowser.open(url):
            raise RuntimeError("Browser unavailable")
        deadline = time.monotonic() + 180
        while not server.done and time.monotonic() < deadline:
            server.handle_request()
        if not server.success:
            raise RuntimeError("OAuth cancelled")
    except BaseException:
        server.server_close()
        raise

    def listen():
        with server:
            deadline = time.monotonic() + 120
            while not server.returned and time.monotonic() < deadline:
                server.handle_request()

    threading.Thread(target=listen, daemon=True).start()


def logout():
    credentials("")
    library.cache_clear()


@lru_cache(maxsize=1)
def library(interval):
    raw = credentials()
    if not raw:
        return {"connected": False}
    auth = Credentials.from_authorized_user_info(json.loads(raw))
    with AuthorizedSession(auth) as session:
        def pages(resource, **params):
            while True:
                response = session.get("https://www.googleapis.com/youtube/v3/" + resource,
                                       params=dict(maxResults=50, **params), timeout=12)
                response.raise_for_status()
                data = response.json()
                yield from data["items"]
                if not data.get("nextPageToken"):
                    break
                params["pageToken"] = data["nextPageToken"]

        channel = next(pages("channels", part="snippet", mine="true"), {}).get("snippet", {})
        images = channel.get("thumbnails", {})
        avatar = (images.get("medium") or images.get("default") or images.get("high") or {}).get("url")
        playlists = [dict(title=p["snippet"]["title"], browse=p["id"], kind="saved",
                          thumbnail=p["snippet"]["thumbnails"].get("medium", {}).get("url"))
                     for p in pages("playlists", part="snippet", mine="true")]
        likes = [track(p) for p in pages("videos", part="snippet", myRating="like")
                 if p["snippet"].get("categoryId") == "10"]
        return dict(connected=True, playlists=playlists, likes=likes,
                    name=channel.get("title"), avatar=avatar)


def track(row):
    meta = row["snippet"]
    video = meta.get("resourceId", {}).get("videoId") or row["id"]
    return dict(id="youtube:" + video, source="youtube", source_id=video,
                source_url="https://www.youtube.com/watch?v=" + video, title=meta["title"],
                artist=meta.get("videoOwnerChannelTitle") or meta.get("channelTitle"),
                thumbnail=meta.get("thumbnails", {}).get("medium", {}).get("url"))


def saved(playlist):
    raw = credentials()
    if not raw:
        raise HTTPException(401)
    with AuthorizedSession(Credentials.from_authorized_user_info(json.loads(raw))) as session:
        tracks, page = [], None
        while True:
            response = session.get("https://www.googleapis.com/youtube/v3/playlistItems",
                                   params=dict(part="snippet", playlistId=playlist, maxResults=50, pageToken=page),
                                   timeout=12)
            response.raise_for_status()
            data = response.json()
            tracks.extend(track(item) for item in data["items"] if item["snippet"].get("thumbnails"))
            page = data.get("nextPageToken")
            if not page:
                return tracks
