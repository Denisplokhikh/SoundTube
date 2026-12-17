from __future__ import annotations

import os
import sys
from pathlib import Path
from typing import Any

from app.config import settings
from app.core import youtube_session
from app.core.lazy import LazyModule

yt_dlp = LazyModule("yt_dlp")

RECOMMENDATION_NETWORK_OPTIONS = {
    "socket_timeout": 10,
    "retries": 0,
    "extractor_retries": 1,
}


def base_options(platform: str, *, flat: bool = False, limit: int | None = None) -> dict[str, Any]:
    options: dict[str, Any] = {
        "quiet": True,
        "no_warnings": True,
        "noprogress": True,
        "ignoreerrors": True,
        "retries": settings.retries,
        "fragment_retries": settings.retries,
        "socket_timeout": 30,
        "extract_flat": "in_playlist" if flat else False,
        "skip_download": flat,
    }
    if flat:
        options["playlistend"] = limit or settings.limit_tracks

    bundle = getattr(sys, "_MEIPASS", None)
    if bundle is not None:
        tools = Path(bundle) / "media-tools"
        options["ffmpeg_location"] = str(tools)
        if platform == "youtube":
            deno = tools / ("deno.exe" if os.name == "nt" else "deno")
            options["js_runtimes"] = {"deno": {"path": str(deno)}}

    cookies = settings.cookies_for(platform)
    if not cookies and platform == "youtube":
        # Reuse the authenticated web session for the yt-dlp fallback too.
        cookies = youtube_session.netscape_cookie_file()
    if cookies:
        options["cookiefile"] = str(cookies)
    if settings.proxy:
        options["proxy"] = settings.proxy
    return options


def extract_flat(url: str, platform: str, *, limit: int | None = None) -> dict[str, Any] | None:
    with yt_dlp.YoutubeDL(base_options(platform, flat=True, limit=limit)) as ydl:
        return ydl.extract_info(url, download=False)


def probe(url: str, platform: str) -> dict[str, Any] | None:
    with yt_dlp.YoutubeDL(base_options(platform)) as ydl:
        return ydl.extract_info(url, download=False)


SOUNDCLOUD_API_TRACKS = "https://api-v2.soundcloud.com/tracks"
SOUNDCLOUD_IDS_PER_REQUEST = 50


def soundcloud_track_meta(ids: list[str], platform: str = "soundcloud") -> dict[str, dict[str, Any]]:
    """Метаданные треков SoundCloud пачками, одним запросом на 50 штук.

    Станции и подборки «discover» yt-dlp отдаёт как url_transparent: в записи
    есть только id, без названия и исполнителя. Дозапрашиваем их у API.
    """
    unique = [str(item) for item in dict.fromkeys(ids) if item]
    if not unique:
        return {}

    result: dict[str, dict[str, Any]] = {}
    with yt_dlp.YoutubeDL(base_options(platform)) as ydl:
        extractor = ydl.get_info_extractor("Soundcloud")
        extractor.initialize()
        for start in range(0, len(unique), SOUNDCLOUD_IDS_PER_REQUEST):
            chunk = unique[start : start + SOUNDCLOUD_IDS_PER_REQUEST]
            # Публичного API у yt-dlp нет: client_id и запросы живут в экстракторе.
            data = extractor._call_api(  # noqa: SLF001
                SOUNDCLOUD_API_TRACKS,
                None,
                query={"ids": ",".join(chunk)},
            )
            for item in data or []:
                if isinstance(item, dict) and item.get("id") is not None:
                    result[str(item["id"])] = item
    return result
