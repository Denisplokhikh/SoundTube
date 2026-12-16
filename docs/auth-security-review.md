# Security, privacy and correctness review of YouTube auth/playback

Date: 2026-12-15
Scope: desktop YouTube Music web-session login, cookie storage/rotation, local HTTP API, Tauri shell, JVM helper and playback path.
Reviewed: `app/core/youtube_session.py`, `app/core/web_library.py`, `app/core/innertube.py`, `app/core/online.py`, `app/api/music.py`, `app/api/routes.py`, `app/main.py`, `app/core/lan_auth.py`, `desktop-music/src/main/kotlin/Main.kt`, `src-tauri/src/youtube_auth.rs`, `src-tauri/src/lib.rs`, `src-tauri/capabilities/default.json`, `src-tauri/tauri.conf.json`, `web/home.js`, `docs/desktop-music.md`, plus related tests and installed `httpx`/`requests`/Tauri/wry sources.

Tests run (requested command, passed):

```text
$env:TMP='C:\Users\minio\AppData\Local\Temp\opencode\pytest-sec'; $env:TEMP=$env:TMP; uv run --no-sync pytest --basetemp "$env:TMP\run" tests/test_youtube_session.py tests/test_youtube_accounts.py -q
11 passed, 1 warning in 4.71s
```

No production code was changed; this report is the only new file.

## Severity summary

| Severity | Count | Main themes |
|---|---|---|
| Critical | 0 | No unauthenticated remote takeover found |
| High | 5 | Refresh-guard bypass/logout resurrection, session mutation races, cookie echo in 422 responses, Tauri main-window capability/origin overreach, unreliable logout cleanup |
| Medium | 10 | Navigation allowlists, brittle WebView login/refresh, saved-account/WebView mismatch, file permission/temp races, cache invalidation races, local API trust boundary and `/api/online` CSRF, CookieRotator merge/HTTP handling, raw sidecar client/process/env handling, cookie/input validation, cookie export edge cases |
| Low | 8 | Docs drift, localStorage privacy, ffmpeg/redirect/header hygiene, OAuth fallback account mismatch, helper error detail, brittle fallbacks, cancellation lifecycle, saved-account refresh UX |

---

## High

### H-1. CookieRotator bypasses the refresh guard and can resurrect a session after logout

References:
- `desktop-music/src/main/kotlin/Main.kt:389-488` (`CookieRotator`), especially `:400-431`, `:415-422` (POST target), `:434-460` (merge), `:473-482` (observe).
- `app/api/music.py:204-211` (`POST /api/music/youtube-session` calls `save_from_cookie`), `:214-223` (`/refresh` calls guarded `refresh_from_cookie`).
- `app/core/youtube_session.py:466-483` (`save_from_cookie` unconditionally switches active account; guard only in `refresh_from_cookie`), `:548-551` and `:538-545` (clear deletes files, helper restart happens after clear).
- `docs/desktop-music.md:54-56` claims background updates are rejected with 409 when the account differs.

What happens:
1. `CookieRotator` merges every `Set-Cookie` from `music.youtube.com` responses into the current Cookie header (`Main.kt:434-460`, `:592-599`) and then posts it to **`POST /api/music/youtube-session`** (`Main.kt:417`), not to `/api/music/youtube-session/refresh`.
2. `/api/music/youtube-session` calls `save_from_cookie`, which does not check the active account ID. It computes `account_key` from the merged cookie's SAPISID and makes that account active, adding/updating `youtube_accounts.json`. Thus if a rotated/merged cookie carries a different SAPISID (or if the jar was mixed by a redirect/observer edge case), the active account changes silently. This is exactly the account switch the documented guard is supposed to prevent.
3. `merge()` ignores all `Set-Cookie` attributes (`Domain`, `Path`, `Max-Age`/deletion, `Secure`, `HttpOnly`) and accepts arbitrary cookie names/values from any observed `music.youtube.com` response (only split at `;`). It does not reject invalid/control characters or a changed SAPISID.
4. `lastSentCookie` is set before the HTTP request (`Main.kt:407-413`), and the response status/body is ignored (`Main.kt:415-422`). A failed/409 request silently loses the rotation permanently until another change arrives.
5. Logout ordering creates a resurrection window: `youtube_session_clear()` in `app/api/music.py:226-233` calls `yt_session.clear()` first and only then `await innertube.restart()`. A rotation request already in flight from the old helper (or a pending `sign_in_and_forward` from the login worker, see M-2) can arrive after `clear()` and hit the unguarded save endpoint, writing a new active session file after logout succeeded.

Impact: hidden account switching, logout not sticking, stale/incorrect session after failed rotation, and a documented security guarantee that is not enforced.

Concrete patches:
- In `Main.kt`, change the rotation URL to `/api/music/youtube-session/refresh` (or add a dedicated `/youtube-session/rotate` endpoint that requires an active account + expected generation/epoch and returns 409 on mismatch).
- Check the HTTP status and consume the body in `CookieRotator`; only update `lastSentCookie` after a 2xx response. On 409/401, stop rotation and signal "re-login required" instead of silently retrying/dropping updates.
- In `merge()`/`observe()`, reject a merge that changes `SAPISID`/`__Secure-3PAPISID` (compare against `cookie_sapisid(current)`), reject names/values containing control characters or invalid cookie syntax, and respect at least Domain/Path/expiry/deletion attributes; ideally use a real cookie jar. Also verify the observer's response URL is the final `music.youtube.com` URL (not a redirect origin).
- In the sidecar, make the save endpoint/rotation path concurrency-safe: a rotation request must include the expected active account ID and/or session generation/epoch and be rejected if the user logged out or switched in the meantime (see H-2). Explicit user login flows (Rust login worker) can use a separate endpoint or an explicit nonce.
- In `youtube_session_clear()`, stop/wait for the helper **before** deleting the session and invalidate in-flight operations with an epoch bump; then delete files. Ensure late rotation/save posts cannot recreate the session.

### H-2. Session mutation races: refresh/switch/save can overwrite logout or a newer account switch

References:
- `app/core/youtube_session.py:419-423` (`current()`), `:451-463` (`_store_active` non-transactional two-file write), `:466-472` (`save_from_cookie`: validation outside lock, store inside), `:475-483` (`refresh_from_cookie`: reads active and checks key outside lock, then calls `save_from_cookie`), `:510-523` (`switch_account`: reads entry and validates outside lock; second read only checks entry still exists), `:526-535` (`remove_account`), `:548-551` (`clear`).
- `app/api/music.py:184-196` (`_session_changed(previous, status)` compares stale `previous` with fresh `current`), `:204-248` (save/refresh/switch endpoints), `:251-263` (remove).
- `app/core/innertube.py:81-94`, `:128-144` (helper stop/restart lifecycle).

Examples:
- User starts `refresh` (or login save) for account A; `refresh_from_cookie` passes the same-account check; network validation takes seconds. Meanwhile the user switches to account B or logs out. The refresh then acquires `_lock` and writes A as active again. Logout can be undone minutes/seconds later.
- Two `switch_account` calls race: both validate outside the lock; the last writer wins regardless of UI order; `_session_changed` may compare wrong old/new pairs and fail to clear streams/restart the helper.
- `_store_active` writes `youtube_accounts.json` and `youtube_session.json` as two separate files without fsync; a crash between them leaves accounts and active state inconsistent. Concurrent old helper `/save` requests can also append/overwrite active state.
- `remove_account` can remove an account while a switch validation for it is in flight; second check catches missing entry, but a concurrent save for the same account can recreate it.

Impact: hidden account switching, logout resurrecting, wrong account library/streams, inconsistent state on crash.

Concrete patches:
- Add a module-level session **epoch/version** and mutation lock. Every `clear()`, save, switch, remove bumps the epoch (even `clear()` with no session). Long operations capture `(account_id, generation, epoch)` under lock, validate outside lock, then reacquire and verify nothing changed before committing; otherwise raise a conflict error (409).
- Make all session mutations serialized (single lock or one async `asyncio.Lock` in `app/api/music.py` around save/refresh/switch/remove/clear) and have `_session_changed` compare the returned status/account ID/epoch from the operation, not a separately captured `previous`. Always clear streams and restart the helper when `account_id` changes.
- Make the accounts+active write a single atomic operation (single JSON file, or write a journal/transaction with fsync, or derive active from a single file). Clean up `.tmp` files on crash/logout.
- For `youtube_session_clear()`, stop the helper first, then bump epoch/delete files, so an in-flight rotation is rejected or cannot be processed after deletion.

### H-3. Full cookie secret is echoed in FastAPI 422 responses and can reach UI error toasts

References:
- `app/api/music.py:176-177` (`SessionCookie.cookie` has `max_length=20000`), `:204-223` (session endpoints), `:241-248` (`AccountSwitch.id`).
- `app/main.py:82-102` (default FastAPI validation handler; no sanitization).
- `src-tauri/src/youtube_auth.rs:141-179` (`sidecar_request` includes first 300 chars of any non-2xx body in returned error), `:188-192` (`refresh_and_forward`), `:243-256` (`sign_in_and_forward` ignores error).
- `web/home.js:303-314` (refresh error is shown via `showToast(String(e.message || e))`), `:526-528` (generic error message includes `error.message`).
- `docs/desktop-music.md:38-39` claims cookie never appears in HTTP responses/logs.

Verified with a probe against the app router:

```text
POST /api/music/youtube-session {"cookie":"SECRET123" * 3000}
HTTP 422
{"detail":[{"type":"string_too_long","loc":["body","cookie"],
 "msg":"String should have at most 20000 characters",
 "input":"SECRET123SECRET123... (the entire submitted cookie value)"}]}
```

A non-string value is also echoed (`"input":{"a":"SECRET"}`). In the normal desktop path, a WebView cookie header over 20 000 characters (or any malformed cookie body) causes FastAPI/Pydantic to return the cookie in the error response. Rust's `sidecar_request` slices the body into an error string; for manual refresh this reaches the frontend toast, and could end up in screenshots, logs, or bug reports. Even if the response stays local, it violates the stated invariant and turns validation errors into a secret-echo channel.

Concrete patches:
- Register a custom `RequestValidationError` handler in `app/main.py` (or a dependency/exception handler on `music.router`) that strips `input`, `ctx`, and any raw body from 422 responses for `/api/music/youtube-session*` (or globally for all API routes). Return only `loc`, `msg`, `type`, or a generic 401/413 "invalid session cookie" message.
- Validate cookie length/charset manually inside `SessionCookie` validation and raise an error message that never includes the input; use `max_length` plus a sanitizing exception handler.
- In `youtube_auth.rs::sidecar_request`, do not include response-body snippets for auth/session endpoints; return only the status line/generic message (or parse a fixed safe error code). If a body snippet is kept for non-sensitive endpoints, cap it and strip quoted values.
- In `web/home.js`, prefer a generic error toaster for refresh/login failures (server/Rust should already make messages safe); do not surface raw transport/validation bodies.
- Add a regression test asserting 422 bodies for oversized/non-string cookies do not contain any submitted substring.

### H-4. Tauri main-window capability trusts any localhost port and navigation is host-only; CSP is disabled

References:
- `src-tauri/capabilities/default.json:5-8` (`"windows": ["main"]`, `"remote": {"urls": ["http://127.0.0.1:*", "http://localhost:*"]}`), `:9-24` (allows `youtube_session`, `youtube_music`, LAN mode, update commands).
- `src-tauri/src/lib.rs:551-581` (`open_window` main; `:572-579` `on_navigation` only checks `url.host_str() == Some("127.0.0.1")`, ignoring scheme, port and path; external hosts are handed to `opener`).
- `src-tauri/src/lib.rs:463-505` (`youtube_session` accepts login/add_account/refresh/logout/state from any allowed caller).
- `src-tauri/tauri.conf.json:9-14` (`withGlobalTauri: true`, `"csp": null`).
- `web/home.js:2` (`enabled` only requires `window.__TAURI__` and hostname `127.0.0.1`).

What happens:
- The main window is a remote-origin webview at `http://127.0.0.1:<port>`. Its Tauri capability allows all commands for any page in that window whose origin matches `http://127.0.0.1:*` / `http://localhost:*`. If the main webview navigates to another loopback port (another local dev service, malicious local HTTP server, or any link/redirect to `http://127.0.0.1:<other>`), that page inherits the full capability set: `youtube_session` (open login window, trigger hidden Google refresh using persistent Google cookies, logout), `youtube_music`, `set_lan_mode`, and update installation.
- `on_navigation` allows any scheme/host match on `127.0.0.1`, not only the active sidecar authority `http://127.0.0.1:<active_port>`.
- `csp: null` removes the main defense against script injection in the local UI; combined with `withGlobalTauri` and all commands in one capability, any XSS in the main page can drive all shell actions.
- The `youtube-login`, `youtube-refresh` and `youtube-music` labels are not listed in `windows` (good: they have no SoundTube IPC), but the main-window overreach remains.

Concrete patches:
- Capture the chosen port when building the main window and restrict navigation to exact authority + scheme: `url.scheme() == "http" && url.host_str() == Some("127.0.0.1") && url.port() == Some(port)`; reject all other URLs (optionally open external ones in browser only after user intent).
- Prefer serving the UI via Tauri's own protocol (`frontendDist`/custom scheme) or otherwise avoid `"remote": {"urls": ["http://127.0.0.1:*", "http://localhost:*"]}` wildcards. If dynamic loopback port is unavoidable, split capabilities/Permissions so sensitive commands (`youtube_session`, updater install, LAN mode) are not exposed to remote origins without a per-launch token or an explicit runtime check.
- Set a restrictive CSP in `tauri.conf.json` (or response headers from the sidecar) and consider disabling `withGlobalTauri` in release builds / exposing only a narrow bridge.
- Add a server-side/Rust command validation: e.g., require a per-launch random token for mutating commands; `youtube_session` should reject requests while a login/refresh window is already open and correlate CLI state.

### H-5. Logout/removal is best-effort and can leave cookies behind while reporting success

References:
- `src-tauri/src/youtube_auth.rs:342-348` (`logout`: `let _ = clear_google_cookies(app);` ignores failure; returns sidecar response), `:108-122` (`clear_google_cookies_now` aborts on first `delete_cookie` error with `?`, leaving remaining cookies), `:99-106` (`close_window` async queued).
- `app/core/youtube_session.py:526-535` (`remove_account`), `:538-545` (`_remove_active_files` swallows all `OSError` including permission errors), `:548-551` (`clear`), `:381-393` (fixed `.tmp` file not cleaned on failure), `:558-591` (Netscape jar).
- `app/api/music.py:226-233` (always returns `{"connected": False}` regardless of deletion result), `:251-263`.
- `web/home.js:492-496` (`youtube_session action:"logout"` error is swallowed with `.catch(() => {})`; only active account deletion path is hidden for active accounts in `:427-464`).
- `docs/desktop-music.md:66-67` design says saved accounts remain after logout.

What happens:
- Clicking "Sign out of playback" calls `google_music.logout()` and Tauri `youtube_session(action="logout")`. Rust ignores failure to clear WebView Google/YouTube cookies; the Python side swallows unlink errors on `youtube_session.json` and `youtube_session.cookies.txt`; the API returns `connected:false` unconditionally; frontend ignores Tauri errors. A locked cookie jar (e.g., yt-dlp reading it on Windows) or WebView cookie deletion failure can therefore leave the live Google session/cookies on disk and in the WebView profile while the UI says signed out.
- Even when active session deletion succeeds, the same cookie is still stored in `youtube_accounts.json` because logout "keeps saved accounts"; anyone able to read the user profile (or a later local API caller) can restore it via `switch_account`. This may be intended for account switching, but "Sign out" is misleading on shared machines; there is no "forget all accounts" action besides deleting each inactive account after logout, and active accounts have no remove button in the UI until signed out.
- `.tmp` files (`youtube_session.json.tmp`, `youtube_session.cookies.txt.tmp`) can contain full cookies and are not removed by `clear()`/`_remove_active_files()`. Failure during `write_text` or crash leaves them behind.
- Tauri `clear_google_cookies` clears only `google.com`/`youtube.com` cookies; other Google domains/site data in the persistent WebView profile are untouched, and a failed first `delete_cookie` leaves subsequent cookies in place.

Concrete patches:
- Make cleanup failure visible: collect errors instead of `let _ =` / `except OSError: pass`; have `clear()` return success/errors and API return non-2xx if any active file or WebView cookie deletion failed; do not unconditionally return `connected:false`.
- Remove `youtube_session.json`, `youtube_session.cookies.txt` and any `.tmp` files securely; overwrite where feasible; ensure data dir is user-private (see M-4). On Windows, consider deleting the WebView cookie store only via supported APIs and verify cookie list is empty after deletion.
- Define an explicit policy: either logout wipes `youtube_accounts.json` too (true logout), or provide a clearly labeled separate "Forget all saved accounts" action and warn that saved account cookies remain on disk. Encrypt cookies at rest (DPAPI/Keychain/libsecret) or store in OS keyring rather than plaintext JSON.
- In `clear_google_cookies_now`, continue deleting after individual errors and retry/report remaining `google.com`/`youtube.com` cookies.
- In `web/home.js`, do not swallow logout errors; show failure and re-render true status.

---

## Medium

### M-1. Login and refresh WebViews have no navigation allowlist

References:
- `src-tauri/src/youtube_auth.rs:203-228` (`open_login` builder: no `.on_navigation`), `:279-307` (`refresh_session` hidden builder: no `.on_navigation`).
- Contrast with the official player window allowlist in `src-tauri/src/lib.rs:447-456`.

Impact: the Google-authenticated login WebView (persistent cookie profile) and the hidden refresh WebView can navigate to arbitrary URLs (non-HTTPS, localhost sidecar, file/custom schemes if reachable). Even though these labels have no Tauri IPC capability, arbitrary navigation in a Google-authenticated webview increases phishing/credential exposure and allows the sidecar/local UI to load inside that window; hidden refresh navigation could be redirected by network/compromised content. Popup/new-window handling is also not explicitly restricted.

Patch: add an `.on_navigation` allowlist with `https` scheme and explicit hosts needed for Google sign-in (`accounts.google.com`, `accounts.youtube.com`, `consent.google.com`, `consent.youtube.com`, `music.youtube.com`, `www.youtube.com`, `m.youtube.com`, plus any verified Google auth hosts), opening other links in the system browser or blocking them; block non-HTTPS and loopback. Add `.on_new_window`/popup policy and tests for blocked hosts.

### M-2. Login/refresh cookie capture is brittle, swallows errors, and races logout

References:
- `src-tauri/src/youtube_auth.rs:219-256` (`on_page_load` sends on `Finished` for music.youtube.com; worker retries `read_window_cookies` only 6 × 500 ms after each page event; `let _ = sign_in_and_forward(...)` ignores failure and closes window), `:272-340` (`refresh_session`: `rx.recv_timeout(45s)` for page load; then only 8 × 500 ms polling after Finished; returns generic error; hidden window close).
- `src-tauri/src/lib.rs:463-505` (`youtube_session` action semantics), `web/home.js:303-330` (`ensurePlaybackSession` polls status and only stops when login window closes at `i >= 1`), `:373-380` (`waitForLoginWindow`).

Impact/correctness:
- If Google sets SAPISID >3 s after the `Finished` event (or refresh cookies >4 s after page finish), the window closes/fails without retrying; if login forwarding fails (sidecar validation/network), the login window closes silently and the user only sees "Вход не завершён".
- No cancellation/generation token ties the login worker thread to logout/account changes. A login worker already calling `/api/music/youtube-session` can recreate an active session after logout (part of H-1/H-2), and repeated open/login calls rely on channel drop timing.
- Frontend polling may wait 3 minutes; errors from `youtube_session` are swallowed in some paths.

Patch: pass a cancellation token/generation into `open_login`/`refresh_session`; on logout/switch cancel workers and treat their completion as stale via server epoch. Poll cookie store until a deadline (and react to window close) instead of only after one page-load event; send result/error through a channel/state event and propagate `sign_in_and_forward` errors; only close the login window after successful sidecar save (or keep it open and show the error). Parse JSON responses strictly.

### M-3. Saved account switching vs persistent WebView account mismatch; keepalive silently fails with 409

References:
- `src-tauri/src/youtube_auth.rs:272-340` (refresh loads `https://music.youtube.com/` in a WebView sharing the persistent Google cookie store and reads its youtube cookies), `:350-375` (keepalive every 30 min; ignores `refresh_session` errors), `:196-199` (add-account clears cookies, normal login does not).
- `app/core/youtube_session.py:510-523` (`switch_account` only validates/activates stored cookie snapshot), `app/api/music.py:241-248`.
- `docs/desktop-music.md:47-56`.

Impact/correctness: after signing in to account B ("Add account") and then switching active playback to saved account A, the WebView's persistent Google session remains B. Keepalive/hidden refresh loads music.youtube.com as B and posts B's cookies to `/youtube-session/refresh`, which correctly returns 409 because active is A. The keepalive ignores the error, so A's short-lived `__Secure-*SIDTS` cookies are never refreshed through the WebView and A eventually breaks; the UI's manual "Refresh session" also fails with a 409 toast. Documented behavior suggests switching accounts works, but session refresh is coupled to whichever account is in the WebView cookie store.

Patch: decide account model. Either (a) on switch, clear WebView Google/YouTube cookies and require an interactive re-login (or dedicated per-account WebView/profile/partition) for the target account; or (b) store enough per-account WebView credentials to let refresh load the right account. At minimum, detect 409 from keepalive, stop retrying, surface "refresh requires login" state, and do not claim background refresh works for all saved accounts in `docs/desktop-music.md`.

### M-4. Cookie/session files have permission-target races, fixed temp names, and Windows ACL gaps

References:
- `app/core/youtube_session.py:381-393` (`_write_private_json`: `tmp.write_text(...)` with default umask, then `chmod(0o600)`, fixed `.tmp` suffix; no directory mode/owner check; no fsync), `:558-591` (`netscape_cookie_file`: marker-only cache hit returns existing path without checking permissions/owner/content, writes fixed `.txt.tmp` before chmod, sets expiry 30 days regardless of real cookie expiry), `:538-545` (no `.tmp` cleanup), `:363-368`, `:554-555`.
- `docs/desktop-music.md:38-39, 83-85` claims 0600 on Unix/private jar.

Impact: on Unix, files are created with the process umask (commonly 0644/0664) before chmod; other local users can briefly read full cookies if the data directory is traversable, and a pre-existing symlink/file at the predictable `.tmp` path can be truncated/chmod/replaced (TOCTOU) if the directory is writable by another user or attacker. Parent directory permissions are not tightened. On Windows `os.chmod(..., 0o600)` only toggles the read-only attribute and does not set a restrictive ACL; `%LOCALAPPDATA%` normally has a per-user ACL, but dev/repo `data/` or custom `MELODOWN_DATA_DIR` may be shared. A stale/cache-hit Netscape jar is trusted based only on its first line, and its hardcoded 30-day expiry can send expired cookies or omit actual expiry semantics. Default `data_dir` in dev is repo `data/` (`app/config.py:19-27`), which may be world-readable.

Patch: create data dir with mode 0700 (and verify/repair), create temp files via `tempfile.mkstemp(dir=..., prefix=".tmp-")` plus `os.open` with `O_WRONLY|O_CREAT|O_EXCL` and `O_NOFOLLOW` where available, set 0600 **before** writing, write via fd, `os.fsync`, then `os.replace`; remove temp on error and on logout. For `netscape_cookie_file`, validate stat mode/owner (and ideally content hash/generation mismatch) before reuse; always reapply mode; preserve real cookie expiration or at least document/limit expiry; use a single secure atomic writer helper. On Windows, use DPAPI or a user-only ACL/keyring-backed secret store instead of relying on chmod.

### M-5. Session/cache invalidation races and weak same-account comparison

References:
- `app/api/music.py:184-196` (`_session_changed` compares only `channel_id` and `data_sync_id`; `None == None` counts as same account; `previous` read outside lock; does not compare `account_id`/generation), `:251-263` (remove compares `account_id` only), `:185` clears `web_library` cache, `:192-195` only clears `online` streams/restarts helper when `not same_account`.
- `app/core/web_library.py:59-69` (`client()` calls `auth_headers()` then `current()` separately; can mix sessions), `:118-169` (`library(interval)` cached by interval only; captures `session` before `client()`), `:172-179` (`saved`), `:27-30` (`clear_cache`).
- `app/core/online.py:118-130` (`clear_streams`), `:229-270` (`_resolve_stream`, `_get_stream` caches keyed by URL only).

Impact:
- Two different accounts (or a legacy/malformed session) whose `channel_id` and `data_sync_id` are both `None` (or coincidentally equal) are treated as the same account on save/switch: old cached signed stream URLs and helper session are not cleared, potentially serving the previous account's cached streams/library and retaining old helper state.
- A concurrent `/api/music/account` request started before a session switch can complete after `web_library.clear_cache()` and repopulate the `lru_cache` with the old account's library under the new interval key, so the old account's library/email is returned after switching. Also `library()` can pair old session metadata with a new `client()` auth due to the double read.
- Changing `youtube_accounts`/active externally or through a race can leave `web_library` cache valid.

Patch:
- Compare `account_id`/generation/epoch in `_session_changed` (or always clear streams/cache on any mutation; cost is small). Include `account_id` in cache keys or cache the full response keyed by session snapshot `(account_id, generation, interval)`; have `library()` take a single session snapshot and pass it to `client(session)`.
- Serialize session transitions and cache invalidation (lock/epoch), or version caches by a monotonic session epoch checked on read.
- Clear `_failures`/`_preparing`/`_resolving` and `_streams` whenever account ID changes.

### M-6. Local API trust boundary: hardcoded desktop header, optional Origin, malformed Host accepted, `/api/online` lacks desktop guard

References:
- `app/api/music.py:17-23` (`local` guard: requires `request.client.host == "127.0.0.1"`, `urlsplit("//" + host).hostname == "127.0.0.1"`, `x-soundtube == "desktop"`, `origin == "http://" + host` if Origin present else defaults to host), `:26` (router dependency).
- `app/api/routes.py:73-98` (`/api/online/*` endpoints used by desktop playback, no `music.local` dependency), `:141-154` (health leaks local paths to local callers), `:84-87` (prepare POST).
- `app/main.py:90-98` (`lan_pin_guard`), `app/core/lan_auth.py:128-175` (`is_local_request` treats any 127.0.0.1 source as local/authenticated), `:178-184` (`should_guard` skips OPTIONS and only excludes public API).
- `docs/youtube-auth-limusic-plan.md` / `docs/desktop-music.md` architecture notes.

What is solid (probed):
- Cross-origin browser calls to `/api/music/*` are blocked because no CORS middleware exists and the guard requires the non-safelisted `X-SoundTube: desktop` header plus matching Origin (`Origin: http://127.0.0.1:9999` against Host `127.0.0.1:8765` returns 403); DNS-rebinding Host names fail; LAN clients (`192.168.x`) are rejected by `local` even with PIN. `/api/music/*` is not exposed to LAN.

Weaknesses:
- `X-SoundTube: desktop` is public/hardcoded, not a secret. Any local process (including another OS user on a multi-user machine connected via loopback) can send it with no Origin and:
  - read `/api/music/youtube-session` (name/email/handle/avatar), `/api/music/youtube-session/accounts` (all saved account identities), `/api/music/account` (personal library/likes/email), `/api/music/history` (listening history);
  - call `POST /api/music/youtube-session` to overwrite the active YouTube session with an arbitrary cookie, `DELETE /api/music/youtube-session` to force logout, `POST .../accounts/switch`/`DELETE .../accounts/{id}` to manipulate saved accounts. There is no per-launch secret or OS-level user check beyond IP.
- The Host check parses `urlsplit("//" + host).hostname` but does not validate port/userinfo/fragment/query: probes show `Host: 127.0.0.1:abc`, `Host: 127.0.0.1:8765#@evil`, etc. pass with no Origin; malformed IPv6 can raise `ValueError` -> 500. Browsers cannot normally supply these Host values, but host validation should be strict.
- `local` allows requests with no `Origin`; acceptable for Rust/helper non-browser clients, but combined with the hardcoded header gives no browser-independent authentication. `OPTIONS` is skipped by `lan_auth.should_guard`, harmless today (no CORS), but fragile.
- No rate limit/semaphore on expensive session validation endpoints: a local caller (or XSS/UI script if compromised) can trigger many concurrent `validate_cookie`/`switch_account` calls (each 2 outbound InnerTube requests, up to 15 s timeout) and exhaust the asyncio thread pool.
- No `Cache-Control: no-store` on identity/session/account/history responses.
- New authenticated playback path is reachable via `routes.py:/api/online/youtube/{identifier}` and `/prepare`, which are **not** protected by `music.local`: they rely only on `lan_pin_guard`. Since a cross-site page loaded on the same PC has source IP 127.0.0.1, `lan_auth.is_local_request` returns true and the PIN guard is bypassed. A malicious webpage can issue simple GET/POST requests (e.g., `<img>`/`fetch(..., {mode:"no-cors"})`) to `http://127.0.0.1:8765/api/online/youtube/<11-char-id>` or `/prepare` to trigger the new InnerTube helper/SABR/youtube-dl path using the owner's stored session. In LAN mode, an authenticated LAN client with the PIN can also use these routes with the owner's stored session (existing architecture, but new InnerTube auth path increases impact). No response body read is possible without CORS, but resource consumption/session use and potential CSRF side effects exist. Existing non-music routes (`/api/sync/export` POST writing Downloads, etc.) share this local-trust model.

Patches:
- Replace the fixed `X-SoundTube` value with a per-launch random token (or signed HttpOnly same-origin cookie / per-process secret passed to Rust+helper, stored in a user-private file/pipe). At minimum validate Origin for all mutating methods when header is present and use `Sec-Fetch-Site`/Origin to reject cross-site browser requests; never treat `X-SoundTube` alone as a secret.
- Strictly validate `Host` as an exact authority: parse safely in try/except, reject userinfo/query/fragment/path, require hostname `127.0.0.1` and port either `settings.port` or absent (Rust sends `127.0.0.1:{port}`); compare Origin exactly (`http://127.0.0.1:{port}`), reject missing/duplicate/malformed Origin for browser-like requests.
- Apply the desktop guard (or at least Origin/host validation and a per-launch token) to `/api/online/*` and `/prepare` (and consider other sensitive local routes) or move them under the protected music router; update `web/app.js` API calls accordingly (not edited in this review).
- Add per-route concurrency limits/timeouts for validation operations and `Cache-Control: no-store` for session/account/history endpoints. Avoid returning raw OAuth/account metadata unnecessarily.
- Document clearly that the local API is reachable by any process running as the same OS user (and other local users over loopback unless OS firewall/network namespaces isolate it).

### M-7. CookieRotator merge/HTTP handling issues (beyond H-1)

References: `desktop-music/src/main/kotlin/Main.kt:389-488`, `:592-599`.

- `merge()` (`:434-460`) does not check cookie prefixes/SAPISID account identity, attributes, expiry deletions, or duplicates; names/values are only split by `;`/`=`, so malformed names/values can enter `currentCookie` and be sent to InnerTubeX/sidecar.
- Observer (`:592-599`) filters on `response.call.request.url.host == "music.youtube.com"`; verify this is the final response URL under Ktor redirects (a redirect to another host must not contribute `Set-Cookie` values to the YouTube jar).
- `lastSentCookie` updated before POST success and HTTP status ignored (`:407-422`); response body not consumed; temporary failures drop rotation permanently. No Origin header on the local POST (relies on optional Origin fallback).
- Cookies are posted in plaintext HTTP over loopback; see M-6/M-8 for token/origin hardening.

Patch: maintain a real per-domain/path cookie jar or validate each `Set-Cookie` (attributes, expiry, deletion, name/value syntax), reject SAPISID changes, check final response URL, verify HTTP 2xx before marking sent, consume body, handle 409/401 by pausing/flagging re-auth, and send the strict Origin header (`http://127.0.0.1:{port}`).

### M-8. Raw sidecar HTTP client, helper process lifecycle, environment inheritance and process spawning

References:
- `src-tauri/src/youtube_auth.rs:141-179` (`sidecar_request`: raw TcpStream, fixed 127.0.0.1:port, sends `Host` + fixed `X-SoundTube`, no `Origin`; `read_to_end` unbounded; read timeout per read only; no chunked/content-length parsing; response snippet included in errors), `:181-192` callers.
- `src-tauri/src/lib.rs:155-166` (`server_is_compatible` checks health JSON `api` revision and data_dir substring in release; debug only checks revision), `:650-684` (find reusable port / spawn); `:214-258`, `:288-317` (sidecar spawned with `MELODOWN_DATA_DIR`, inherits environment; logs stdout/stderr).
- `app/core/innertube.py:57-78` (`_launch`: `java` from PATH fallback, `-Dmusic.data.dir`/port, `stdin/stdout` pipes, stderr DISCARD; inherits environment), `:81-94` (`start`/`restart`), `:96-125` (`sabr` launches a new JVM per request; no concurrency limit/lock), `:128-144` (`stop` closes stdin, waits 2.5 s then `proc.kill()`; on Windows hard kill skips Java shutdown hooks), `:151-175` (`resolve` cancellation stops helper and does not restart at `:169-174`; response URL only checked with `startswith("https://")`).
- `desktop-music/src/main/kotlin/Main.kt:204-224` (sidecar starts fixed `127.0.0.1:{port}` default 4416; `ping()` accepts any 2xx), `:238-287` (download binary to fixed `.download` name, SHA-256/checksum check then move/executable; TOCTOU between hash and `ProcessBuilder.start()`; `ProcessBuilder` inherits full environment), `:622` (prewarm sidecar at startup before login), `:658-675` (SABR direct-URL fallback forwards all `audio.headers`, no status check).

Impact:
- A local process that binds the probed port and serves `/api/health` with the expected `api` and `data_dir` string (path is guessable/open-source app identifier; debug only needs revision) can cause `server_is_compatible` to reuse it; Rust then sends the user's real Google cookie in a JSON body over loopback HTTP to that process during login/refresh. The same fixed-header/HTTP issue makes local impersonation possible; a per-launch token/secret verified by the sidecar response/health and binding would prevent this.
- Unbounded `read_to_end` in Rust can allocate arbitrary memory from a malicious/hijacked loopback service; no total deadline for trickle responses; chunked responses would be returned as raw framing garbage (currently predictable JSON responses work only because Content-Length is set).
- `SOUNDTUBE_GOOGLE_CLIENT_SECRET`, proxy credentials and other environment secrets are inherited by the Java helper, downloaded third-party bgutil binary (spawned by Java helper), and ffmpeg subprocess. A compromised third-party binary or helper dependency can read them; minimize env for child processes.
- `sabr()` can spawn arbitrarily many JVMs (each `-Xmx128m` plus warmup/sidecar download attempts) from concurrent requests; on Windows hard kill (`proc.kill()`) does not run the Java shutdown hook, so an orphaned bgutil provider process can remain listening on 127.0.0.1:4416. If main helper is later absent, SABR child can start its own sidecar and orphan it.
- Java fallback to PATH `java` is hijackable in environments where current directory/user PATH is untrusted; use only the bundled runtime or an absolute trusted path.
- Cancellation in `innertube.resolve` stops the helper and does not restart it, leaving `_process = None`; subsequent `available()` false until a session change/restart.
- `resolve()` accepts any `https://` URL from helper without host validation; helper is trusted, but defense-in-depth validate expected googlevideo hosts or at least reject non-URL/private addresses before `_tail_valid` fetches it.

Patches:
- Use a per-launch random sidecar token passed via env/pipe and required on `/api/music/*` and `/api/health` (or include token in health challenge); only reuse a server that proves the token; cap response bytes (e.g., 64 KiB), implement total deadline, parse Content-Length/chunked properly, send strict Origin.
- Pass minimal environment to child processes (allowlist `PATH`, system vars; do not pass Google OAuth secret/proxy credentials to third-party bgutil binary/ffmpeg/helper unless required). Clean up download temp files on all paths; re-verify checksum immediately before execution or keep binary in read-only dir; prefer ephemeral loopback port for PoToken provider and verify `/ping` identity/token; lazy prewarm only after session/auth or first playback.
- Limit concurrent `sabr`/resolve processes with a semaphore; on Windows terminate process tree or explicitly kill spawned sidecar child; ensure `resolve` cancellation restarts or marks helper unavailable with a recovery path; validate helper-returned URLs and header whitelist (see L-3).

### M-9. Cookie/input validation and error handling gaps

References:
- `app/core/youtube_session.py:45-67` (`_clean_cookie`: rejects only `ord < 32`; allows non-ASCII and DEL 0x7f; name check limited), `:285-360` (`_post_inner_tube`/`validate_cookie` catches only `httpx.HTTPError`; JSON decode/Unicode/invalid proxy errors escape as 500; `:348` falls back to `identities[0]`), `:396-401` (`account_key` MD5 of SAPISID), `:70-76` naive `cookie_map`.
- `app/api/music.py:176-181` (length limits; `AccountSwitch.id` only max length 128, no format validation), `:241-248`.
- Probe: `_clean_cookie("SAPISID=café")` returns it; `_clean_cookie("SAPISID=\x7f")` returns it; `httpx.Request` with that Cookie raises `UnicodeEncodeError: 'ascii' codec can't encode character '\xe9'` (uncaught -> 500 in validate). DEL is accepted into headers.

Impact: malformed/non-ASCII cookies from WebView/network cause unhandled 500s (potential error-log noise; no cookie value in Unicode error message, but violates robustness); arbitrary account IDs are accepted for lookup; ambiguous multi-identity response silently picks first channel if account_menu/identities don't match, which could operate on the wrong brand channel; MD5 account key is a weak fingerprint (high-entropy SAPISID makes offline recovery impractical, but SHA-256/HMAC is preferable); no assertion that `account_id` matches the stored session cookie in `switch_account` beyond revalidation and entry existence.

Patches:
- Restrict cookie names to RFC token chars and values to valid cookie-octet ASCII (printable, no `;`, control, DEL, non-ASCII); cap per-cookie/total length; catch `(httpx.HTTPError, ValueError, UnicodeError, OSError)` in validation and map to generic `SessionError`; catch response JSON errors and limit response size.
- Validate `AccountSwitch.id` with `^ga-[0-9a-f]{32}$` (or allowed stored pattern) and max length; validate stored/returned metadata types/lengths.
- In `validate_cookie`, require an explicit match for the selected identity if multiple identities exist (match dataSyncId or `isSelected`; otherwise fail with a clear error instead of `identities[0]`).
- Use HMAC-SHA-256 with a device secret (or truncated SHA-256 persisted with salt) instead of raw MD5 for account IDs if compatibility allows; avoid exposing account ID where not needed.

### M-10. WebView cookie export edge cases (duplicate names, size, filtering)

References:
- `src-tauri/src/youtube_auth.rs:43-66` (`cookie_sapisid` returns first nonempty alias; `youtube_cookie_header` sorts by domain length only, no path specificity, no expiry/control-char validation, no size cap), `:68-97` (`cookies()` shared store), `:243-257`, `:325-337` (full header posted); `app/core/youtube_session.py:45-67` (last duplicate wins, rejects controls), `app/api/music.py:176-177` (max 20k triggers H-3 echo).

Impact: if the WebView has duplicate cookie names for different paths/domains or multiple Google sessions, Rust's first-SAPISID/path-unaware merge can disagree with Python's last-wins parsing (or include wrong duplicate); a large YouTube cookie jar (>20k) triggers 422 with cookie echo (H-3) and login failure; filter ignores expiry (`Max-Age=0` removal) though browser cookie store drops expired cookies; values with delimiters could break header assumptions. No explicit control-char sanitization before JSON (Python cleans later, but Rust sends anyway).

Patch: merge cookies deterministically (most specific path/domain, latest expiry; skip expired), validate names/values printable ASCII/control-free, enforce a sane total size before posting (<20k or increase limit safely), omit non-auth/irrelevant third-party cookies where possible, and make Rust/Python parsing semantics identical. Return explicit error if too large instead of echoing body.

---

## Low

### L-1. Documentation claims do not match behavior

References: `docs/desktop-music.md:38-39` (0600/no cookie in HTTP responses/logs), `:54-56` (background update rejected with 409 — bypassed by CookieRotator), `:66-67` (logout clears active web session), `:83-85` (private jar `/ cookiefile`), `:90-92` precedence.
Patch: after fixing H-1/H-3/H-5/M-4, update docs to describe exact behavior, limitations of saved accounts, local-API threat model, and Windows ACL caveat.

### L-2. `localStorage` usage has no auth secrets, but stores search queries/auto-login preference

References: `web/home.js:85-86` (search queries persisted up to 10), `:149` (clear history removes queries), `:297-300` (auto refresh/login default on when `soundtube.officialPlayer !== "off"`), `:356-357` (setting), plus existing theme/lang/volume keys.
- No cookie/token is written to `localStorage`/`sessionStorage` (verified by grep).
- Search queries may be privacy-sensitive and persist across restarts until user clears history; localStorage is readable by any same-origin XSS/extension, and CSP is null (H-4). Auto-login/refresh can open Google login window on playback 403 without an explicit click when setting is default on; make opt-in if privacy expectations require.
- Patch: keep no secrets in localStorage; optionally cap/avoid persisting queries, set CSP, make auto-refresh opt-in or clearly labeled; no auth fix required.

### L-3. Playback subprocess/header/redirect hygiene

References: `app/core/online.py:133-159` (`_tail_valid`: `follow_redirects=True`, forwards `http_headers` to upstream), `:279-289` (`_warm`: follows redirects), `:467-498` (`_open_audio`: ffmpeg args include URL, headers, proxy on command line visible to local processes; `-headers` values not scrubbed for CR/LF; `start`/m3u8 path), `:509-530` (AsyncClient follow_redirects True); `Main.kt:658-675` (SABR direct-URL fallback forwards all `audio.headers` without whitelist and doesn't check HTTP status); `:716-725` (normal path whitelists header keys but not values).
- Media URLs/proxy credentials can leak to same-host process listings via argv; signed URLs are normally short-lived. Upstream response headers might include cookies if extractor ever puts them in `http_headers`; ffmpeg header injection if values contain CRLF (upstream-controlled).
- Patch: sanitize header names/values (ASCII, no CR/LF, whitelist), don't pass proxy credentials in argv (env/config/pipe where possible), restrict redirects to allowed HTTPS hosts, apply same header whitelist in SABR fallback, check HTTP status before copying body.

### L-4. OAuth fallback can show/operate a different account

References: `app/api/music.py:105-114` (`saved_tracks` falls back to `google_music` on any web library error), `:139-150` (`/account`: if web library fails, falls back to `google_music.library` silently), `app/core/google_music.py:169-223` (OAuth account data). Web-session account and OAuth login are independent (`docs/desktop-music.md:94-95`); an expired web session or validation error can silently display the OAuth account's profile/likes instead of the active playback account, confusing user privacy/account-switch expectations.
- Patch: only fall back when no web session exists or return a clear "re-login" error when a web session exists but fails; label OAuth fallback distinctly; never mix identity fields from different mechanisms.

### L-5. Helper error details and fabricated status fallbacks

References: `Main.kt:739-742` includes `failure?.message?.take(240)` in JSON error detail (upstream/exception text may contain URLs/IDs; currently not surfaced to client but avoid collecting); `src-tauri/src/lib.rs:488-489` returns `{"connected": true}` if refresh response JSON parse fails; `:496-497` returns `{"connected": false}` if logout JSON parse fails; `youtube_auth.rs:363-365` keepalive uses substring `"connected":true` instead of JSON parsing.
- Patch: return error codes only from helper; parse sidecar JSON strictly and propagate errors; keepalive parse JSON.

### L-6. `innertube.resolve` cancellation leaves helper stopped

References: `app/core/innertube.py:151-175`, especially `:169-174`: `CancelledError` path calls `stop()` then re-raises without restarting; subsequent calls see `available()` false because `_process` is `None` and never restart until session endpoint calls `restart()`.
- Patch: on cancellation mark helper dirty and schedule restart/pull next resolve self-heals (`start()` if `_process is None`), or stop in background and restore in `finally`.

### L-7. Account removal UX / active account retention

References: `web/home.js:427-464` only renders remove buttons for inactive accounts; `docs/desktop-music.md:51-54, 66-67`.
- Users cannot delete an active saved account directly; must sign out first (which leaves its cookie in `youtube_accounts.json`). Consider a remove action for any account that clears active files when removing the active account and explicit "forget all accounts".

### L-8. Timestamp/account metadata and cache headers

References: `app/core/youtube_session.py:435-448`, `:486-507`, `app/core/web_library.py:159-169`, `app/api/music.py:199-201, 236-238`.
- Status/accounts endpoints return email/name/handle/avatar (and account IDs) without `Cache-Control: no-store`; low risk on loopback but add no-store and trim fields to UI needs where possible. Account `updated_at`/generation are internal but harmless.

---

## Verified non-issues / good practices

- `/api/music/*` has a router-level `Depends(local)` (`app/api/music.py:17-26`), so all new session endpoints require the guard; existing test confirms missing header -> 403 and LAN IP -> 403 (`tests/test_music.py`, `tests/test_youtube_session.py`, `tests/test_youtube_accounts.py` pass).
- No CORS middleware is configured, so cross-origin browser fetches cannot read responses or pass preflight with `X-SoundTube`.
- `httpx` in the installed version strips both `Authorization` and `Cookie` on cross-origin redirects (`_redirect_headers` in `.venv/Lib/site-packages/httpx/_client.py`), and `requests` (used by ytmusicapi) pops `Cookie` and strips `Authorization` on redirects; `_post_inner_tube` itself does not leak cookies via redirects. Still avoid `follow_redirects=True` for credentialed calls as defense-in-depth.
- `GET /api/music/youtube-session` and `/accounts` responses do not include cookie values; only metadata/name/email/avatar/account id are returned (but see M-6/H-3 for error/echo issues).
- `youtube_music` window has an HTTPS navigation allowlist and is not listed in capabilities (`src-tauri/src/lib.rs:447-456`, `capabilities/default.json:5`).
- Kotlin helper validates video IDs with `[A-Za-z0-9_-]{11}` (`Main.kt:579`, `:625-630`); Python `track_url` validates YouTube/SoundCloud identifiers; JSON protocol over stdin uses proper JSON escaping.
- PoToken provider download uses pinned release URL, 64 MiB cap, timeout, SHA-256 verification and executable magic check before execution (`Main.kt:238-326`), though see M-8/M-10 for hardening.
- No cookie/token in `localStorage`/`sessionStorage` (grep result: only preferences/search history).
- Session status/list endpoints hide cookie; `SessionError` messages in normal paths are generic and no cookie logging was found in Python/Rust/Tauri flows. Main remaining leak is the validation 422 response (H-3).

## Suggested fix order

1. H-1/H-2: switch CookieRotator to guarded refresh endpoint, add session epoch + serialized mutations, stop helper before clear, reject SAPISID changes; add race tests (concurrent refresh vs logout/switch, late rotation after clear).
2. H-3: sanitize validation errors and Rust error snippets; add no-cookie-in-response tests.
3. H-5: make logout/cleanup fail loudly, remove temp files, decide/wipe saved-account policy, verify WebView cookie deletion.
4. H-4: restrict main-window navigation/capability origin, add CSP/least-privilege command split.
5. M-1/M-2/M-3: navigation allowlists, robust login/refresh state/cancellation, fix saved-account refresh model.
6. M-4/M-5/M-6/M-7/M-8/M-9/M-10: secure atomic storage/permissions, cache invalidation, per-launch token/strict Host/Origin, `/api/online` guard, process/env hardening, input validation, cookie export normalization.
7. Add tests for: 422 secret redaction; refresh endpoint 409 via CookieRotator; concurrent session mutation epochs; malformed Host/Origin guard; header parsing duplicate SAPISID; cookie jar permissions (POSIX where available); helper lifecycle/error handling; sidecar response cap.
