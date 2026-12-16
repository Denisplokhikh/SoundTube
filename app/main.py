from __future__ import annotations

import logging
import mimetypes
import os
import sys
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from app import __version__
from app.core import innertube
from app.api.music import router as music_router
from app.api.routes import router as api_router
from app.core import lan_auth
from app.core.runner import recover_stale_jobs, runner
from app.core.sources import sync_sources_from_tracks
from app.core.user_settings import apply_saved_settings
from app.db import SessionLocal, engine, init_db

# Upstream playback URLs include short-lived signatures.
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)-8s %(name)s: %(message)s",
)

if getattr(sys, "frozen", False):
    BUNDLED_WEB_DIR = Path(sys._MEIPASS).resolve() / "web"
else:
    BUNDLED_WEB_DIR = Path(__file__).resolve().parent.parent / "web"


def resolve_web_dir() -> Path:
    """Внешняя папка web/ перекрывает встроенную.

    Позволяет править фронтенд без пересборки exe: достаточно положить
    index.html/app.js/styles.css рядом с сервером или в %LOCALAPPDATA%\\melodown\\web
    и перезапустить приложение. Путь можно задать и через MELODOWN_WEB_DIR.
    """
    override = os.environ.get("MELODOWN_WEB_DIR")
    if override:
        candidate = Path(override).expanduser()
        if (candidate / "index.html").is_file():
            return candidate.resolve()

    if getattr(sys, "frozen", False):
        base = os.environ.get("LOCALAPPDATA") or os.environ.get("XDG_DATA_HOME")
        candidates = [
            Path(sys.executable).resolve().parent / "web",
            Path(base) / "melodown" / "web" if base else None,
        ]
        for candidate in candidates:
            if candidate and (candidate / "index.html").is_file():
                return candidate.resolve()

    return BUNDLED_WEB_DIR


WEB_DIR = resolve_web_dir()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    apply_saved_settings()
    await init_db()
    async with SessionLocal() as session:
        # Старые базы ещё не знают про library_sources — переносим ссылки из задач.
        await sync_sources_from_tracks(session)
    await runner.start()
    await recover_stale_jobs()
    await innertube.start()
    yield
    await innertube.stop()
    await runner.stop()
    await engine.dispose()


app = FastAPI(
    title="SoundTube",
    version=__version__,
    description="Self-hosted archive for YouTube Music and SoundCloud playlists",
    lifespan=lifespan,
)


@app.exception_handler(RequestValidationError)
async def validation_error_handler(_request, exc: RequestValidationError):
    # Never echo submitted values (cookies/tokens can arrive through /api/music/*).
    errors = [
        {
            "loc": [str(part) for part in error.get("loc", ())],
            "msg": str(error.get("msg", "Invalid request")),
            "type": str(error.get("type", "invalid")),
        }
        for error in exc.errors()
    ]
    return JSONResponse(status_code=422, content={"detail": errors})


@app.middleware("http")
async def lan_pin_guard(request, call_next):
    """Защищает /api/* паролем для всех, кроме самого ПК."""
    if lan_auth.should_guard(request) and not lan_auth.authenticated(request):
        return JSONResponse(
            status_code=401,
            content={"detail": "PIN required", "pin_required": True},
        )
    return await call_next(request)


@app.middleware("http")
async def revalidate_index(request, call_next):
    """HTML-оболочка всегда ревалидируется, чтобы WebView не показал старую сборку UI."""
    response = await call_next(request)
    if request.method in ("GET", "HEAD") and request.url.path in ("/", "/index.html"):
        response.headers["Cache-Control"] = "no-cache"
    return response


app.include_router(api_router)
app.include_router(music_router)

# PWA-манифест должен отдаваться с правильным типом даже на старых Python.
mimetypes.add_type("application/manifest+json", ".webmanifest")

if WEB_DIR.exists():
    logging.getLogger(__name__).info("frontend: %s", WEB_DIR)
    app.mount("/", StaticFiles(directory=WEB_DIR, html=True), name="web")


def main() -> None:
    import uvicorn

    from app.config import settings

    # Pass the app object instead of an import string so the same entry point
    # works inside a PyInstaller bundle.
    uvicorn.run(
        app,
        host=settings.host,
        port=settings.port,
    )


if __name__ == "__main__":
    main()
