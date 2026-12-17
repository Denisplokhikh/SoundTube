# Contributing to SoundTube

Thanks for your interest in SoundTube! Issues and pull requests are welcome.

## Before you start

- Search existing issues and pull requests to avoid duplicates.
- For larger features or refactors, open an issue first to discuss the approach.
- Never commit secrets: Google OAuth client JSON, cookies, tokens, signing keys or `.env` files.
- Security issues go through [SECURITY.md](SECURITY.md), not public issues.

## Project layout

- `app/` — FastAPI backend: queue, downloader, naming, tagging, platform parsers, YouTube session and library.
- `desktop-music/` — Kotlin JVM helper (InnerTubeX, PoToken integration).
- `web/` — desktop and mobile web UI in plain HTML/CSS/JS; no bundler and no framework.
- `src-tauri/` — Tauri 2 desktop shell, WebView login, sidecar wiring and bundle config.
- `scripts/` — build, release and development helpers.
- `tests/` — pytest suite for downloads and the YouTube Music pipeline.
- The Android app lives on the [`android` branch](https://github.com/Denisplokhikh/SoundTube/tree/android) under `android/`.

## Development

Prerequisites and full setup instructions are in the README ([Build from Source](README.md#-build-from-source)).

Short version for the desktop app and backend:

```powershell
uv sync --extra dev
npm install
uv run pytest
```

Run the app in development mode on Windows:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\desktop.ps1
```

For Android, switch to the `android` branch and run the unit tests from `android/` (JDK 17 and Android SDK API 35 required):

```bash
./gradlew :app:testDebugUnitTest
```

## Making changes

- Keep changes focused; update the README or docs when behavior or UI changes.
- Match the existing style: the web UI stays dependency-free plain HTML/CSS/JS unless a new build tool is discussed first.
- Add or update tests in `tests/` for backend changes; Android unit tests live next to the code on the `android` branch.
- Run `uv run pytest` before opening a pull request and make sure CI passes.

## Pull requests

- Describe what changed and why; link related issues.
- Include screenshots or a short recording for UI changes.
- Mention which platforms you tested (Windows, Linux, Android).
- By contributing, you agree that your changes are licensed under GPL-3.0.
