from __future__ import annotations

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
LAN_SYNC_VERSION = 2


async def build_export(session: AsyncSession, *, include_local: bool = False) -> dict:
    """Снимок библиотеки для телефона: ссылки, названия и плейлисты.

    Источник истины — файлы на диске, как и в самой библиотеке: трек, чья задача
    удалена из «Загрузок», всё равно должен уехать на телефон. Ссылки берутся
    из `library_sources`, которая переживает задачи; если её ещё нет (старая
    база), сначала досыпаем её из живых задач.

    В файловом экспорте плейлисты ссылаются на URL, из которых можно
    восстановить аудио. В LAN-экспорте они ссылаются на пути ко всем файлам.
    """
    await sync_sources_from_tracks(session)

    sources = await sources_by_relative(session)
    refs_by_relative: dict[str, str] = {}
    exported_tracks: list[dict] = []
    seen_urls: set[str] = set()
    without_source = 0

    for item in scan_library(force=include_local):
        source = sources.get(item.relative_path)
        url = source.source_url.strip() if source and source.source_url else ""
        if not url:
            without_source += 1
        if not include_local and (not url or url in seen_urls):
            continue

        seen_urls.add(url)
        refs_by_relative[item.relative_path] = item.relative_path if include_local else url
        exported_tracks.append(
            {
                "url": url,
                "title": item.title or (source.title if source else ""),
                "artist": item.artist or (source.artist if source else ""),
                "platform": source.platform if source else "",
                "relative_path": item.relative_path,
                "size": item.size,
                # Длительность в секундах из тегов файла: без неё в мобильной
                # библиотеке вместо времени трека показывается прочерк.
                "duration": item.duration,
            }
        )

    return {
        "version": LAN_SYNC_VERSION if include_local else SYNC_VERSION,
        "exportedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "tracks": exported_tracks,
        "playlists": await _export_playlists(session, refs_by_relative),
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
    session: AsyncSession, refs_by_relative: dict[str, str]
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

        refs: list[str] = []
        seen: set[str] = set()
        for item in sorted(playlist.items, key=lambda entry: entry.position):
            ref = refs_by_relative.get(item.relative_path)
            if ref is None or ref in seen:
                continue
            seen.add(ref)
            refs.append(ref)

        if refs:
            exported.append({"name": playlist.name, "tracks": refs})

    return exported
