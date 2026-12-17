from __future__ import annotations

import asyncio
import hashlib
import json
from datetime import datetime
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from httpx import HTTPError
from fastapi.responses import FileResponse
from sqlalchemy import select
from sqlalchemy.orm import selectinload
from sqlalchemy.ext.asyncio import AsyncSession

from app import __version__
from app.api import sound
from app.config import settings
from app.core import lan_auth, online, similar
from app.core.artwork import extract_cover
from app.core.library import (
    invalidate_cache,
    read_track_meta,
    resolve_track_path,
    scan_library,
)
from app.core.lyrics import get_track_lyrics, lookup_track_lyrics, lrc_path_for
from app.core.runner import runner
from app.core.sync_export import build_export, export_target
from app.core.tagging import guess_image_mime
from app.core.updates import check_for_update
from app.core import user_settings
from app.core.sources import remember_source, sources_by_relative, sync_sources_from_tracks
from app.db import get_session
from app.models import Job, LibrarySource, Playlist, PlaylistTrack, Track
from app.platforms import ResolveError, UnsupportedURL, detect_platform, resolve
from app.schemas import (
    AuthLogin,
    AuthStatus,
    ImportRequest,
    JobOut,
    JobSummary,
    LanInfo,
    LibraryEntry,
    LibraryResponse,
    LyricsResponse,
    PlaylistAddTracks,
    PlaylistCreate,
    PlaylistDetail,
    PlaylistRename,
    PlaylistSummary,
    SettingsOut,
    SettingsUpdate,
    SimilarResponse,
    SimilarTrack,
    SyncImportRequest,
    SyncImportResponse,
    TrackOut,
)

router = APIRouter(prefix="/api")

MAX_JOBS = 100
MAX_LIBRARY_ENTRIES = 5000

# Р’РµСЂСЃРёСЏ HTTP-API. Desktop-РѕР±РѕР»РѕС‡РєР° СЃРІРµСЂСЏРµС‚ РµС‘ СЃ API_REVISION РІ
# src-tauri/src/lib.rs Рё РЅРµ РїРµСЂРµРёСЃРїРѕР»СЊР·СѓРµС‚ СЃРµСЂРІРµСЂ СЃ РґСЂСѓРіРёРј Р·РЅР°С‡РµРЅРёРµРј:
# РёРЅР°С‡Рµ РЅРѕРІС‹Р№ РёРЅС‚РµСЂС„РµР№СЃ РѕС‚РєСЂС‹РІР°РµС‚СЃСЏ РїРѕРІРµСЂС… СЃС‚Р°СЂРѕРіРѕ Р±СЌРєРµРЅРґР° Р±РµР· РЅСѓР¶РЅС‹С… СЂРѕСѓС‚РѕРІ.
# РњРµРЅСЏР№С‚Рµ РІРјРµСЃС‚Рµ СЃ РєРѕРЅСЃС‚Р°РЅС‚РѕР№ РІ lib.rs.
API_REVISION = 17


@router.get("/search")
async def search_tracks(source: online.Source, q: str = Query(min_length=1, max_length=200)):
    query = q.strip()
    if not query:
        raise HTTPException(422, "Р’РІРµРґРёС‚Рµ РЅР°Р·РІР°РЅРёРµ С‚СЂРµРєР°")
    try:
        return await asyncio.to_thread(online.search, source, query)
    except (online.yt_dlp.utils.DownloadError, OSError) as exc:
        raise HTTPException(502, f"{source}: РїРѕРёСЃРє РІСЂРµРјРµРЅРЅРѕ РЅРµРґРѕСЃС‚СѓРїРµРЅ") from exc


@router.post("/online/{source}/{identifier}/prepare", status_code=204)
async def prepare_online_stream(source: online.Source, identifier: str):
    online.prepare_audio(source, identifier)
    return Response(status_code=204)


@router.get("/online/{source}/{identifier}")
async def online_stream(
    source: online.Source, identifier: str, request: Request,
    start: float = Query(default=0, ge=0, le=86400),
):
    try:
        return await online.stream_audio(source, identifier, request.headers.get("range"), start=start)
    except (online.yt_dlp.utils.DownloadError, OSError, HTTPError) as exc:
        raise HTTPException(502, f"{source}: РЅРµ СѓРґР°Р»РѕСЃСЊ РѕС‚РєСЂС‹С‚СЊ Р°СѓРґРёРѕРїРѕС‚РѕРє") from exc


@router.get("/similar", response_model=SimilarResponse)
async def similar_tracks(
    path: str = Query(min_length=1, max_length=2048),
    limit: int = Query(default=20, ge=1, le=50),
    refresh: bool = Query(default=False),
    preview: bool = Query(default=False),
    poll: bool = Query(default=False),
    session: AsyncSession = Depends(get_session),
) -> SimilarResponse:
    audio = resolve_track_path(path)
    if audio is None:
        raise HTTPException(404, "РўСЂРµРє РЅРµ РЅР°Р№РґРµРЅ")
    title, artist, album, _ = read_track_meta(audio, Path(path))
    if not title.strip() or not artist.strip():
        raise HTTPException(422, "РЈ С‚СЂРµРєР° РЅРµ Р·Р°РїРѕР»РЅРµРЅС‹ РЅР°Р·РІР°РЅРёРµ РёР»Рё РёСЃРїРѕР»РЅРёС‚РµР»СЊ")

    library = await asyncio.to_thread(scan_library, False)
    sources = await sources_by_relative(session)
    try:
        rows, online_status = await similar.for_track(
            session,
            relative_path=path,
            title=title,
            artist=artist,
            album=album or "",
            source=sources.get(path),
            sources=sources,
            library=library,
            limit=limit,
            refresh=refresh,
            preview=preview,
            poll=poll,
        )
    except (online.yt_dlp.utils.DownloadError, OSError) as exc:
        raise HTTPException(502, "РќРµ СѓРґР°Р»РѕСЃСЊ РїРѕР»СѓС‡РёС‚СЊ СЂРµРєРѕРјРµРЅРґР°С†РёРё") from exc

    items = [SimilarTrack(**row) for row in rows]
    return SimilarResponse(title=title, artist=artist, items=items, online_status=online_status)


@router.get("/health")
async def health(request: Request) -> dict:
    payload: dict = {
        "status": "ok",
        "version": __version__,
        "api": API_REVISION,
        "queue_running": runner.running,
    }
    # РџСѓС‚Рё Рє РїР°РїРєР°Рј РЅСѓР¶РЅС‹ desktop-РѕР±РѕР»РѕС‡РєРµ (РѕРЅР° СЃРІРµСЂСЏРµС‚ data_dir), РЅРѕ РЅРµ
    # С‡СѓР¶РёРј СѓСЃС‚СЂРѕР№СЃС‚РІР°Рј РІ Р»РѕРєР°Р»СЊРЅРѕР№ СЃРµС‚Рё.
    if lan_auth.is_local_request(request):
        payload["music_dir"] = str(settings.music_dir)
        payload["data_dir"] = str(settings.data_dir)
    return payload


@router.get("/auth/status", response_model=AuthStatus)
async def auth_status(request: Request) -> AuthStatus:
    return AuthStatus(
        authenticated=lan_auth.authenticated(request),
        local=lan_auth.is_local_request(request),
        pin_required=lan_auth.pin_required(),
        lan_enabled=lan_auth.lan_enabled(),
        url=lan_auth.lan_url(),
    )


@router.post("/auth/login", response_model=AuthStatus)
async def auth_login(
    payload: AuthLogin,
    request: Request,
    response: Response,
) -> AuthStatus:
    if lan_auth.limited(request):
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="РЎР»РёС€РєРѕРј РјРЅРѕРіРѕ РїРѕРїС‹С‚РѕРє. РџРѕРґРѕР¶РґРёС‚Рµ РЅРµСЃРєРѕР»СЊРєРѕ РјРёРЅСѓС‚.",
        )
    if not lan_auth.check_pin(payload.pin):
        lan_auth.register_failure(request)
        raise HTTPException(status_code=401, detail="РќРµРІРµСЂРЅС‹Р№ PIN")
    lan_auth.reset_attempts(request)
    lan_auth.issue_cookie(response)
    return AuthStatus(
        authenticated=True,
        local=lan_auth.is_local_request(request),
        pin_required=lan_auth.pin_required(),
        lan_enabled=lan_auth.lan_enabled(),
        url=lan_auth.lan_url(),
    )


@router.post("/auth/logout", response_model=AuthStatus)
async def auth_logout(request: Request, response: Response) -> AuthStatus:
    lan_auth.clear_cookie(response)
    return AuthStatus(
        authenticated=False,
        local=lan_auth.is_local_request(request),
        pin_required=lan_auth.pin_required(),
        lan_enabled=lan_auth.lan_enabled(),
        url=lan_auth.lan_url(),
    )


@router.get("/lan", response_model=LanInfo)
async def lan_info(request: Request) -> LanInfo:
    local = lan_auth.is_local_request(request)
    return LanInfo(
        enabled=lan_auth.lan_enabled(),
        host=settings.host,
        port=settings.port,
        url=lan_auth.lan_url(),
        pin=lan_auth.pin() if local else None,
        candidates=lan_auth.lan_candidates(),
    )


@router.get("/lan/qr.svg")
async def lan_qr(request: Request) -> Response:
    if not lan_auth.is_local_request(request):
        raise HTTPException(status_code=403, detail="QR РґРѕСЃС‚СѓРїРµРЅ С‚РѕР»СЊРєРѕ СЃ СЌС‚РѕРіРѕ РєРѕРјРїСЊСЋС‚РµСЂР°")
    url = lan_auth.lan_url()
    if not url:
        raise HTTPException(status_code=409, detail="Р”РѕСЃС‚СѓРї РїРѕ Р»РѕРєР°Р»СЊРЅРѕР№ СЃРµС‚Рё РІС‹РєР»СЋС‡РµРЅ")
    try:
        svg = lan_auth.qr_svg(url)
    except Exception as exc:  # noqa: BLE001 - qrcode РјРѕР¶РµС‚ Р±С‹С‚СЊ РЅРµ СѓСЃС‚Р°РЅРѕРІР»РµРЅ
        raise HTTPException(status_code=503, detail=f"QR РЅРµРґРѕСЃС‚СѓРїРµРЅ: {exc}") from exc
    return Response(
        content=svg,
        media_type="image/svg+xml",
        headers={"Cache-Control": "no-store"},
    )


@router.post("/lan/regenerate", response_model=LanInfo)
async def lan_regenerate(request: Request) -> LanInfo:
    if not lan_auth.is_local_request(request):
        raise HTTPException(status_code=403, detail="PIN РјРѕР¶РЅРѕ СЃРјРµРЅРёС‚СЊ С‚РѕР»СЊРєРѕ СЃ СЌС‚РѕРіРѕ РєРѕРјРїСЊСЋС‚РµСЂР°")
    try:
        lan_auth.regenerate_pin()
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return await lan_info(request)


@router.get("/update")
async def update_status(refresh: bool = False) -> dict:
    return await check_for_update(force=refresh)


@router.post("/import", response_model=JobOut, status_code=status.HTTP_201_CREATED)
async def import_url(
    payload: ImportRequest,
    session: AsyncSession = Depends(get_session),
) -> Job:
    platform = detect_platform(payload.url)
    if platform is None:
        raise HTTPException(
            status_code=400,
            detail="РџРѕРґРґРµСЂР¶РёРІР°СЋС‚СЃСЏ YouTube Music (youtube.com, music.youtube.com) Рё SoundCloud",
        )

    try:
        collection = await asyncio.to_thread(resolve, payload.url)
    except UnsupportedURL as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ResolveError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    tracks = collection.tracks[: settings.limit_tracks]
    if not tracks:
        raise HTTPException(status_code=422, detail="Р’ СЃСЃС‹Р»РєРµ РЅРµ РЅР°С€Р»РѕСЃСЊ С‚СЂРµРєРѕРІ")

    job = Job(
        url=payload.url,
        platform=collection.platform,
        kind=collection.kind,
        title=collection.title,
        thumbnail=collection.thumbnail,
        audio_format=payload.audio_format or settings.audio_format,
        total=len(tracks),
        status="pending",
    )
    for position, spec in enumerate(tracks):
        job.tracks.append(
            Track(
                position=position,
                title=spec.title,
                artist=spec.artist,
                album=spec.album,
                duration=spec.duration,
                source_url=spec.url,
                status="pending",
            )
        )

    session.add(job)
    await session.commit()
    await session.refresh(job, attribute_names=["tracks"])

    await runner.enqueue(job.id)
    return job


@router.get("/jobs", response_model=list[JobSummary])
async def list_jobs(
    limit: int = 50,
    session: AsyncSession = Depends(get_session),
) -> list[Job]:
    limit = max(1, min(limit, MAX_JOBS))
    result = await session.execute(
        select(Job).order_by(Job.created_at.desc()).limit(limit)
    )
    return list(result.scalars().all())


@router.get("/jobs/{job_id}", response_model=JobOut)
async def get_job(job_id: str, session: AsyncSession = Depends(get_session)) -> Job:
    job = await session.get(Job, job_id, options=[selectinload(Job.tracks)])
    if job is None:
        raise HTTPException(status_code=404, detail="Р—Р°РґР°С‡Р° РЅРµ РЅР°Р№РґРµРЅР°")
    return job


@router.post("/jobs/{job_id}/retry", response_model=JobOut)
async def retry_job(
    job_id: str,
    session: AsyncSession = Depends(get_session),
) -> Job:
    job = await session.get(Job, job_id, options=[selectinload(Job.tracks)])
    if job is None:
        raise HTTPException(status_code=404, detail="Р—Р°РґР°С‡Р° РЅРµ РЅР°Р№РґРµРЅР°")
    if job.status in {"running", "pending"}:
        raise HTTPException(status_code=409, detail="Р—Р°РґР°С‡Р° СѓР¶Рµ РІ РѕС‡РµСЂРµРґРё")

    retryable = 0
    for track in job.tracks:
        if track.status == "failed":
            track.status = "pending"
            track.error = None
            retryable += 1
    if retryable == 0:
        raise HTTPException(status_code=409, detail="РќРµС‚ С‚СЂРµРєРѕРІ РґР»СЏ РїРѕРІС‚РѕСЂР°")

    job.failed = 0
    job.error = None
    job.status = "pending"
    await session.commit()
    await session.refresh(job, attribute_names=["tracks"])

    await runner.enqueue(job.id)
    return job


@router.delete("/jobs/{job_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_job(job_id: str, session: AsyncSession = Depends(get_session)) -> Response:
    job = await session.get(Job, job_id, options=[selectinload(Job.tracks)])
    if job is None:
        raise HTTPException(status_code=404, detail="Р—Р°РґР°С‡Р° РЅРµ РЅР°Р№РґРµРЅР°")
    await session.delete(job)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/library", response_model=LibraryResponse)
async def library(refresh: bool = False, session: AsyncSession = Depends(get_session)) -> LibraryResponse:
    tracks = await asyncio.to_thread(scan_library, refresh)
    entries = [LibraryEntry.model_validate(track) for track in tracks[:MAX_LIBRARY_ENTRIES]]
    sources = await sources_by_relative(session)
    for entry in entries:
        if source := sources.get(entry.relative_path):
            entry.source_url = source.source_url
    payloads = [entry.model_dump() for entry in entries]
    await asyncio.to_thread(sound.apply_library_ratings, payloads)
    for entry, payload in zip(entries, payloads):
        entry.rating = int(payload.get("rating") or 0)
    return LibraryResponse(
        root=str(settings.music_dir),
        total=len(tracks),
        total_size=sum(track.size for track in tracks),
        entries=entries,
    )


@router.delete("/library", status_code=status.HTTP_204_NO_CONTENT)
async def delete_track(path: str) -> Response:
    """РЈРґР°Р»СЏРµС‚ С„Р°Р№Р» С‚СЂРµРєР° СЃ РґРёСЃРєР°. РџР°РїРєРё Р°СЂС‚РёСЃС‚Р° Рё Р°Р»СЊР±РѕРјР° РѕСЃС‚Р°СЋС‚СЃСЏ."""
    file = resolve_track_path(path)
    if file is None:
        raise HTTPException(status_code=404, detail="Р¤Р°Р№Р» РЅРµ РЅР°Р№РґРµРЅ")

    try:
        await asyncio.to_thread(file.unlink)
        await asyncio.to_thread(lrc_path_for(file).unlink, True)
    except PermissionError as exc:
        raise HTTPException(
            status_code=409,
            detail="Р¤Р°Р№Р» Р·Р°РЅСЏС‚: РѕСЃС‚Р°РЅРѕРІРёС‚Рµ РІРѕСЃРїСЂРѕРёР·РІРµРґРµРЅРёРµ Рё РїРѕРїСЂРѕР±СѓР№С‚Рµ СЃРЅРѕРІР°",
        ) from exc
    except OSError as exc:
        raise HTTPException(status_code=500, detail=f"РќРµ СѓРґР°Р»РѕСЃСЊ СѓРґР°Р»РёС‚СЊ С„Р°Р№Р»: {exc}") from exc

    invalidate_cache()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---------- СЌРєСЃРїРѕСЂС‚ РґР»СЏ РјРѕР±РёР»СЊРЅРѕРіРѕ РїСЂРёР»РѕР¶РµРЅРёСЏ ----------


@router.get("/sync/export")
async def export_library(
    include_local: bool = False, session: AsyncSession = Depends(get_session)
) -> Response:
    """JSON-СЃРЅРёРјРѕРє Р±РёР±Р»РёРѕС‚РµРєРё: С‚РµР»РµС„РѕРЅ РёРјРїРѕСЂС‚РёСЂСѓРµС‚ РµРіРѕ Рё СЃРєР°С‡Р°РµС‚ РЅРµРґРѕСЃС‚Р°СЋС‰РµРµ."""
    payload = await build_export(session, include_local=include_local)
    body = json.dumps(payload, ensure_ascii=False, indent=2)
    return Response(
        content=body,
        media_type="application/json; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="soundtube-library.json"',
        },
    )


@router.post("/sync/export")
async def save_library_export(session: AsyncSession = Depends(get_session)) -> dict:
    """РЎРѕС…СЂР°РЅСЏРµС‚ С‚РѕС‚ Р¶Рµ СЃРЅРёРјРѕРє РІ В«Р—Р°РіСЂСѓР·РєРёВ» Рё РІРѕР·РІСЂР°С‰Р°РµС‚ РїСѓС‚СЊ Рє С„Р°Р№Р»Сѓ.

    РќСѓР¶РµРЅ РґР»СЏ РґРµСЃРєС‚РѕРїРЅРѕР№ РѕР±РѕР»РѕС‡РєРё: РІРµР±РІСЊСЋ РЅРµ РѕР±СЏР·Р°РЅР° РїРѕРґРґРµСЂР¶РёРІР°С‚СЊ СЃРєР°С‡РёРІР°РЅРёРµ
    РїРѕ СЃСЃС‹Р»РєРµ, Р° С„Р°Р№Р» РїРѕР»СЊР·РѕРІР°С‚РµР»СЋ РІСЃС‘ СЂР°РІРЅРѕ РЅР°РґРѕ РєР°Рє-С‚Рѕ РїРµСЂРµРЅРµСЃС‚Рё РЅР° С‚РµР»РµС„РѕРЅ.
    """
    payload = await build_export(session)
    target = export_target()
    target.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    return {
        "path": str(target),
        "tracks": len(payload["tracks"]),
        "playlists": len(payload["playlists"]),
        "withoutSource": payload.get("withoutSource", 0),
    }


@router.post("/sync/import", response_model=SyncImportResponse)
async def import_library(
    payload: SyncImportRequest, session: AsyncSession = Depends(get_session)
) -> SyncImportResponse:
    """Р’РѕСЃСЃС‚Р°РЅР°РІР»РёРІР°РµС‚ Р±РёР±Р»РёРѕС‚РµРєСѓ РёР· С„Р°Р№Р»Р° СЌРєСЃРїРѕСЂС‚Р° (СЃРј. GET /sync/export).

    - РўСЂРµРєРё, СѓР¶Рµ РїСЂРёСЃСѓС‚СЃС‚РІСѓСЋС‰РёРµ РЅР° РґРёСЃРєРµ, РѕР±РЅРѕРІР»СЏСЋС‚ `library_sources`.
    - РћС‚СЃСѓС‚СЃС‚РІСѓСЋС‰РёРµ С‚СЂРµРєРё СЃС‚Р°РІСЏС‚СЃСЏ РІ РѕС‡РµСЂРµРґСЊ РѕРґРЅРѕР№ Р·Р°РґР°С‡РµР№ В«РРјРїРѕСЂС‚ Р±РёР±Р»РёРѕС‚РµРєРёВ»
      (kind="sync"), С‡С‚РѕР±С‹ РµС‘ РјРѕР¶РЅРѕ Р±С‹Р»Рѕ СЂР°СЃРєСЂС‹С‚СЊ, РєРѕРЅС‚СЂРѕР»РёСЂРѕРІР°С‚СЊ Рё РѕС‚РјРµРЅРёС‚СЊ
      С†РµР»РёРєРѕРј, РєР°Рє РёРјРїРѕСЂС‚ РїР»РµР№Р»РёСЃС‚Р°.
    - Р—Р°РїРёСЃСЊ Рѕ СЃС‚Р°СЂРѕР№ Р·Р°РіСЂСѓР·РєРµ РЅРµ РѕС‚РјРµРЅСЏРµС‚ СЃРєР°С‡РёРІР°РЅРёРµ: РµСЃР»Рё С„Р°Р№Р»Р° РЅР° РґРёСЃРєРµ
      РЅРµС‚, С‚СЂРµРє РєР°С‡Р°РµС‚СЃСЏ Р·Р°РЅРѕРІРѕ.
    - РџР»РµР№Р»РёСЃС‚С‹ РІРѕСЃСЃС‚Р°РЅР°РІР»РёРІР°СЋС‚СЃСЏ РґР»СЏ С‚СЂРµРєРѕРІ, СѓР¶Рµ РёРјРµСЋС‰РёС…СЃСЏ РЅР° РґРёСЃРєРµ.
      РџРѕСЃР»Рµ Р·Р°РІРµСЂС€РµРЅРёСЏ Р·Р°РіСЂСѓР·РєРё РЅРµРґРѕСЃС‚Р°СЋС‰РёС… С‚СЂРµРєРѕРІ РїРѕРІС‚РѕСЂРЅС‹Р№ РёРјРїРѕСЂС‚ С‚РѕРіРѕ Р¶Рµ
      С„Р°Р№Р»Р° РґРѕР±Р°РІРёС‚ РёС… РІ РїР»РµР№Р»РёСЃС‚С‹.
    """
    await sync_sources_from_tracks(session)

    sources = await sources_by_relative(session)
    url_to_relative: dict[str, str] = {}
    for relative, source in sources.items():
        if source.source_url and source.source_url not in url_to_relative:
            url_to_relative[source.source_url] = relative

    sources_updated = 0
    # РўСЂРµРєРё, РєРѕС‚РѕСЂС‹С… РЅРµС‚ РЅР° РґРёСЃРєРµ: СЃРѕР±РµСЂС‘Рј РёС… РІ РѕРґРЅСѓ Р·Р°РґР°С‡Сѓ, С‡С‚РѕР±С‹ РІ
    # В«Р—Р°РіСЂСѓР·РєР°С…В» Р±С‹Р» РѕРґРёРЅ СЂР°СЃРєСЂС‹РІР°СЋС‰РёР№СЃСЏ РїСѓРЅРєС‚ В«РРјРїРѕСЂС‚ Р±РёР±Р»РёРѕС‚РµРєРёВ», РєР°Рє Сѓ
    # РїР»РµР№Р»РёСЃС‚Р°, Р° РЅРµ РґРµСЃСЏС‚РєРё РѕС‚РґРµР»СЊРЅС‹С… РєР°СЂС‚РѕС‡РµРє РїРѕ РѕРґРЅРѕРјСѓ С‚СЂРµРєСѓ.
    queued: list[tuple[str, str, str, str]] = []  # url, title, artist, platform
    seen_urls: set[str] = set()

    for track in payload.tracks:
        url = track.url.strip()
        if not url or url in seen_urls:
            continue
        seen_urls.add(url)
        relative = track.relative_path.strip() if track.relative_path else ""
        title = (track.title or "").strip()
        artist = (track.artist or "").strip()

        # РЇРІРЅС‹Р№ relative_path РёР· СЌРєСЃРїРѕСЂС‚Р° вЂ” СЃР°РјС‹Р№ РЅР°РґС‘Р¶РЅС‹Р№ СЃРїРѕСЃРѕР± РїСЂРёРІСЏР·РєРё.
        path = resolve_track_path(relative) if relative else None
        if path is not None:
            await remember_source(
                session,
                file_path=path,
                url=url,
                platform=track.platform or "",
                title=title,
                artist=artist,
            )
            url_to_relative[url] = relative
            sources_updated += 1
            continue

        # Р•СЃР»Рё relative_path РЅРµ СѓРєР°Р·Р°РЅ РёР»Рё С„Р°Р№Р» РЅРµ РЅР°Р№РґРµРЅ, РёС‰РµРј РїРѕ URL
        # СЃСЂРµРґРё СѓР¶Рµ РёР·РІРµСЃС‚РЅС‹С… РёСЃС‚РѕС‡РЅРёРєРѕРІ.
        existing_relative = url_to_relative.get(url)
        existing_path = (
            resolve_track_path(existing_relative) if existing_relative else None
        )
        if existing_path is not None:
            await remember_source(
                session,
                file_path=existing_path,
                url=url,
                platform=track.platform or "",
                title=title,
                artist=artist,
            )
            url_to_relative[url] = existing_relative
            sources_updated += 1
            continue

        # РЈР¶Рµ СЃС‚РѕРёС‚ РІ РѕС‡РµСЂРµРґРё РЅР° СЃРєР°С‡РёРІР°РЅРёРµ вЂ” РЅРµ РґСѓР±Р»РёСЂСѓРµРј.
        active = await session.scalar(
            select(Track)
            .where(Track.source_url == url)
            .where(Track.status.notin_(["done", "failed", "skipped"]))
            .limit(1)
        )
        if active is not None:
            continue

        # РЎРєР°С‡Р°РЅ СЂР°РЅРµРµ вЂ” РѕР±РЅРѕРІРёРј РёСЃС‚РѕС‡РЅРёРє, С‚РѕР»СЊРєРѕ РµСЃР»Рё С„Р°Р№Р» РґРµР№СЃС‚РІРёС‚РµР»СЊРЅРѕ
        # РЅР° РјРµСЃС‚Рµ. Р Р°РЅСЊС€Рµ Р·Р°РїРёСЃСЊ Рѕ СЃС‚Р°СЂРѕР№ Р·Р°РіСЂСѓР·РєРµ РјРѕР»С‡Р° В«СЃСЉРµРґР°Р»Р°В» С‚СЂРµРє:
        # С„Р°Р№Р» СѓРґР°Р»С‘РЅ, Р° РёРјРїРѕСЂС‚ РЅРёС‡РµРіРѕ РЅРµ РґРѕР±Р°РІР»СЏР» РІ РѕС‡РµСЂРµРґСЊ.
        done = await session.scalar(
            select(Track)
            .where(Track.source_url == url)
            .where(Track.status == "done")
            .where(Track.file_path.is_not(None))
            .limit(1)
        )
        if done is not None and done.file_path:
            done_path = resolve_track_path(done.file_path)
            if done_path is not None:
                await remember_source(
                    session,
                    file_path=done_path,
                    url=url,
                    platform=track.platform or "",
                    title=title,
                    artist=artist,
                )
                url_to_relative[url] = done.file_path
                sources_updated += 1
                continue

        # Р¤Р°Р№Р»Р° РЅРµС‚ (РЅРµС‚ Р·Р°РїРёСЃРё РЅР° РґРёСЃРєРµ, СЃС‚Р°СЂС‹Р№ РёСЃС‚РѕС‡РЅРёРє РјС‘СЂС‚РІ) вЂ” РєР°С‡Р°РµРј Р·Р°РЅРѕРІРѕ.
        platform = detect_platform(url) or (track.platform or "")
        if not platform:
            continue

        queued.append((url, title or url, artist, platform))

    job: Job | None = None
    if queued:
        platforms = sorted({entry[3] for entry in queued})
        job = Job(
            url="soundtube://library-import",
            platform=platforms[0] if len(platforms) == 1 else "mixed",
            kind="sync",
            title=f"РРјРїРѕСЂС‚ Р±РёР±Р»РёРѕС‚РµРєРё В· {datetime.now().strftime('%d.%m %H:%M')}",
            audio_format=settings.audio_format,
            total=len(queued),
            status="pending",
        )
        for position, (url, title, artist, _platform) in enumerate(queued):
            job.tracks.append(
                Track(
                    position=position,
                    title=title,
                    artist=artist or None,
                    source_url=url,
                    status="pending",
                )
            )
        session.add(job)

    await session.commit()

    if job is not None:
        await session.refresh(job)
        await runner.enqueue(job.id)

    # РџРµСЂРµС‡РёС‚С‹РІР°РµРј sources РїРѕСЃР»Рµ РѕР±РЅРѕРІР»РµРЅРёР№, С‡С‚РѕР±С‹ РїР»РµР№Р»РёСЃС‚С‹ РёСЃРїРѕР»СЊР·РѕРІР°Р»Рё
    # Р°РєС‚СѓР°Р»СЊРЅС‹Р№ РјР°РїРїРёРЅРі URL в†’ С„Р°Р№Р».
    sources = await sources_by_relative(session)
    url_to_relative.clear()
    for relative, source in sources.items():
        if source.source_url and source.source_url not in url_to_relative:
            url_to_relative[source.source_url] = relative

    result = await session.execute(select(Playlist).options(selectinload(Playlist.items)))
    by_name = {item.name.strip().lower(): item for item in result.scalars().unique().all()}

    created = updated = added = skipped = 0
    for entry in payload.playlists:
        name = " ".join(entry.name.split())
        if not name:
            continue
        playlist = by_name.get(name.lower())
        if playlist is None:
            playlist = Playlist(name=name)
            session.add(playlist)
            await session.flush()
            by_name[name.lower()] = playlist
            created += 1
            # РЈ РЅРѕРІРѕРіРѕ РѕР±СЉРµРєС‚Р° РєРѕР»Р»РµРєС†РёСЏ items РµС‰С‘ РЅРµ Р·Р°РіСЂСѓР¶РµРЅР° вЂ” С‡С‚РµРЅРёРµ
            # СЃРїСЂРѕРІРѕС†РёСЂРѕРІР°Р»Рѕ Р±С‹ Р»РµРЅРёРІС‹Р№ SQL, РїРѕС‚РѕРјСѓ СЃС‡РёС‚Р°РµРј СЃ РЅСѓР»СЏ.
            existing: set[str] = set()
            position = 0
            is_new = True
        else:
            is_new = False
            existing = {item.relative_path for item in playlist.items}
            position = max((item.position for item in playlist.items), default=-1) + 1
        touched = False
        new_rows: list[PlaylistTrack] = []
        for url in dict.fromkeys(url.strip() for url in entry.tracks):
            relative = url_to_relative.get(url)
            if relative is None or relative in existing or resolve_track_path(relative) is None:
                skipped += 1
                continue
            # РЎС‚СЂРѕРєРё РґРѕР±Р°РІР»СЏРµРј РЅР°РїСЂСЏРјСѓСЋ, Р° РЅРµ С‡РµСЂРµР· playlist.items.append:
            # Сѓ РЅРѕРІРѕРіРѕ РїР»РµР№Р»РёСЃС‚Р° РєРѕР»Р»РµРєС†РёСЏ РµС‰С‘ РЅРµ Р·Р°РіСЂСѓР¶РµРЅР°, Рё append
            # СЃРїСЂРѕРІРѕС†РёСЂРѕРІР°Р» Р±С‹ Р»РµРЅРёРІС‹Р№ SQL РІ Р°СЃРёРЅС…СЂРѕРЅРЅРѕРј РєРѕРЅС‚РµРєСЃС‚Рµ.
            new_rows.append(
                PlaylistTrack(
                    playlist_id=playlist.id, relative_path=relative, position=position
                )
            )
            existing.add(relative)
            position += 1
            added += 1
            touched = True
        session.add_all(new_rows)
        if touched and not is_new:
            updated += 1

    await session.commit()
    return SyncImportResponse(
        playlists_created=created,
        playlists_updated=updated,
        tracks_added=added,
        tracks_skipped=skipped,
        sources_updated=sources_updated,
        download_jobs_created=1 if job is not None else 0,
        tracks_queued=len(queued),
        job_id=job.id if job is not None else None,
    )


# ---------- РЅР°СЃС‚СЂРѕР№РєРё ----------


@router.get("/settings", response_model=SettingsOut)
async def read_settings() -> SettingsOut:
    return SettingsOut(
        music_dir=str(settings.music_dir),
        data_dir=str(settings.data_dir),
        audio_format=settings.audio_format,
        is_default_music_dir=user_settings.is_default_music_dir(),
    )


@router.patch("/settings", response_model=SettingsOut)
async def update_settings(payload: SettingsUpdate) -> SettingsOut:
    """РњРµРЅСЏРµС‚ РЅР°СЃС‚СЂРѕР№РєРё. `music_dir: null` вЂ” СЃР±СЂРѕСЃ РЅР° Р·РЅР°С‡РµРЅРёРµ РїРѕ СѓРјРѕР»С‡Р°РЅРёСЋ."""
    if "music_dir" in payload.model_fields_set:
        try:
            if payload.music_dir is None:
                user_settings.reset_music_dir()
            else:
                user_settings.set_music_dir(payload.music_dir)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    return await read_settings()


@router.get("/stream")
async def stream(path: str) -> FileResponse:
    file = resolve_track_path(path)
    if file is None:
        raise HTTPException(status_code=404, detail="Р¤Р°Р№Р» РЅРµ РЅР°Р№РґРµРЅ")
    return FileResponse(file)


@router.get("/artwork")
async def artwork(path: str, request: Request) -> Response:
    file = resolve_track_path(path)
    if file is None:
        raise HTTPException(status_code=404, detail="Р¤Р°Р№Р» РЅРµ РЅР°Р№РґРµРЅ")

    cover = await asyncio.to_thread(extract_cover, file)
    if not cover:
        raise HTTPException(status_code=404, detail="РћР±Р»РѕР¶РєР° РЅРµ РЅР°Р№РґРµРЅР°")

    etag = f'"{hashlib.md5(cover).hexdigest()}"'
    if request.headers.get("if-none-match") == etag:
        return Response(
            status_code=304,
            headers={"Cache-Control": "public, max-age=604800", "ETag": etag},
        )

    return Response(
        content=cover,
        media_type=guess_image_mime(cover),
        headers={"Cache-Control": "public, max-age=604800", "ETag": etag},
    )


@router.get("/lyrics", response_model=LyricsResponse)
async def lyrics(
    path: str,
    refresh: bool = False,
    session: AsyncSession = Depends(get_session),
) -> LyricsResponse:
    """Р’РѕР·РІСЂР°С‰Р°РµС‚ С‚РµРєСЃС‚ РїРµСЃРЅРё (СЃРёРЅС…СЂРѕРЅРЅС‹Р№ `.lrc` РёР»Рё РѕР±С‹С‡РЅС‹Р№) СЃ РґРёСЃРєР° Р»РёР±Рѕ РёР· СЃРµС‚Рё."""
    file = resolve_track_path(path)
    if file is None:
        raise HTTPException(status_code=404, detail="Р¤Р°Р№Р» РЅРµ РЅР°Р№РґРµРЅ")

    source = await session.get(LibrarySource, path)
    result = await get_track_lyrics(
        file,
        path,
        refresh=refresh,
        source_url=source.source_url if source is not None else None,
    )
    return LyricsResponse.model_validate(result)


@router.get("/online/{source}/{identifier}/lyrics", response_model=LyricsResponse)
async def online_lyrics(
    source: online.Source,
    identifier: str,
    title: str = Query(min_length=1, max_length=500),
    artist: str = Query(default="", max_length=500),
    duration: float | None = Query(default=None, gt=0, le=86400),
) -> LyricsResponse:
    url = online.playback_url(source, identifier)
    result = await lookup_track_lyrics(
        f"{source}:{identifier}", title=title, artist=artist, duration=duration, source_url=url,
    )
    return LyricsResponse.model_validate(result)


# ---------- РїР»РµР№Р»РёСЃС‚С‹ ----------


def _playlist_summary(playlist: Playlist) -> PlaylistSummary:
    return PlaylistSummary(
        id=playlist.id,
        name=playlist.name,
        track_count=len(playlist.items),
        cover_path=playlist.items[0].relative_path if playlist.items else None,
    )


async def _playlist_detail(playlist: Playlist) -> PlaylistDetail:
    """РЎРѕРїРѕСЃС‚Р°РІР»СЏРµС‚ Р·Р°РїРёСЃРё РїР»РµР№Р»РёСЃС‚Р° СЃ С„Р°Р№Р»Р°РјРё РЅР° РґРёСЃРєРµ."""
    index = {track.relative_path: track for track in await asyncio.to_thread(scan_library)}

    entries: list[LibraryEntry] = []
    missing = 0
    for item in playlist.items:
        track = index.get(item.relative_path)
        if track is None:
            missing += 1
            continue
        entries.append(LibraryEntry.model_validate(track))

    summary = _playlist_summary(playlist)
    return PlaylistDetail(
        id=summary.id,
        name=summary.name,
        track_count=summary.track_count,
        cover_path=summary.cover_path,
        entries=entries,
        missing=missing,
    )


async def _playlist_or_404(playlist_id: str, session: AsyncSession) -> Playlist:
    playlist = await session.get(
        Playlist, playlist_id, options=[selectinload(Playlist.items)]
    )
    if playlist is None:
        raise HTTPException(status_code=404, detail="РџР»РµР№Р»РёСЃС‚ РЅРµ РЅР°Р№РґРµРЅ")
    return playlist


@router.get("/playlists", response_model=list[PlaylistSummary])
async def list_playlists(
    session: AsyncSession = Depends(get_session),
) -> list[PlaylistSummary]:
    result = await session.execute(select(Playlist).order_by(Playlist.created_at))
    return [_playlist_summary(playlist) for playlist in result.scalars().unique().all()]


@router.post(
    "/playlists", response_model=PlaylistSummary, status_code=status.HTTP_201_CREATED
)
async def create_playlist(
    payload: PlaylistCreate,
    session: AsyncSession = Depends(get_session),
) -> PlaylistSummary:
    playlist = Playlist(name=payload.name)
    session.add(playlist)
    await session.commit()
    await session.refresh(playlist, attribute_names=["items"])
    return _playlist_summary(playlist)


@router.get("/playlists/{playlist_id}", response_model=PlaylistDetail)
async def get_playlist(
    playlist_id: str,
    session: AsyncSession = Depends(get_session),
) -> PlaylistDetail:
    return await _playlist_detail(await _playlist_or_404(playlist_id, session))


@router.patch("/playlists/{playlist_id}", response_model=PlaylistSummary)
async def rename_playlist(
    playlist_id: str,
    payload: PlaylistRename,
    session: AsyncSession = Depends(get_session),
) -> PlaylistSummary:
    playlist = await _playlist_or_404(playlist_id, session)
    playlist.name = payload.name
    await session.commit()
    await session.refresh(playlist, attribute_names=["items"])
    return _playlist_summary(playlist)


@router.delete("/playlists/{playlist_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_playlist(
    playlist_id: str,
    session: AsyncSession = Depends(get_session),
) -> Response:
    playlist = await _playlist_or_404(playlist_id, session)
    await session.delete(playlist)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/playlists/{playlist_id}/tracks", response_model=PlaylistDetail)
async def add_playlist_tracks(
    playlist_id: str,
    payload: PlaylistAddTracks,
    session: AsyncSession = Depends(get_session),
) -> PlaylistDetail:
    playlist = await _playlist_or_404(playlist_id, session)

    existing = {item.relative_path for item in playlist.items}
    position = max((item.position for item in playlist.items), default=-1) + 1

    added = 0
    for path in dict.fromkeys(payload.paths):
        if path in existing or resolve_track_path(path) is None:
            continue
        playlist.items.append(PlaylistTrack(relative_path=path, position=position))
        existing.add(path)
        position += 1
        added += 1

    if added:
        await session.commit()
        await session.refresh(playlist, attribute_names=["items"])

    return await _playlist_detail(playlist)


@router.delete("/playlists/{playlist_id}/tracks", status_code=status.HTTP_204_NO_CONTENT)
async def remove_playlist_track(
    playlist_id: str,
    path: str,
    session: AsyncSession = Depends(get_session),
) -> Response:
    playlist = await _playlist_or_404(playlist_id, session)

    for item in list(playlist.items):
        if item.relative_path == path:
            playlist.items.remove(item)
            await session.commit()
            return Response(status_code=status.HTTP_204_NO_CONTENT)

    raise HTTPException(status_code=404, detail="РўСЂРµРєР° РЅРµС‚ РІ СЌС‚РѕРј РїР»РµР№Р»РёСЃС‚Рµ")


__all__ = ["router", "TrackOut"]
