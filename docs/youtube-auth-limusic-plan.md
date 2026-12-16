# Авторизация YouTube в LiMusic и план внедрения в SoundTube

Дата: 15.12.2026

Источники разбора:

- [SimoHypers/limusic](https://github.com/SimoHypers/limusic), ветка `master`, коммит `12e5776` (`1.6.0-rc.4`, 14.12.2026);
- [MetrolistGroup/Metrolist](https://github.com/MetrolistGroup/Metrolist) — `DesktopTokenProvider.kt`, `AuthManager.kt`, `PageBoundPoTokenMinter.kt`;
- [MetrolistGroup/innertubex](https://github.com/MetrolistGroup/innertubex) `v0.14.0` — библиотека, уже используемая в `desktop-music`;
- текущий код SoundTube (ветка `main-desktop`, рабочая копия с незакоммиченными изменениями).

## 1. Короткий вывод

1. **LiMusic не использует Google OAuth.** Его «авторизация» — это обычная веб-сессия YouTube/Google: пользователь входит в аккаунт во встроенном постоянном WebView, приложение забирает cookie домена `.youtube.com`, хранит их у себя и шлёт в запросах InnerTube вместе с `SAPISIDHASH`.
2. **Cookie-сессия сама по себе не гарантирует стабильный звук.** У LiMusic она работает вместе с PoToken (BotGuard), правильной идентичностью клиента (`WEB_REMIX` и др.), расшифровкой `n`-параметра, проверкой URL и цепочкой резервных клиентов.
3. **В SoundTube сейчас две несвязанные подсистемы.** OAuth (`youtube.readonly`, Google Data API v3) даёт только библиотеку. Воспроизведение идёт через Python-sidecar → JVM-помощник InnerTubeX / yt-dlp, где сессия берётся только из статического Netscape-cookie-файла `MELODOWN_YOUTUBE_COOKIES`, а у InnerTubeX нет PoToken-провайдера и `visitorData`. Отсюда периодические отказы YouTube.
4. **Внедрение возможно и не требует смены стека.** В оболочке уже Tauri 2.12.5 и окно YouTube Music, а в помощнике — InnerTubeX v0.14.0, который умеет cookie-сессии, `SAPISIDHASH`, `visitorData`/`dataSyncId`, `TokenProvider` и fallback клиентов. Основная работа — связать эти части, добавить PoToken и поддержку жизни сессии.

## 2. Как работает авторизация в LiMusic

### 2.1. Вход через WebView

Файл `src-tauri/src/session.rs`:

- открывается **видимое** окно Tauri WebView (`label = "login"`) с URL
  `https://accounts.google.com/ServiceLogin?service=youtube&continue=https://music.youtube.com/`;
- для добавления второго аккаунта используется `https://accounts.google.com/AddSession?...`, перед этим из cookie-store WebView удаляются все cookie `google.com`/`youtube.com` (`clear_google_webview_cookies`);
- окно постоянное (не incognito): cookie Google остаются в профиле WebView, поэтому повторный вход — в один клик, а восстановление сессии возможно без ввода пароля;
- по событию `PageLoadEvent::Finished` с хостом `music.youtube.com` приложение до 6 раз с интервалом 500 мс читает cookie из WebView, собирает заголовок `Cookie` только из доменов `youtube.com` (сортировка по длине домена, чтобы более специфичный домен перекрывал имя), проверяет наличие `SAPISID`/`__Secure-3PAPISID` и вызывает общий `AppState::sign_in(cookie, None)`.

Платформенные детали (`session.rs`):

- **Linux/macOS**: WebView подменяет User-Agent на Safari для macOS (`Version/17.4.1 Safari/605.1.15`), потому что Google отклоняет вход из встроенных браузеров с «неизвестным» UA WebKitGTK. На Linux также отключается WebGL в окне входа, иначе на части GPU-стеков web-процесс падает/зависает.
- **Windows**: UA не подменяется — WebView2 это Chromium/Edge, а подмена UA без подмены `Sec-CH-UA` клиентских подсказок приводит к отказу Google «this browser may not be secure».
- Чтение cookie-store делается через главный поток (`run_on_main_thread`), потому что WebKitGTK/WKWebView требуют работу с event loop.

### 2.2. Проверка и сохранение сессии

`src-tauri/src/state.rs` (`sign_in_inner`, строки ~951–1135):

1. Проверяет, что в cookie есть `SAPISID`/`__Secure-3PAPISID`.
2. Временно ставит cookie в транспорт и обнуляет `data_sync_id`.
3. Вызывает `account_menu` клиентом `WEB_REMIX` (`METADATA_CLIENT`): это и есть проверка, что cookie действительно аутентифицирует. Если имя аккаунта не вернулось — вход отклоняется и транспорт откатывается.
4. Забирает `visitorData`, привязанный к логину, и вызывает `accounts_list` для поиска каналов/бренд-аккаунтов. Если каналов несколько и ранее выбранный не сохранён — вход переходит в состояние «нужно выбрать канал» (`account_selection_pending`).
5. Сохраняет в SQLite (`accounts` и проекции в `settings`): `session_cookie`, `data_sync_id`, `selected_identity_json`, `account_json`, `visitor_data`, `active_account`. Ключ аккаунта — `ga-<md5>` от `SAPISID` (не раскрывает сам `SAPISID`).

Где лежит сессия (`docs/SIGN-IN-SESSIONS.md`):

- **SQLite `limusic.sqlite`** — каноническое хранилище cookie и выбранных личностей; в открытом виде, но local-only и исключено из белого списка настроек, отдаваемых в UI (`UI_SETTINGS`). Рендерер получает только отображаемые поля и непрозрачные селекторы.
- **Профиль WebView** (WebView2 `%LOCALAPPDATA%\com.limusic.desktop\EBWebView`, WebKitGTK в `~/.local/share/com.limusic.desktop/`) — отдельно хранит живую Google-сессию. LiMusic никогда не считает его источником состояния, а только копирует оттуда `Cookie` после входа/обновления.

### 2.3. Как cookie используется в запросах InnerTube

`crates/innertube/src/transport.rs`:

- заголовки клиента: `X-YouTube-Client-Name` (числовой id клиента), `X-YouTube-Client-Version`, `X-Origin: https://music.youtube.com`, `Referer`, `User-Agent`, `Accept-Language`, `X-Goog-Visitor-Id`;
- если клиент поддерживает вход и сессия есть:
  - `Cookie: <сохранённый заголовок>`;
  - `Authorization: SAPISIDHASH <unix_ts>_<sha1("<unix_ts> <SAPISID> https://music.youtube.com")>`;
- в теле `context.user.onBehalfOfUser` подставляется `dataSyncId` (делегированный id выбранного канала), в `context.client.visitorData` — `visitorData` сессии; локаль задаётся через `hl`/`gl`.

Таким образом, для воспроизведения и библиотеки используется один и тот же веб-сеанс YouTube, а не OAuth-токен.

### 2.4. Поддержание сессии

Ключевая проблема веб-сессий Google — ротация короткоживущих cookie `__Secure-1PSIDTS`/`__Secure-3PSIDTS`:

- транспорт **поглощает `Set-Cookie` каждого ответа** и мержит их в сохранённый `Cookie`-заголовок (`absorb_cookies`, `merge_set_cookie`); при изменении шлёт уведомление `cookie_changed`, приложение записывает обновлённый jar обратно в `settings.session_cookie` и строку аккаунта (`persist_rotated_cookie`);
- если аутентифицированный запрос получил 401/403 (или в ответе признак «вы вышли из аккаунта»), транспорт поднимает `session_rejected`; фоновый обработчик в `lib.rs` (строки 1467–1509) вызывает `session::refresh_session`;
- `refresh_session` открывает **скрытое** окно `login-refresh` на `https://music.youtube.com/` (таймаут 45 с), ждёт, пока jar изменится, проверяет, что `SAPISID` тот же (чтобы не переключить аккаунт за спиной пользователя), и снова прогоняет `sign_in`; частота ограничена кулдауном 5 минут;
- раз в 30 минут (`keepalive` в `lib.rs`) выполняется `account_menu`, чтобы ротация происходила и у простаивающего приложения;
- в `transport.rs` запросы, ожидающие heal, ждут его завершения и повторяются один раз.

### 2.5. Как сессия связана с воспроизведением

`src-tauri/src/orchestrator.rs` и `potoken/botguard.rs`:

- **Основной клиент — `WEB_REMIX`** (id 67, `loginSupported`, `useSignatureTimestamp`, `useWebPoTokens`). Он используется для метаданных и как первый кандидат на поток; при возрастном/логин-ограничении и наличии входа пробуется `WEB_CREATOR`.
- **PoToken (BotGuard)**:
  - сессионный токен минтится из `visitorData` и прикладывается к `/player`;
  - потоковый токен минтится из `videoId` и добавляется к URL как `pot=`;
  - минтинг вынесен в `rustypipe-botguard` (Deno/V8 + JSDOM) на отдельном потоке, **не в WebView**: по замерам LiMusic настоящие браузерные движки дают integrity-token неподходящего класса, и googlevideo такие токены отклоняет;
  - сессионный токен кешируется до ~12 ч (переживает перезапуск), потоковый — по `videoId`; при простое 10 минут V8-isolate освобождается (около 92 МБ RSS, из которых ~39 МБ возвращается);
  - при недоступности PoToken клиенты, которым он обязателен, пропускаются, а остаётся цепочка прямых клиентов (graceful degradation).
- **Подпись и `n`-параметр**: `player.js` выполняется через отдельный механизм (deobfuscator/self-heal с кулдауном 5 минут), signature timestamp берётся из конфигурации плеера.
- **Цепочка резервов** (`clients.rs`):
  - обычные треки: `WEB_REMIX` → `VISIONOS` (0.1, при отказе `VISIONOS_1_02`) → `TVHTML5_SIMPLY` (id 75, требует STS+PoToken) → `rustypipe`;
  - свои загрузки (uploads): `WEB_REMIX` → `TVHTML5` → `WEB_CREATOR` (все с cookie);
  - при сбое файловых URL (обрезка после первого MiB) — HLS-аудио-дорожка.
- **Проверка URL перед выдачей плееру**: вместо HEAD запрашивается последний диапазон (`Range: bytes=<len-256>-<len-1>`) — именно хвост отличает «рабочий» URL от обрезанного по первому MiB; для HLS проверяется последний сегмент.
- **Память отказов**: если `WEB_REMIX`-поток для видео получил 403 уже в плеере, этот `videoId` на 30 минут исключается из `WEB_REMIX`, и следующий resolve сразу идёт следующими клиентами.
- **Cookie в audio-запрос**: для обычных треков к googlevideo не отправляется (там нужны валидный URL/UA/PoToken); cookie уходит только в InnerTube и в GET для собственных загрузок (`c.youtube.com`).
- **Классификация ошибок**: отдельно `SignInRequired`, `Unreachable`, `AllClientsFailed`, `UploadUnavailable` — чтобы UI предлагал вход только когда YouTube действительно его требует, а не при сетевом сбое или недоступном треке.

### 2.6. Ограничения подхода LiMusic

- Это неофициальный доступ к приватному API YouTube (сам проект прямо пишет о нарушении ToS и риске для аккаунта).
- Привязка к версиям клиентов и `player.js`; всё ломается при изменениях YouTube, поэтому в релизах закреплены версии и есть self-heal.
- Один активный Google-аккаунт в WebView (мультиаккаунт в SQLite есть, но heal умеет восстанавливать только тот, что сидит в WebView).
- Cookie в SQLite не шифруются на диске (защита — права пользователя и изоляция от рендерера).
- Linux-специфика (подмена UA, отключение WebGL) хрупкая и требует проверки на дистрибутивах.

## 3. Похожие приложения

**Metrolist (Android + Desktop, использует тот же InnerTubeX):**

- `AuthManager` хранит `innerTubeCookie`, `visitorData`, `dataSyncId`, `authUser`, `delegatedSessionId`, проверяет cookie через InnerTube (`hasSupportedYouTubeAuthCookie`), умеет восстанавливать персональную идентичность и очищать WebView-профиль.
- `DesktopTokenProvider` (JVM) реализует `TokenProvider` для InnerTubeX двумя путями:
  - **page-bound WebView attestation** (`PageBoundPoTokenMinter`): открывает `youtube.com/watch`, вытаскивает BotGuard-челлендж и считает PoToken в JS-рантайме (QuackJS);
  - **внешний PoToken-провайдер**: локальный HTTP-сервис/бинарник `bgutil-ytdlp-pot-provider-rs` (v0.8.1) или настроенный URL; токены кешируются на 10 минут и привязаны к `visitorData`/cookie.
- Это прямой пример того, что InnerTubeX v0.14.0 (наш помощник) уже умеет работать с cookie-сессией и PoToken — не хватает только хостовой реализации `TokenProvider` и передачи полной сессии.

**yt-dlp / Wren и подобные:** обычно OAuth/API-ключ для метаданных и cookies + PO Token provider для потока; для нас это скорее резервный путь, так как основной движок — InnerTubeX.

## 4. Что уже есть в SoundTube и чего не хватает

### 4.1. Текущая картина

| Компонент | Где | Что делает | Чего не хватает |
|---|---|---|---|
| OAuth для библиотеки | `app/core/google_music.py` | `InstalledAppFlow`, scope `youtube.readonly`, PKCE, loopback, токен в keyring (`SoundTube YouTube`), Data API v3: профиль, плейлисты, лайки | Не даёт авторизацию воспроизведения и не связан с InnerTube |
| Потоковый прокси | `app/core/online.py` | Резолв через InnerTubeX/yt-dlp, кеш 120 с, head-кеш 256 КиБ, блочное кеширование Range, `/prepare` для следующего трека | Нет проверки хвоста URL; yt-dlp запускается параллельно через 750 мс на каждый трек; SABR только как поздний fallback |
| JVM-помощник InnerTubeX | `app/core/innertube.py`, `desktop-music/src/main/kotlin/Main.kt` | Постоянный процесс для resolve (JSON-строки через stdin/stdout); отдельный JVM-процесс для SABR; `Session` из Netscape-jar (`MELODOWN_YOUTUBE_COOKIES`) | `replaceSession(session, null, null, "0", ...)` — без `visitorData`, `dataSyncId`, `authUser`; нет `TokenProvider`/PoToken; нет prewarm; нет классификации ошибок; нет ротации cookie |
| Tauri-оболочка | `src-tauri/src/lib.rs` | Уже умеет открывать окно `youtube-music` с `music.youtube.com` и разрешёнными хостами Google; Tauri 2.12.5 | Окно используется только как «официальный плеер»; cookie из него не читаются и в sidecar не передаются |
| Документация | `docs/desktop-music.md` | Прямо зафиксировано: OAuth и вход в плеер независимы, сессия браузера в InnerTubeX не переносится | — |

### 4.2. Почему сейчас нестабильно

1. **Нет авторизованной сессии для InnerTube.** OAuth-токен не является веб-cookie; помощник получает cookie только если администратор вручную положил Netscape-файл.
2. **Нет PoToken.** `InnerTubeX` создаётся без `TokenProvider` (`Main.kt:22`), то есть без токенов остаются только клиенты, не требующие их. В комментариях InnerTubeX и LiMusic отмечено, что SABR без PoToken деградирует/останавливается примерно через 50–60 с, а веб-клиенты получают `LOGIN_REQUIRED`/403 на многих сетях.
3. **Потеря контекста сессии.** В `replaceSession` не передаются `visitorData`, `dataSyncId`, `authUser`; PoToken и запросы `/player` должны быть привязаны к тому же `visitorData`, что и логин.
4. **Сессия — статический снимок.** Cookie из файла не обновляется при ротации `__Secure-*SIDTS`, нет keepalive и heal.
5. **Нет проверки хвоста URL.** `_warm` проверяет только первые 256 КиБ (`online.py:182–193`); обрезанный на 1 МиБ URL пройдёт проверку и умрёт посреди трека.
6. **Лишняя нагрузка и дублирование запросов.** `_race` всегда запускает yt-dlp через 750 мс, даже если InnerTubeX отвечает успешно; это лишние запросы к YouTube, CPU и риск антибот-реакций.
7. **SABR-путь тяжёлый.** На каждый SABR-поток запускается новый JVM (`innertube.sabr`), без seek и без гарантии, что сессия/PoTокен туда дошли; SABR пробуется только в узком условии после ошибки yt-dlp (`online.py:337–345`).
8. **Прокси отключает InnerTubeX** (`innertube.available()` возвращает false при `settings.proxy`) — остаётся только yt-dlp.

## 5. План внедрения в SoundTube

### 5.1. Целевая архитектура

```text
Tauri Rust (оболочка)
  ├─ окно входа / скрытое окно refresh: music.youtube.com
  ├─ чтение cookie WebView (Tauri 2 cookies API) + фильтр .youtube.com
  ├─ команда youtube_session (login / refresh / logout / add_account)
  └─ локальный HTTP в sidecar (X-SoundTube) — cookie НЕ попадает в JS-фронтенд
            │
Python sidecar (FastAPI)
  ├─ хранилище сессии (SQLite/файл с ограниченными правами, при возможности keyring)
  ├─ /api/music/youtube-session (статус, сброс, refresh-флаг)
  ├─ online.py: резолв, проверка URL, кеш, стриминг
  └─ stdin/stdout протокол с JVM-помощником (сессия + поколение)
            │
JVM-помощник InnerTubeX
  ├─ replaceSession(cookie, visitorData, dataSyncId, authUser, useLoginForBrowse=true)
  ├─ extractor с TokenProvider (PoToken) и штатным fallback-стратегией
  ├─ prewarm конфигурации плеера/шифров
  └─ структурированные ответы: url/headers/expires/тип ошибки
            │
PoToken-провайдер (выбрать после spike)
  ├─ A: внешний bgutil-ytdlp-pot-provider-rs (как в Metrolist desktop) по localhost
  └─ B: page-bound attestation WebView / rustypipe-botguard (как в LiMusic)
```

Хранение секрета: keyring в Windows ограничен по размеру одного секрета (Credential Manager ~2560 байт), а полный Cookie-заголовок YouTube может быть больше. Поэтому:

- основной вариант — отдельная таблица/файл в `data_dir` с правами только для пользователя (как у LiMusic), плюс шифрование через DPAPI на Windows / права 0600 на Linux, если захотим усложнить;
- в keyring можно хранить только короткий указатель/ключ шифрования или урезанный набор, если полный jar помещается;
- наружу (в HTTP-ответы и логи) cookie, `SAPISID`, `visitorData`, подписанные URL и PoToken не отдаются; в логах только имена/факты наличия.

### 5.2. Этапы

| Этап | Что делаем | Файлы/точки | Оценка |
|---|---|---|---|
| 0. Spike | На Windows и Linux открыть окно входа через WebView, забрать cookie, проверить его через `accountMenu` (`InnerTube::accountMenu` уже есть в InnerTubeX), замерить размер jar, проверить вход в YouTube Music на Linux с Safari-UA и без WebGL | `src-tauri/src/lib.rs`, временный вызов, `desktop-music` | 0.5–1 день |
| 1. Сессия и UI | Добавить команду `youtube_session` (login/refresh/logout), отдельное постоянное окно входа и скрытое окно refresh; чтение cookie через `cookies()`, фильтр `.youtube.com`, сортировка по домену; отправка в sidecar; эндпоинты `/api/music/youtube-session`; карточка в настройках «Вход для воспроизведения» (независимо от OAuth-медетеки), выход, статус; хранение в `data_dir` | `src-tauri/src/lib.rs`, `src-tauri/build.rs`, `capabilities/default.json`, `app/api/music.py`, `app/core/` (новый модуль сессии), `web/home.js` | 2–3 дня |
| 2. Сессия в помощнике | Расширить протокол: передавать объект сессии `{cookie, visitorData, dataSyncId, authUser, generation}` (или команду `session`), не пересоздавать сессию без изменений; `replaceSession(cookie, visitorData, dataSyncId, authUser, true)`; prewarm конфигурации; структурированный JSON-ответ с причиной ошибки (`login_required`, `age_restricted`, `unavailable`, `network`); проверка visitorData | `app/core/innertube.py`, `desktop-music/src/main/kotlin/Main.kt` | 2–3 дня |
| 3. PoToken и авторизованный поток | Реализовать `TokenProvider` в помощнике (интерфейс уже есть в InnerTubeX): сначала минимально — внешний провайдер по localhost (референс `DesktopTokenProvider` из Metrolist, кеш 10 мин, привязка к `visitorData`/cookie, graceful degradation); либо page-bound attestation / `rustypipe-botguard`. Передавать `isUploaded`/`isExplicit` для своих треков; включить `prewarm`; проверить `ContentHints` и auto-fallback | `desktop-music`, при выборе внешнего провайдера — скрипт сборки/запуска в `scripts/build_music.py`/`scripts/build-sidecar.*` | 3–5 дней |
| 4. Живучесть сессии | Ловить `Set-Cookie` в Ktor-клиенте помощника (плагин/обсервер) и отправлять обновления в sidecar; либо (MVP) периодический/по-ошибке refresh через скрытое WebView, как в LiMusic; при 401/403 — refresh + один повтор; keepalive `account_menu` раз в 30 мин; кулдаун refresh 5 мин; при смене аккаунта — сброс кеша ссылок и помощника | `desktop-music`, `app/core/innertube.py`, `app/core/google_music.py`/новый модуль, Rust | 2–3 дня |
| 5. Стабильность и ресурсы | Проверка хвоста URL (последние 256 байт) до кеширования/выдачи в `<audio>`; убрать параллельный запуск yt-dlp на каждый успешный трек (оставить как поздний fallback); выровнять waterfall InnerTubeX → SABR → yt-dlp; SABR в постоянном/переиспользуемом процессе с поддержкой seek; проверить ограничение памяти (JVM `-Xmx`, размер блочного кеша, idle-teardown токен-рантайма); поддержка прокси в Ktor | `app/core/online.py`, `app/core/innertube.py`, `desktop-music`, `app/config.py` | 2–4 дня |
| 6. Опционально: единая библиотека | Перевести плейлисты/лайки/рекомендации на ту же InnerTube-сессию (как LiMusic/Metrolist), убрать зависимость от Google OAuth-проекта и квот Data API; либо оставить OAuth для библиотеки, а сессию — только для потоков | `app/core/google_music.py`, `app/api/music.py`, новые вызовы InnerTubeX | 2–4 дня |

Итого: **примерно 10–18 человеко-дней** на полноценный вариант (2–4 недели одного разработчика). Минимальный полезный срез (этапы 0–2 + 4 без PoToken) — 4–6 дней, но он закроет только логин-зависимые треки/загрузки и не решит основную проблему отказов на обычных треках; для стабильности нужен этап 3.

### 5.3. Приоритетный порядок действий

1. Сделать spike этапа 0 и руками проверить на 10–20 треках, что cookie-сессия + `accountMenu` + `replaceSession` с полным контекстом уже меняют картину отказов.
2. Не откладывая, проверить два варианта PoToken на нашем стенде:
   - внешний `bgutil-ytdlp-pot-provider-rs` (меньше кода, но +бинарник и процесс);
   - `rustypipe-botguard`/page-bound attestation (как у LiMusic/Metrolist; больше кода/памяти, зато без внешнего бинарника и с контролем над токенами).
3. После выбора PoToken-пути — этапы 1–4, затем 5 (проверка хвоста, waterfall, SABR, память).
4. Единую библиотеку (этап 6) решать после стабилизации воспроизведения: это отдельный продуктовый выбор между «оставить официальный OAuth для медиатеки» и «один веб-вход на всё».

## 6. Оценка возможности внедрения

| Возможность | Оценка | Сложность | Комментарий |
|---|---|---|---|
| Захват cookie через WebView в Tauri | Высокая | Низкая/средняя | Tauri 2.12.5 уже в проекте, окно `youtube-music` уже есть; API `cookies()`/`delete_cookie` используются в LiMusic на Tauri 2. Нужны UA/WebGL-правки для Linux и передача cookie в sidecar |
| Хранение и изоляция секрета | Высокая | Низкая | Есть опыт keyring в `google_music.py`; учесть лимит размера секрета keyring, предусмотреть файл/таблицу с ограниченными правами |
| Передача сессии в InnerTubeX | Высокая | Низкая | `replaceSession(cookie, visitorData, dataSyncId, authUser, useLoginForBrowse)` уже поддерживает все поля и сам считает `SAPISIDHASH`; нужна доработка `Main.kt` и протокола |
| `visitorData`/`dataSyncId`/мультиканал | Высокая | Средняя | В InnerTubeX есть `accountMenu`/`accountsList` и `accountIdentities`; для MVP достаточно одного канала, мультиаккаунт — по образцу LiMusic |
| PoToken | Средняя | Средняя/высокая | В InnerTubeX нет встроенного минтера, но есть интерфейс `TokenProvider` и готовые референсы: Metrolist desktop (внешний провайдер + page-bound) и LiMusic (`rustypipe-botguard`). Без PoToken стабильность не будет полной |
| Ротация cookie и heal | Средняя/высокая | Средняя | Нужна связка Rust ↔ Python ↔ JVM: либо перехват `Set-Cookie` в Ktor, либо refresh через скрытое WebView. В LiMusic это уже отработано, логика переносится концептуально |
| Проверка URL и waterfall | Высокая | Низкая/средняя | InnerTubeX уже перебирает клиентов; в `online.py` нужно добавить проверку хвоста и убрать лишнюю гонку с yt-dlp |
| SABR и seek | Средняя | Средняя | `SabrAudioStream` уже есть, но текущий запуск отдельного JVM на поток и отсутствие seek — узкое место; нужна переработка на постоянный процесс/пул |
| Windows + Linux parity | Средняя | Средняя | Основная логика кроссплатформенна; риски — WebKitGTK (UA, WebGL, cookies), прокси, сборка токен-провайдера под обе ОС |
| Низкое потребление памяти | Средняя | Средняя | JVM `-Xmx128m` уже есть; PoToken-рантайм (V8 ~92 МБ у LiMusic или внешний процесс) повышает потребление — нужен idle-teardown и замеры |
| Соответствие ToS и лицензиям | Риск | — | Приватный API и подмена клиента нарушают ToS YouTube; аккаунт может быть ограничен. InnerTubeX уже GPL-3.0 в зависимостях; код LiMusic/Metrolist тоже GPL-3.0 — копировать его в MIT-проект нельзя без пересмотра лицензионной модели, лучше реализовывать идеи самостоятельно |

## 7. Риски и меры

- **Блокировка аккаунта/нестабильность API.** Не хранить чужие cookie, не логировать секреты, предупреждать пользователя о рисках, предусмотреть запасной путь через официальный плеер/yt-dlp.
- **Безопасность.** Cookie-сессия равносильна паролю от аккаунта. Не отдавать её в JS/рендерер, не писать в логи, не класть в публичные файлы; при выходе удалять и из хранилища, и из WebView (для add-account), и сбрасывать кеш ссылок/помощника.
- **Расхождение аккаунтов.** Как в LiMusic: при heal проверять, что `SAPISID` не изменился; иначе можно молча переключиться на другой аккаунт.
- **Путаница двух входов.** Чётко разделить в UI: «Доступ к медиатеке (Google OAuth)» и «Вход для воспроизведения (YouTube Music)», либо принять решение об объединении (этап 6).
- **Память.** Внешний PoToken-процесс или V8-изолят надо держать с idle-таймаутом; кеш блоков в `online.py` (до 56 МиБ) пересмотреть под целевой бюджет.
- **Лицензии.** Перед копированием кода из LiMusic/Metrolist сверить GPL-3.0 и обновить `THIRD_PARTY_NOTICES.md`/лицензию проекта.

## 8. Проверочный чек-лист для spike

1. Вход через WebView на Windows и Linux (включая свежий профиль и уже залогиненный Google).
2. `accountMenu` с полученным cookie возвращает имя аккаунта; `replaceSession` с `visitorData`/`dataSyncId`/`authUser` не сбрасывает сессию между треками.
3. 20–30 треков подряд: холодный старт, переключение, seek, повтор, свои загрузки (если есть), приватный плейлист; замер задержки до первого байта и числа отказов.
4. PoToken: проверить оба варианта провайдера на одной и той же выборке; убедиться, что без токена клиенты не выбираются/деградируют корректно.
5. Ротация: оставить приложение на несколько часов/перезапустить, проверить, что сессия не протухла; смоделировать 401 — heal восстанавливает без действий пользователя.
6. Проверка хвоста URL: искусственно/на реальной сети поймать обрезанный URL и убедиться, что он не попадает в `<audio>`.
7. Память/CPU: замеры в простое, при воспроизведении, при переключении треков и после 10 минут простоя.

## 9. Ссылки на ключевые файлы

LiMusic (`12e5776`):

- `docs/SIGN-IN-SESSIONS.md` — хранение сессий;
- `src-tauri/src/session.rs` — окно входа, сбор cookie, refresh;
- `src-tauri/src/state.rs` — `sign_in_inner`, переключение аккаунтов, keepalive;
- `crates/innertube/src/transport.rs` — заголовки, `SAPISIDHASH`, `absorb_cookies`;
- `crates/innertube/src/clients.rs`, `clients.json` — клиенты и порядок fallback;
- `src-tauri/src/orchestrator.rs` — resolve, waterfall, проверка потока, self-heal;
- `src-tauri/src/potoken/mod.rs`, `potoken/botguard.rs` — PoToken и жизненный цикл;
- `src-tauri/src/lib.rs` (строки ~1467–1509) — фоновый heal/keepalive.

SoundTube:

- `app/core/google_music.py` — OAuth и библиотека;
- `app/core/innertube.py`, `desktop-music/src/main/kotlin/Main.kt` — JVM-помощник;
- `app/core/online.py` — резолв, кеш и стриминг;
- `src-tauri/src/lib.rs`, `web/home.js` — окно YouTube Music и UI;
- `docs/desktop-music.md` — текущее описание ограничений.
