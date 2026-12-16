# Linux parity audit — YouTube web-session auth and desktop playback

Date: 2026-12-15

Scope: Linux compatibility of the new YouTube web-session login/refresh, session storage,
personal web library, JVM InnerTubeX helper, PoToken sidecar download, and desktop
build/packaging scripts.

Host used for verification: Windows only. No Linux runtime, GTK/WebKitGTK window, or
Linux packaging was executed here. The Windows checks performed were:

- `cargo check --manifest-path src-tauri/Cargo.toml` — passed (Windows target; it does not
  compile `cfg(target_os = "linux")` branches).
- `uv run --no-sync pytest --basetemp "$env:TMP\run" -q` with the custom temp directory —
  `239 passed, 1 skipped, 1 warning in 22.60s` on the final run; `tests/test_linux_parity.py` adds 4
  targeted tests for the Python changes below).
- GitHub release API lookup for `jim60105/bgutil-ytdlp-pot-provider-rs` tag `v0.8.1` to
  verify the Linux asset names and SHA-256 values in `Main.kt`.
- `Gradle installDist`, PyInstaller, and `cargo build` were deliberately **not** run.

---

## 1. Summary of changes and status

| Area | Finding | Action |
| --- | --- | --- |
| `src-tauri/src/youtube_auth.rs` | Linux needs `run_on_main_thread` for WebKitGTK cookie reads/clears; already implemented. Windows branch preserved. | Verified, no change to existing cfg logic |
| `src-tauri/src/youtube_auth.rs` | wry force-enables WebGL on WebKitGTK, and Tauri's `additional_browser_args` is Windows-only; login/refresh windows had no Linux WebGL-off path. | **Changed**: added Linux-only `with_webview` → `set_enable_webgl(false)` and `webkit2gtk` target dependency |
| `desktop-music/src/main/kotlin/Main.kt` | Linux x86_64/aarch64 asset names and SHA-256 values, ELF detection, executable bit handling, data-dir wiring. | Verified against GitHub API and source; no production change needed |
| `scripts/build_music.py` | `(runtime/bin).is_dir()` reused a runtime copied from another host OS (e.g. Windows runtime via WSL/rsync), causing jlink to be skipped and a broken Linux bundle. | **Changed**: host marker + host `java`/`java.exe` check, remove stale runtime, resolve `jlink` from PATH or `JAVA_HOME` |
| `scripts/build-linux.sh` | rsync copied `desktop-music/runtime`, `.gradle`, `.kotlin` from the source tree into the Linux build directory. | **Changed**: added rsync excludes for `desktop-music/runtime`, `.gradle`, `.kotlin` |
| `scripts/linux/deps.sh` | Local Linux build deps omitted the JDK required by `build_music.py` (`java` + `jlink`). | **Changed**: added `openjdk-17-jdk-headless` |
| `.gitattributes`, `scripts/build-sidecar.sh` | Shell scripts/gradlew need LF; `scripts/build-sidecar.sh` working copy had CRLF despite the existing `scripts/**/*.sh` rule, and `desktop-music/gradlew` was not covered. | **Changed**: added `desktop-music/gradlew text eol=lf`; normalized `scripts/build-sidecar.sh` working copy to LF |
| `melodown-server.spec` | Linux executable/data layout and `desktop-music/runtime` packaging. | Verified; no change needed (but real Linux PyInstaller extraction still needs testing) |
| `app/core/youtube_session.py` | Session/account files were already chmodded 0600, but the cookie temp file was briefly created with default umask and the fast path of `netscape_cookie_file()` did not re-assert 0600. | **Changed**: private writes use `os.open(..., 0o600)`, chmod temp+final, and fast-path chmod |
| `app/core/innertube.py` | `proc.kill()` only killed the JVM, not the `bgutil` child it starts; `lib/jspawnhelper` was not covered by the chmod guard; SABR launch failure was unhandled. | **Changed**: POSIX process groups (`start_new_session`, `killpg`), chmod both `java` and `lib/jspawnhelper`, catch SABR launch errors |
| `app/core/web_library.py` | No OS-specific paths/permissions/subprocesses; proxy handling via requests. | Verified, no change |
| `app/core/ytdlp.py`, `app/core/online.py` | `.exe` suffixes and `ffmpeg`/`deno` lookup already branch on `os.name`; media tools are staged with 0755 on POSIX. | Verified, no change |
| `src-tauri/src/lib.rs` | `kill_tree` only read `/proc/<pid>/task/<pid>/children` (leader thread), which can miss the JVM child and the JVM-spawned bgutil child on Linux, leaving orphans after SIGKILL on app exit. | **Changed**: scan `/proc/<pid>/task/*/children` for all threads |
| Proxy environment variables | `HTTPS_PROXY`/`HTTP_PROXY` are honored by Python HTTP clients/yt-dlp but ignored by the JVM helper; only `MELODOWN_PROXY` disables the helper. | Documented below; **needs design/Linux testing** (no code change) |

---

## 2. Detailed findings

### 2.1 Tauri shell: `src-tauri/src/youtube_auth.rs`

#### Existing Linux parts (verified)

- Non-Windows cookie read dispatches to the main thread:
  `src-tauri/src/youtube_auth.rs:95-114` (`read_window_cookies`). This is required because
  wry's WebKitGTK `cookies()` loops on `gtk::main_iteration()` until the async cookie
  callback fires (`wry-0.57.1/src/webkitgtk/mod.rs:1160-1179`).
- Non-Windows cookie clearing also dispatches to the main thread:
  `src-tauri/src/youtube_auth.rs:146-156` (`clear_google_cookies`), calling
  `clear_google_cookies_now` at `src-tauri/src/youtube_auth.rs:125-139`. The Windows branch
  at `src-tauri/src/youtube_auth.rs:141-144` and `85-93` is preserved untouched.
- Window creation/close and login/refresh flows already go through `run_on_main_thread`
  (`src-tauri/src/youtube_auth.rs:220-275`, `297-358`), and window closing is dispatched
  from the worker thread (`src-tauri/src/youtube_auth.rs:116-123`).
- All windows use the same Tauri `WebContext` key (no per-window `data_directory`):
  `tauri-runtime-wry-2.12.3/src/lib.rs:4714` keys the context by
  `webview_attributes.data_directory`, so the main window's cookie manager and the login
  window's cookie manager are shared on Linux (and persistent storage is set in
  `wry-0.57.1/src/webkitgtk/web_context.rs:32-48`). Therefore `clear_google_cookies_now`
  on `"main"` clears `.google.com`/`.youtube.com` cookies for the login webview too.
- `LOGIN_UA` is Safari-like for all non-Windows targets (`src-tauri/src/youtube_auth.rs:32-38`);
  this is the intended WebKitGTK/WKWebView compatibility path.

#### WebGL disabled on Linux (changed)

- Added `configure_login_webview` at `src-tauri/src/youtube_auth.rs:40-55`:
  on `cfg(target_os = "linux")` it calls `window.with_webview(...)`, obtains the WebKitGTK
  `Settings` and calls `set_enable_webgl(false)`; other targets get an empty stub at lines
  54-55.
- Called after building both the login window (`src-tauri/src/youtube_auth.rs:246-250`) and
  the hidden refresh window (`src-tauri/src/youtube_auth.rs:325-329`).
- Why this was needed:
  - wry's WebKitGTK backend unconditionally enables WebGL in its default settings
    (`wry-0.57.1/src/webkitgtk/mod.rs:441`: `settings.set_enable_webgl(true)`).
  - Tauri's `WebviewWindowBuilder::additional_browser_args` is documented as unsupported on
    Linux/macOS (`tauri-2.12.5/src/webview/mod.rs:1019-1033`), so it cannot be used for this.
  - `webkit2gtk` 2.0.2 was already pulled into `Cargo.lock` transitively by
    `wry`/`tauri-runtime-wry`; we only declared it as a direct Linux target dependency at
    `src-tauri/Cargo.toml:28-31` (`webkit2gtk = "=2.0.2"`). No new Linux crate version or
    system package is introduced beyond the already-required `libwebkit2gtk-4.1-dev`.
  - Windows build impact: the dependency and function body are behind
    `cfg(target_os = "linux")`; the Windows-target `cargo check` passed, and `Cargo.lock`
    only gained `"webkit2gtk"` in the `melodown` dependency list.
- Note: `with_webview` is asynchronous (`send_user_message` in Tauri), so the setting is
  applied shortly after the initial page load begins. That should be before Google's
  sign-in scripts need WebGL, but this timing must be checked on a real Linux desktop.

**Still needs a real Linux machine:**

1. Compile the Linux branch (`cargo check`/`cargo build` on Linux or CI); the Windows
   `cargo check` cannot type-check `cfg(target_os = "linux")`.
2. Confirm login window renders and completes Google sign-in under WebKitGTK with the
   Safari UA and WebGL off; confirm no blank window / GPU process crash.
3. Confirm the hidden `music.youtube.com` refresh window actually loads and re-mints
   cookies on GTK (hidden/unmapped webview behavior), and that the 30-minute keepalive loop
   does not leave a stuck window.
4. Confirm "Add account" clears shared cookies and "Logout" removes both cookies and the
   sidecar session; confirm cookie reading does not block/deadlock the GTK main loop
   (`wry`'s `cookies()` loop has no timeout of its own).

### 2.2 Kotlin helper: `desktop-music/src/main/kotlin/Main.kt`

#### PoToken binary assets (verified, no change)

`binarySpec()` (`Main.kt:289-312`) was checked against the GitHub release API for
`jim60105/bgutil-ytdlp-pot-provider-rs` `v0.8.1`:

- Linux x86_64: asset `bgutil-pot-linux-x86_64`, SHA-256
  `e7c264a574fa2705b6e5dc62283a8a4e80130f27b9d7e9df44e6b09aa6151a87` — matches
  `Main.kt:301-303` and the release asset digest (`50,990,856` bytes).
- Linux aarch64: asset `bgutil-pot-linux-aarch64`, SHA-256
  `4f4a1f681dba45e695e1c14d314517da180a1fd374afd09d634fd80ef6d0284b` — matches
  `Main.kt:306-308` and the release asset digest (`54,147,304` bytes).
- Windows x86_64 values at `Main.kt:296-298` also match the release.

`isNativeBinary()` (`Main.kt:314-326`) accepts little-endian ELF magic (`7F 45 4C 46`) in
addition to Mach-O/PE, and the SHA-256 pin is exact per OS/arch. Linux executable handling
(`Main.kt:238-263`) verifies an existing file, calls `setExecutable(true)` (owner execute)
or `canExecute()`, downloads to `bgutil-ytdlp-pot-provider-rs.download`, verifies SHA/size,
moves into place, then sets execute permission. This is correct for a normal user-owned
data directory; a `noexec` mount would need a fallback/error message (not changed).

Data-dir wiring is consistent:

- Desktop app: `src-tauri/src/lib.rs:230-234` sets `MELODOWN_DATA_DIR` to the Tauri app
  local data directory `.../data`; Python passes `settings.data_dir` to the JVM as
  `-Dmusic.data.dir=...` (`app/core/innertube.py:82`); Kotlin reads it at
  `Main.kt:607-611`.
- Fallback chain in Kotlin is `music.data.dir` → `MELODOWN_DATA_DIR` → `~/.soundtube`.
  The last fallback differs from Python's frozen default (`~/.melodown/data` or
  `$XDG_DATA_HOME/melodown/data`, `app/config.py:19-27`), but it is only used when running
  the JVM helper standalone; the packaged app always passes `-Dmusic.data.dir`.

Process cleanup in Kotlin: `SidecarTokenProvider` has a shutdown hook destroying the
sidecar (`Main.kt:121-125`) and `close()` does the same (`Main.kt:367-380`). If the JVM is
killed with SIGKILL by the Python parent, JVM shutdown hooks do not run; this is addressed
on the Python side with POSIX process groups and on the Tauri side with the process-tree
scan (see 2.4 and 2.5).

**Still needs a real Linux machine:** actually download/verify/execute both Linux assets in
a Linux data dir, verify `setExecutable` works on the target filesystem, and verify the
sidecar dies with the JVM (including after a hard kill / app exit).

### 2.3 Build and packaging scripts

#### `scripts/build_music.py` (changed)

Previously lines 9-12 only checked `(root / "runtime/bin").is_dir()` before running
`jlink`. If a Windows-built `desktop-music/runtime` was copied into a Linux worktree (the
WSL/shared-folder flow used by `scripts/build-linux.sh`), that check succeeded, `jlink`
was skipped, and PyInstaller packaged a Windows runtime into the Linux sidecar. The new
script:

- Detects host runtime by the host-specific Java binary name (`runtime/bin/java` on POSIX,
  `runtime/bin/java.exe` on Windows) and a new `.soundtube-host` marker containing
  `os.name` + machine (`scripts/build_music.py:12-21`).
- Deletes a stale/mismatched runtime before running `jlink` (lines 22-24).
- Resolves `jlink` from PATH, falling back to `$JAVA_HOME/bin/jlink` (lines 25-28), and
  emits a clear JDK 17 error if missing (lines 29-32).
- Still runs `sh gradlew installDist` on POSIX and `gradlew.bat` on Windows
  (`scripts/build_music.py:9-10`), then writes the host marker after `jlink` (line 47).

**Needs real Linux machine:** clean Linux build and the WSL/shared-runtime scenario. In
particular confirm `sh gradlew` gets LF line endings (now guarded by `.gitattributes`) and
the resulting `runtime/bin/java -version` runs.

#### `scripts/build-linux.sh` (changed)

rsync now excludes `desktop-music/runtime`, `desktop-music/.gradle`, and
`desktop-music/.kotlin` (`scripts/build-linux.sh:57-59`) so host-specific Windows runtimes
and caches are not copied into the Linux build directory. This complements the
`build_music.py` host check.

#### `scripts/linux/deps.sh` (changed)

Added `openjdk-17-jdk-headless` at `scripts/linux/deps.sh:25`. `docs/desktop-music.md:5`
already states that JDK 17 with `java` and `jlink` is required; the GitHub workflow installs
Temurin 17 (`.github/workflows/release-desktop.yml:104-107`), but local `deps.sh` did not.
This provides `java` and `jlink` for `scripts/build_music.py`.

#### Line endings and shell script portability (changed)

- `.gitattributes:1` already forced `scripts/**/*.sh` to LF; added
  `.gitattributes:2` for `desktop-music/gradlew` (untracked Gradle wrapper currently LF).
- Converted the working copy of `scripts/build-sidecar.sh` from CRLF to LF. Bash treats
  CRLF as part of commands/heredoc terminators and fails on Linux/WSL; Git's index
  normalization plus the `.gitattributes` rule should keep it LF on checkout.
- `scripts/build_music.py` now written with LF; `melodown-server.spec` and
  `gradlew.bat` remain CRLF-safe (Python/Windows batch).

#### `scripts/build-sidecar.sh` (verified; only line-ending normalization)

- Triple fallback (`scripts/build-sidecar.sh:16-31`) maps `aarch64`/`arm64` to
  `aarch64-unknown-linux-gnu`, otherwise `x86_64-unknown-linux-gnu`; suffix is empty for
  Linux (`lines 28-31`).
- `uv sync --locked --python 3.13 --extra dev` (line 34), media tool preparation (line 36),
  `uv run python scripts/build_music.py` (line 37), PyInstaller (line 38), and
  `chmod +x` on the final binary (line 49) are Linux-compatible.
- Note: `scripts/build-sidecar.sh:37` uses `uv run` without `--no-sync`; it is harmless
  after the locked sync, but keeping the rest of the script's `--no-sync` convention would
  avoid an extra lock check.

#### `melodown-server.spec` (verified, no change)

- `desktop-music/runtime` and `build/install/music/lib` are added as `datas`
  (`melodown-server.spec:19-22`). On Linux, jlink produces `runtime/bin/java` and
  `runtime/lib/jspawnhelper`, both executable. PyInstaller 6.x converts `DATA` entries with
  `os.access(src_name, os.X_OK)` into binary entries so the executable bit is restored on
  extraction (installed PyInstaller `building/api.py:332-336`); `scripts/prepare_media_tools.py:110-113`
  sets 0755 on POSIX for deno/ffmpeg/ffprobe, and the spec's suffix logic at lines 37-42
  matches the no-suffix Linux names.
- `console=False` at `melodown-server.spec:73` is ignored by PyInstaller on POSIX (normal
  executable there).
- `scripts/build_music.py` now guarantees the runtime exists and matches the host before
  the spec runs in both sidecar build scripts.

**Still needs real Linux machine:** run `scripts/build-sidecar.sh` and
`scripts/build-linux.sh` (or the GitHub Actions `ubuntu-22.04` job), launch the resulting
`.deb`/AppImage, check `desktop-music/runtime/bin/java` and
`desktop-music/runtime/lib/jspawnhelper` are executable after PyInstaller onefile
extraction, and confirm glibc compatibility of the jlink runtime on the target distro.
Also verify the embedded Linux binary sidecar runs from the installed read-only package.

### 2.4 Python playback/session code

#### `app/core/innertube.py` (changed)

- Runtime permission guard now covers both `runtime/bin/java` and
  `runtime/lib/jspawnhelper` (`app/core/innertube.py:63-73`), catching `OSError`. The JDK's
  `ProcessBuilder` on Linux uses `jspawnhelper`; both may lose execute permission if the
  bundle is unpacked without preserving modes. It also wraps the `chmod` so a read-only
  layout does not crash `start()`.
- Every POSIX Java launch now creates its own session/process group
  (`app/core/innertube.py:74-92`: `start_new_session=True`). `_terminate()`
  (`app/core/innertube.py:96-111`) sends `SIGKILL` to the whole process group via
  `os.killpg(os.getpgid(proc.pid), SIGKILL)` and falls back to `proc.kill()` if the group
  is gone. `stop()` uses it on the 2.5 s graceful-exit timeout
  (`app/core/innertube.py:162-176`), and SABR `close()` uses it at
  `app/core/innertube.py:139-140`. This prevents an orphaned `bgutil-ytdlp-pot-provider-rs`
  server when the JVM is killed without running its shutdown hook, and covers both the
  main helper and one-shot SABR helpers.
- `sabr()` now catches `_launch` `OSError`/`NotImplementedError` and returns `None`
  (`app/core/innertube.py:132-135`) instead of propagating a launch failure.
- Windows behavior is unchanged: `start_new_session` is POSIX-only, and the
  `creationflags=0` value is accepted by `subprocess` on POSIX (as before).

#### `app/core/youtube_session.py` (changed)

- Private storage now goes through `_restrict_permissions()` and
  `_write_private_text()` (`app/core/youtube_session.py:381-402`):
  - the temporary file is opened with mode `0600` from the start (no brief world-readable
    window while writing cookies),
  - temp and final paths are `chmod(0o600)` best-effort (Windows ignores/handles it),
  - `os.replace` remains atomic in the same directory.
- `netscape_cookie_file()` now re-asserts `0600` on the existing fast path as well
  (`app/core/youtube_session.py:574-577`) and uses the same private writer when creating
  the jar (`line 591`). Session path/account path remain under `settings.data_dir`
  (`lines 363-368`, `563-564`), which the desktop shell sets via `MELODOWN_DATA_DIR`
  (`src-tauri/src/lib.rs:230-234`). On frozen non-Windows dev runs the fallback is
  `$XDG_DATA_HOME/melodown/data` or `~/.melodown/data` (`app/config.py:19-27`).
- Existing test coverage was extended in `tests/test_linux_parity.py` to record chmod
  calls; actual POSIX permission bits still need checking on Linux (`stat -c '%a'`).

#### `app/core/web_library.py` (verified, no change)

- `ytmusicapi` browser-auth headers (`web_library.py:33-56`) and client construction
  (`lines 59-69`) are platform-neutral. `proxies = {"https": settings.proxy} if
  settings.proxy else None` (`line 64`) uses `requests`; when `None`, requests honors the
  usual environment proxy variables on Linux.
- No subprocesses, executable bits, or OS-specific paths are involved. `cache_clear` and
  fallback to OAuth in `app/api/music.py` remain unchanged.

#### `app/core/ytdlp.py` and `app/core/online.py` (verified, no change)

- Bundled tool names branch on `os.name` (`ytdlp.py:35-41` for deno/ffmpeg and
  `online.py:593-595` for ffmpeg); Linux filenames have no `.exe` suffix, matching
  `prepare_media_tools.py:97-113` and `melodown-server.spec:37-42`.
- `creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)` yields `0` on POSIX
  (`online.py:606`), which is accepted by `subprocess.Popen`.
- Cookie jar reuse for yt-dlp is via `youtube_session.netscape_cookie_file()`
  (`ytdlp.py:43-48`), now protected with 0600 as above.

#### Proxy environment variables — known gap (documented, not changed)

- `settings.proxy` (`MELODOWN_PROXY`) disables the JVM helper in `innertube.start()`
  (`innertube.py:115-120`), `available()` (`lines 179-180`) and `sabr()` (`line 130`), so
  playback falls back to yt-dlp which gets `options["proxy"]` (`ytdlp.py:49-50`).
- `httpx` calls in `youtube_session._post_inner_tube` (`youtube_session.py:295-304`) and
  `web_library` via requests respect standard env proxies when `settings.proxy` is unset;
  yt-dlp/httpx in `online.py`/`ytdlp.py` do too.
- However, the JVM helper ignores `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY` environment
  variables (Java `HttpClient`/OkHttp do not read them by default), while `available()`
  still returns true if only those env vars are set. On Linux with a system-wide env proxy,
  the helper's direct connections will time out and playback only succeeds after the
  yt-dlp fallback delay; SABR/login flows may also bypass the proxy.
- Safe workaround today: set `MELODOWN_PROXY` (which disables the helper and uses the
  yt-dlp path). A full fix would either detect standard proxy env vars (with `NO_PROXY`
  handling) and disable/marshal the helper, or pass proxy settings into the JVM explicitly;
  that needs design and real Linux network testing, so it was not changed here.

### 2.5 Process tree cleanup on Linux: `src-tauri/src/lib.rs`

- `child_pids()` (`src-tauri/src/lib.rs:344-364`) previously read only
  `/proc/{pid}/task/{pid}/children`. With the new JVM helper, the JVM can spawn
  `bgutil-ytdlp-pot-provider-rs` from a `Dispatchers.IO` thread (and the JVM itself is a
  child of the Python server process), so the leader-thread file can miss descendants.
  `kill_tree()` uses this list and sends SIGKILL on Linux (`lib.rs:378-403`), while the
  FastAPI lifespan's graceful `innertube.stop()` (`app/main.py:75-77`) is not run when
  Tauri kills the sidecar tree on exit.
- The new implementation reads every `/proc/{pid}/task/*/children` file, flattens and
  deduplicates the child PIDs. If `/proc` is unavailable it returns an empty list exactly
  as before (so macOS behavior is unchanged). The snippet was type-checked with `rustc`
  standalone on Windows, but the `/proc` behavior needs Linux verification.
- **Needs real Linux machine:** exit the app during playback and verify no `MainKt` Java
  process or `bgutil-ytdlp-pot-provider-rs` remains (`pgrep -af`), including when the
  sidecar is killed while the JVM/bgutil tree is active. Also verify in the target
  sandbox/container that `/proc/<pid>/task/*/children` is readable (it can be restricted
  by hidepid/container policies).

---

## 3. Files changed in this pass

- `src-tauri/src/youtube_auth.rs` — Linux WebGL-off helper and calls.
- `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock` — Linux-only direct `webkit2gtk = "=2.0.2"` dependency.
- `src-tauri/src/lib.rs` — scan all `/proc/<pid>/task/*/children` in `child_pids`.
- `app/core/innertube.py` — POSIX process group cleanup, `jspawnhelper`/`java` chmod guard, SABR launch error handling.
- `app/core/youtube_session.py` — 0600 private temp file creation/chmod and cookie fast-path chmod.
- `scripts/build_music.py` — host-specific runtime validation/rebuild and `jlink` resolution.
- `scripts/build-linux.sh` — exclude host runtime/Gradle caches from rsync.
- `scripts/linux/deps.sh` — add `openjdk-17-jdk-headless`.
- `.gitattributes` — LF rule for `desktop-music/gradlew`.
- `scripts/build-sidecar.sh` — working copy normalized to LF (content change pre-existing in worktree).
- `tests/test_linux_parity.py` — 4 new tests for chmod and POSIX/Python process termination paths.

Explicitly not touched: `web/**`, `LICENSE`.

## 4. Still requires a real Linux machine / Linux CI

1. **Linux Rust compile** of `cfg(target_os = "linux")` in `youtube_auth.rs` (WebKitGTK
   `webkit2gtk` dependency + `with_webview` closure) and `cargo test` for the Rust module.
2. **Login/session flow on Linux desktop:** WebKitGTK Google login, Safari UA acceptance,
   main-thread cookie export, Add-account cookie clearing, hidden refresh window,
   30-minute keepalive, logout, and no deadlocks in wry's cookie loop.
3. **Playback on Linux:** Java helper start, PoToken sidecar ELF download/SHA/executable
   bit/start on `127.0.0.1:4416`, SABR streaming, yt-dlp cookie-jar fallback, and
   `chmod 0600` on `youtube_session.json`, `youtube_accounts.json`, and
   `youtube_session.cookies.txt`.
4. **Linux packaging:** `scripts/build-sidecar.sh` + `scripts/build-linux.sh` on a clean
   Linux checkout and on a Windows-shared checkout (confirm `desktop-music/runtime` is
   rebuilt for Linux, not reused from Windows), `.deb`/AppImage launch, executable bits
   inside PyInstaller onefile extraction (`bin/java`, `lib/jspawnhelper`, media tools).
5. **Process cleanup:** verify `kill_tree` / `innertube._terminate` leave no JVM or
   `bgutil` process after app exit or a forced helper timeout; check container `/proc`
   restrictions.
6. **Proxy env behavior:** test `HTTPS_PROXY`/`HTTP_PROXY` versus `MELODOWN_PROXY` and
   decide whether to teach the helper proxy settings.
