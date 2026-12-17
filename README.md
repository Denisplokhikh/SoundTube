<div align="center">

<!-- Logo: swap for a dedicated asset in docs/ if you have one -->
<img src="src-tauri/icons/128x128.png" width="112" alt="SoundTube logo" />

# SoundTube

**A music player and downloader for YouTube, YouTube Music, and SoundCloud on Windows, Linux, and Android.**

[![Android](https://img.shields.io/badge/Android-8.0%2B-3DDC84?style=for-the-badge&logo=android&logoColor=white)](#-download--install)
[![Windows](https://img.shields.io/badge/Windows-10%2F11-0078D6?style=for-the-badge&logo=windows11&logoColor=white)](#-download--install)
[![Linux](https://img.shields.io/badge/Linux-x64-FCC624?style=for-the-badge&logo=linux&logoColor=black)](#-download--install)

[![License: GPL-3.0](https://img.shields.io/badge/License-GPL--3.0-blue?style=for-the-badge)](LICENSE)
[![Release](https://img.shields.io/github/v/release/Denisplokhikh/SoundTube?style=for-the-badge&color=ff6b35)](https://github.com/Denisplokhikh/SoundTube/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/Denisplokhikh/SoundTube/total?style=for-the-badge&color=brightgreen)](https://github.com/Denisplokhikh/SoundTube/releases)
[![Tauri](https://img.shields.io/badge/Tauri-2-24C8D8?style=for-the-badge&logo=tauri&logoColor=white)](https://tauri.app)
[![Kotlin](https://img.shields.io/badge/Kotlin-7F52FF?style=for-the-badge&logo=kotlin&logoColor=white)](https://kotlinlang.org)

[![CI](https://github.com/Denisplokhikh/SoundTube/actions/workflows/ci.yml/badge.svg?branch=main-desktop)](https://github.com/Denisplokhikh/SoundTube/actions/workflows/ci.yml)
[![Android CI](https://github.com/Denisplokhikh/SoundTube/actions/workflows/android-ci.yml/badge.svg?branch=android)](https://github.com/Denisplokhikh/SoundTube/actions/workflows/android-ci.yml)

<sub>[**Features**](#-features) • [**Screenshots**](#-screenshots) • [**Download**](#-download--install) • [**❤️ Donate**](#donate) • [**Tech Stack**](#-tech-stack) • [**Build from Source**](#-build-from-source) • [**Roadmap**](#-roadmap)</sub>

</div>

<p align="center">
  <img src="docs/screenshots/desktop-my-sound.jpg" alt="SoundTube desktop: My Sound page with Recently played tracks" width="100%" />
</p>

---

## About SoundTube

SoundTube is a music player and downloader for YouTube, YouTube Music and SoundCloud. Search and stream music, download tracks and playlists to a tagged local library with cover art, and get a personal mix in **My Sound** from your likes and listening history.

Sign in with YouTube Music to stream from your account and keep your likes, personal playlists and uploads in sync. On desktop, you can save and switch between several accounts.

The Android app brings the same interface to your phone with background playback, offline downloads and YouTube Music streaming. Copy your desktop library over Wi-Fi to listen offline, or open it in your phone's browser.

---

## ✨ Features

### 🎧 Search, download & library

- 🎧 **Three sources, one window** — YouTube, YouTube Music and SoundCloud in one search and one library.
- 📦 **Whole playlists in one click** — A single track, a playlist or a SoundCloud set.
- 🎲 **Mixes without the scroll** — A mix link imports its first 50 tracks, not an endless feed.
- 🏷️ **Tagged on arrival** — ID3 / MP4 / Vorbis / FLAC tags and artwork, saved as `Artist/Album/Artist - Title`.
- 🎚️ **Formats on your terms** — Keep the original stream or convert to MP3, M4A, Opus or FLAC.
- 🔁 **No duplicates** — Tracks are matched by their source URL, so nothing downloads twice.

### ▶️ YouTube Music & streaming

- 🎵 **YouTube Music mode** — Sign in with Google to stream with your account on desktop and Android; desktop keeps several saved accounts and a separate optional OAuth fallback for the library.
- 👥 **Multi-account** — Add and switch saved YouTube accounts; cookies rotate and refresh in the background without silently switching accounts.
- 📚 **Unified library** — With the web session connected, likes, personal playlists and uploads (including a virtual *Uploaded tracks* playlist) load through it, with Google OAuth (`youtube.readonly`) as fallback.
- 🔐 **PoToken at runtime** — The GPL-3.0 `bgutil-ytdlp-pot-provider-rs` sidecar is downloaded on first use, SHA-256 verified, and runs locally on `127.0.0.1:4416`; a custom provider URL is supported.
- 📡 **Resilient streaming** — InnerTubeX (JVM helper) with SABR, URL tail validation (last 256 bytes), a streaming proxy with range caching, and a yt-dlp fallback using the saved session.

### ✨ Player, Android & web

- 📱 **Android playback** — Stream online, listen offline, with lock-screen controls and crossfade.
- ✨ **My Sound** — A personal mix from your likes and history: tune how familiar or fresh it is, and follow artists from their profiles.
- 🌈 **Living artwork** — The full-screen player borrows the cover's palette and pulses with the beat.
- 📝 **Lyrics that follow the song** — Synced lyrics from LRCLIB, cached next to the audio; click a line to jump to it.
- 🔎 **Similar tracks** — Open a track's menu and get YouTube and SoundCloud recommendations, ready to play or download.
- 🔄 **Library transfer** — Audio, artwork and playlists from desktop to Android over Wi-Fi.
- 🌐 **Two languages** — Russian and English.
- 📱 **Your library in the browser** — The same library on any device at home, with a PIN lock and a home-screen icon.
- 🐳 **Docker** — `docker compose up --build` puts the library on a home server.

---

## 📸 Screenshots

<table align="center">
  <tr>
    <td colspan="3" align="center"><img src="docs/screenshots/desktop-my-sound.jpg" width="760" alt="SoundTube desktop: My Sound page with Recently played tracks" /><br /><sub><b>Desktop</b> — My Sound, recently played and personal mixes</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/android/my-sound.png" width="230" alt="SoundTube Android: My Sound home screen with Recently played and Made for you" /><br /><sub><b>Android · My Sound</b> — personal mix, modes and fresh picks</sub></td>
    <td align="center"><img src="docs/screenshots/android/player.png" width="230" alt="SoundTube Android: fullscreen player with Nothing Else Matters by Metallica" /><br /><sub><b>Android · Player</b> — artwork, ratings and playback controls</sub></td>
    <td align="center"><img src="docs/screenshots/android/artist.png" width="230" alt="SoundTube Android: Metallica artist page with popular songs" /><br /><sub><b>Android · Artist</b> — popular songs, subscribe and My Sound</sub></td>
  </tr>
</table>

---

## 🔄 Copy your library to Android

1. On the desktop, open **Settings → Phone** and enable **Allow access over the local network**.
2. Connect the phone to the same network. In the Android app, open **Settings → Sync from PC** and enter the desktop address and PIN.
3. Tap **Sync now** to copy audio, artwork, and playlists. Copied tracks play offline even when the computer is off.

Use desktop 1.7.1 and Android 1.5.0 or later to include tracks that were added manually or have no saved source link.

---

## 📱 Open your library in your phone's browser

SoundTube is one server plus one interface. The desktop app can serve that interface to your phone as well — no cloud, no account, no extra install on the PC side.

1. On the computer open **Settings → Phone** and switch on *Allow access over the local network*. The server restarts on `0.0.0.0` and the card shows the address, a QR code and the PIN.
2. On the phone, join the same Wi-Fi, scan the QR (or type the address), enter the PIN and add the page to your home screen — it opens full-screen like an app.
3. Library, playlists, downloads and the player all work; files stay on the PC.

**PIN.** Requests from the computer itself (`127.0.0.1`) never ask for it, so the desktop app behaves exactly as before. Every other device must log in once and then keeps a signed cookie for 180 days. Five wrong attempts lock that device out for five minutes. *New PIN* on the card rotates it and instantly signs every phone out.

**Nothing listening?** Run `scripts\serve-lan.ps1` — it prints the address and an ASCII QR, or set the environment yourself:

```powershell
$env:MELODOWN_HOST = "0.0.0.0"
uv run uvicorn app.main:app --host 0.0.0.0 --port 8765
```

**If the phone can't open the address**, allow port `8765` for private networks in Windows Firewall (an admin PowerShell does it in one line):

```powershell
New-NetFirewallRule -DisplayName "SoundTube LAN" -Direction Inbound -Protocol TCP -LocalPort 8765 -Profile Private -Action Allow
```

**If the QR shows the wrong address** (VPN or WSL adapter in the way), pin it explicitly with `MELODOWN_LAN_IP=192.168.1.182` in `.env`. Related settings: `MELODOWN_LAN_AUTH=0` disables the PIN entirely, `MELODOWN_PIN` fixes it to a value you choose (then it can't be rotated from the UI).

> The phone UI lives in `web/mobile.css`, `web/mobile.js` and `web/auth.js` and only activates below 820 px, so the desktop layout is untouched. It is a plain HTTP page on purpose — a service worker would not work without HTTPS, so there is no offline cache.

---

## 📥 Download & Install

Download the [latest desktop release](https://github.com/Denisplokhikh/SoundTube/releases/latest) or choose a build from the [Android releases](https://github.com/Denisplokhikh/SoundTube/releases?q=android-v). Desktop releases are distributed under **GPL-3.0** and include [third-party notices](THIRD_PARTY_NOTICES.md), license texts, and corresponding FFmpeg sources and build recipes.

Desktop packages carry updater signatures (`.sig` files) and download new desktop releases in the background. Click **Update** once the package is ready, then restart SoundTube. Linux system packages may ask for administrator approval. Install the first build with updater support manually.

<details>
<summary>Configure update signing for desktop releases</summary>

Generate a signing key once with `npm run tauri signer generate -- --write-keys ~/.tauri/soundtube.key`. Keep a secure backup of the private key for future releases.

In the repository's **Settings → Secrets and variables → Actions**, set the variable `TAURI_UPDATER_PUBLIC_KEY` to the contents of the `.pub` file. Set the secret `TAURI_SIGNING_PRIVATE_KEY` to the contents of the private key file. If you set a password, add it as the `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` secret.

The desktop release workflow signs the installers and adds `latest.json` to the draft after both builds finish. Publish the release as the latest stable desktop release after the manifest job succeeds.

</details>

### 🪟 Windows

| File | What it is |
| :--- | :--- |
| `SoundTube_<version>_x64-setup.exe` | NSIS installer — recommended |
| `SoundTube_<version>_x64_en-US.msi` | MSI package for managed / silent installs |

Download, run, done. Windows 10 and 11 already include WebView2. If SmartScreen shows a warning for a fresh release, choose **More info → Run anyway**.

### 🐧 Linux

| File | What it is |
| :--- | :--- |
| `SoundTube_<version>_amd64.AppImage` | Portable, no installation — `chmod +x` and run |
| `SoundTube_<version>_amd64.deb` | Debian / Ubuntu package |
| `SoundTube-<version>-1.x86_64.rpm` | Fedora / openSUSE package |

> On older distributions the AppImage may need `libfuse2`.

Windows and Linux desktop packages include Deno, FFmpeg and FFprobe. Docker also includes all three tools. [Desktop third-party notices](THIRD_PARTY_NOTICES.md)

> On first use of YouTube Music playback, SoundTube downloads the GPL-3.0 PoToken sidecar (`bgutil-ytdlp-pot-provider-rs`) for your OS from GitHub into its app data directory and verifies its SHA-256 checksum. It is not bundled in the installer.

### 🤖 Android

| File | What it is |
| :--- | :--- |
| `SoundTube-<version>-android.apk` | Universal APK — Android 8.0+ |

Enable *Install unknown apps* for your browser or file manager, then open the APK. `arm64-v8a` and `x86_64` are both included.

<br>

<div align="center">

### [**⬇️ Download the latest release**](https://github.com/Denisplokhikh/SoundTube/releases/latest)

</div>

---

## 🛠 Tech Stack

<table>
<tr>
<td width="50%" valign="top">

### 🖥️ Desktop

**Shell**
- **Rust + Tauri 2** — desktop window, system tray, and package updater
- **Python 3.11 / FastAPI** backend compiled to one binary with **PyInstaller**, spawned as a Tauri sidecar on `127.0.0.1`

**Engine**
- **yt-dlp** — link resolution and stream extraction, plus fallback for YouTube Music
- **InnerTubeX v0.14.0 (Kotlin/JVM)** — YouTube Music playback helper, built by `scripts/build_music.py` and bundled with a `jlink` Java runtime
- **SABR + streaming proxy** — range caching, URL tail validation, and fallback resolution
- **ytmusicapi** — unified YouTube Music library over the web session (OAuth fallback)
- **bgutil-ytdlp-pot-provider-rs** — PoToken sidecar downloaded at runtime (GPL-3.0)
- **ffmpeg** — remuxing and format conversion
- **mutagen** — tags and embedded artwork
- **Pillow** — cover downscaling and WebP compression for the UI
- **SQLite + SQLAlchemy** — job queue that survives restarts

**UI**
- Dependency-free **HTML / CSS / JS** — no bundler, no framework, instant load

</td>
<td width="50%" valign="top">

### 📱 Android

**UI**
- **Android WebView** with the shared HTML, CSS, and JavaScript interface
- **Kotlin** bridge for local library, playback, downloads, and sync

**Architecture**
- **Hilt** — dependency injection
- **Room** — local library, schema migrations committed
- **WorkManager** — unique work queues per track/playlist, retries with backoff
- **Media3 / ExoPlayer + MediaSessionService** — background playback, lock-screen controls
- **Ktor + kotlinx.serialization** — LAN sync and JSON import/export

**Engine**
- **youtubedl-android** — yt-dlp, ffmpeg and aria2c as native libraries

</td>
</tr>
</table>

```text
soundtube/
├── app/          FastAPI core: queue, downloader, naming, tagging, platform parsers, YouTube session/library
├── desktop-music/ Kotlin JVM music helper (InnerTubeX, PoToken integration)
├── web/          the entire desktop UI — plain HTML/CSS/JS
├── src-tauri/    Rust shell, WebView login, sidecar wiring, bundle config
├── scripts/      build, release and dev helpers
└── tests/        pytest suite for the download and YouTube Music pipelines
```

---

## 🚀 Build from Source

### Prerequisites

| Tool | Version | Needed for |
| :--- | :--- | :--- |
| [Python](https://python.org) + [uv](https://docs.astral.sh/uv/) | 3.11+ | Backend and sidecar |
| [Node.js](https://nodejs.org) | 20+ | Tauri CLI |
| [Rust](https://rustup.rs) | 1.77.2+ | Desktop shell |
| [Deno](https://docs.deno.com/runtime/getting_started/installation/) | 2.3+, on `PATH` | YouTube downloads when running the Python server directly |
| [FFmpeg and FFprobe](https://ffmpeg.org/download.html) | recent, on `PATH` | Audio processing when running the Python server directly |
| JDK | 17 (`java` and `jlink` on `PATH`) | Desktop music helper and Android |
| Android SDK | API 35 | Android |

Desktop sidecar builds run `scripts/build_music.py`, which builds the Kotlin `desktop-music` helper with its Gradle wrapper and creates a `jlink` runtime inside `desktop-music/runtime`.

```bash
git clone https://github.com/Denisplokhikh/SoundTube.git
cd SoundTube
```

### 🖥️ Desktop (Windows)

```powershell
uv sync --extra dev
npm install

# build the Python sidecar and launch the app
powershell -ExecutionPolicy Bypass -File scripts\desktop.ps1
```

Build an installer:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\build-desktop.ps1
# → src-tauri\target\release\bundle\
```

Only one copy runs per user: clicking the desktop or taskbar shortcut again brings the existing window back (from the tray, if it was hidden) instead of starting a second app and a second server.

For a backend-only run, build the music helper once, install Deno, FFmpeg and FFprobe and make them available on `PATH`, then start the server with hot reload.

```powershell
uv run python scripts/build_music.py
uv run uvicorn app.main:app --reload --port 8765
# → http://127.0.0.1:8765
```

The web-session YouTube Music flow needs no Google Cloud project. The optional OAuth fallback for the library needs a Google Data API v3 Desktop OAuth client in `build/google-client.json` before packaging the sidecar (or `SOUNDTUBE_GOOGLE_CLIENT_ID` / `SOUNDTUBE_GOOGLE_CLIENT_SECRET` in development). GitHub Actions reads it from the `SOUNDTUBE_GOOGLE_DESKTOP_JSON` secret. Do not commit the client JSON or tokens.

### 🐧 Desktop (Linux)

```bash
sudo bash scripts/linux/deps.sh   # system packages, Rust, Node, uv
bash scripts/build-linux.sh       # builds in ~/build/soundtube for speed
# → dist/linux/*.deb and *.AppImage
```

Add `--in-place` to build inside the repository instead of a sync copy. Linux builds use the same `scripts/build_music.py` step and also require JDK 17 with `jlink` on `PATH`. The desktop YouTube Music flow has not been verified on Linux yet.

### 🤖 Android

Build the Android app from the [`android` branch](https://github.com/Denisplokhikh/SoundTube/tree/android).

```bash
git switch android
cd android
./gradlew assembleDebug
# → app/build/outputs/apk/debug/app-debug.apk

./gradlew assembleRelease   # signed via ANDROID_KEYSTORE_* env vars; debug key otherwise
```

The app targets API 35, supports Android 8.0+ and builds only for `arm64-v8a` and `x86_64` — the ABIs shipped by `youtubedl-android`.

### 🧪 Tests

```bash
uv run pytest
```

The YouTube Music, session, account and web-library tests use mocked responses; live Google sign-in with a real account is not yet verified.

---

## 🗺 Roadmap

- [x] Desktop application on Tauri 2
- [x] Native Android app with offline playback
- [x] Library export from the desktop app and import button on Android (JSON)
- [x] Import JSON from PC to PC — missing tracks are re-downloaded as one “Library import” job
- [x] Full desktop-to-Android library transfer over Wi-Fi
- [x] Shared mobile interface and Android crossfade
- [x] Desktop YouTube Music mode: web-session sign-in, multi-account, PoToken sidecar and unified library (OAuth fallback)
- [ ] Add more download sources
- [ ] Android widgets

Got an idea or found a bug? [Open an issue](https://github.com/Denisplokhikh/SoundTube/issues) — pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). Found a security issue? Please report it privately as described in [SECURITY.md](SECURITY.md).

---

<a name="donate"></a>

## ❤️ Support SoundTube

If you enjoy SoundTube, you can support development with a **USDT** donation.

Use the same address on either network.

```text
0x709a028517d15a186da756747ad95b337f072515
```

- **BNB Smart Chain (BEP-20)** — recommended for lower fees.
- **Ethereum (ERC-20)**

Donations are optional. All features remain free. Thank you for supporting SoundTube!

---

## 📄 License

SoundTube is licensed under the **GNU General Public License v3.0 (GPL-3.0)** — see [LICENSE](LICENSE). Desktop builds bundle GPL-3.0 components, including InnerTubeX in the JVM music helper, and code adapted from LiMusic and Metrolist. The PoToken sidecar (`bgutil-ytdlp-pot-provider-rs`, GPL-3.0) is downloaded at runtime from its upstream release. Third-party notices, license texts, and corresponding FFmpeg sources and build recipes are attached to [desktop releases](https://github.com/Denisplokhikh/SoundTube/releases) — see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). If you redistribute modified builds, follow GPL-3.0: provide the corresponding source and keep notices intact.

---

## ⚠️ Disclaimer

SoundTube is an **educational, personal-use** project. It does not host, index, or distribute any copyrighted content — it only downloads media that *you* point it at, into *your* local library.

Downloading content may violate the terms of service of the source platforms and the copyright laws of your country. **You are responsible for how you use this tool.** The software is provided "as is", without warranty of any kind. If you are a rights holder and believe your work is being misused, open an issue and it will be addressed.

The optional desktop YouTube Music mode uses an unofficial YouTube web session and private InnerTube API; it is not affiliated with or endorsed by YouTube or Google, and using unofficial clients may violate YouTube's terms of service or put your account at risk.

---

<div align="center">

### Enjoying SoundTube?

**It takes one click — and it helps the project more than you think.**

[![Star this repository](https://img.shields.io/badge/⭐_Star_this_repo-181717?style=for-the-badge&logo=github&logoColor=white)](https://github.com/Denisplokhikh/SoundTube/stargazers)

[![Star History Chart](https://api.star-history.com/svg?repos=Denisplokhikh/SoundTube&type=Date)](https://star-history.com/#Denisplokhikh/SoundTube&Date)

<sub>Built with Rust, Python and Kotlin — because your music player shouldn't need a data center.</sub>

</div>
