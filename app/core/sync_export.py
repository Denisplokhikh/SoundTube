from __future__ import annotations

import hashlib
import socket
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.config import settings
from app.core.library import scan_library
from app.core.platform_playlists import PLATFORM_PLAYLISTS
from app.core.sources import sources_by_relative, sync_sources_from_tracks
from app.models import Playlist

# Версия формата, который читает мобильное приложение (см. SyncPayload.kt).
SYNC_VERSION = 1


async def build_export(session: AsyncSession, *, include_local_files: bool = False) -> dict:
    """Снимок библиотеки для телефона: ссылки, названия и плейлисты.

    Источник истины — файлы на диске, как и в самой библиотеке: трек, чья задача
    удалена из «Загрузок», всё равно должен уехать на телефон. Ссылки берутся
    из `library_sources`, которая переживает задачи; если её ещё нет (старая
    база), сначала досыпаем её из живых задач.

    Экспорт односторонний и «только добавление»: ни id, ни времени изменения,
    ни надгробий — мобильное приложение само решает, чего у него ещё нет.
    """
    await sync_sources_from_tracks(session)

    sources = await sources_by_relative(session)
    url_by_relative: dict[str, str] = {}
    exported_tracks: list[dict] = []
    seen_urls: set[str] = set()
    without_source = 0
    library_key = (
        f"{socket.gethostname()}\0{settings.music_dir.resolve()}"
        if include_local_files
        else ""
    )

    for item in scan_library():
        source = sources.get(item.relative_path)
        if source is not None and source.source_url.strip():
            url = source.source_url
            platform = source.platform
        else:
            if not include_local_files:
                without_source += 1
                continue

            # Android uses the URL as a track and playlist key. It downloads
            # the audio by relative_path, so this address never needs to resolve.
            key = hashlib.sha256(f"{library_key}\0{item.relative_path}".encode()).hexdigest()
            url = f"https://soundtube-lan.invalid/{key}"
            platform = "local"

        if url in seen_urls:
            continue

        seen_urls.add(url)
        url_by_relative[item.relative_path] = url
        exported_tracks.append(
            {
                "url": url,
                "title": item.title or (source.title if source else ""),
                "artist": item.artist or (source.artist if source else ""),
                "platform": platform,
                "relative_path": item.relative_path,
                # Размер файла в байтах: телефон не качает повторно то, что уже
                # на диске, и честно оценивает место до начала синхронизации.
                "size": item.size,
                # Длительность в секундах из тегов файла: без неё в мобильной
                # библиотеке вместо времени трека показывается прочерк.
                "duration": item.duration,
            }
        )

    return {
        "version": SYNC_VERSION,
        "exportedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "tracks": exported_tracks,
        "playlists": await _export_playlists(session, url_by_relative),
        # Файлы, пропущенные при экспорте для восстановления по ссылкам.
        "withoutSource": without_source,
    }


def export_target() -> Path:
    """Куда класть файл при экспорте «в один клик» из десктопного приложения.

    Вебвью Tauri не всегда умеет браузерные загрузки, поэтому сервер пишет файл
    сам — в «Загрузки», а если её нет, в папку данных.
    """
    downloads = Path.home() / "Downloads"
    base = downloads if downloads.is_dir() else settings.data_dir
    base.mkdir(parents=True, exist_ok=True)
    return base / "soundtube-library.json"


async def _export_playlists(
    session: AsyncSession, url_by_relative: dict[str, str]
) -> list[dict]:
    result = await session.execute(
        select(Playlist).options(selectinload(Playlist.items)).order_by(Playlist.created_at)
    )

    # Плейлисты площадок на телефоне наполняются сами при скачивании.
    system_names = set(PLATFORM_PLAYLISTS.values())
    exported: list[dict] = []

    for playlist in result.scalars().unique().all():
        if playlist.name in system_names:
            continue

        urls: list[str] = []
        seen: set[str] = set()
        for item in sorted(playlist.items, key=lambda entry: entry.position):
            url = url_by_relative.get(item.relative_path)
            if url is None or url in seen:
                continue
            seen.add(url)
            urls.append(url)

        if urls:
            exported.append({"name": playlist.name, "tracks": urls})

    return exported
