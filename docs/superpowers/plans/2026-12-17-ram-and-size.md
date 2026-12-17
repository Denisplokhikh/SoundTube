# Снижение потребления ОЗУ и размера дистрибутива SoundTube Desktop — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Уменьшить потребление ОЗУ запущенным SoundTube Desktop (в простое и в трее) и размер `melodown-server.exe`/установщика без потери функций и без деградации воспроизведения.

**Architecture:** Три независимых направления: (1) жизненный цикл Java-хелпера `desktop-music` — простой с авто-остановкой и более экономные флаги JVM; (2) Tauri/WebView2 — ограничение V8-кучи и `MemoryUsageTargetLevel=Low` при скрытии окна в трей; (3) размер дистрибутива — минимальный jlink-runtime, удаление неиспользуемого `ffprobe.exe`, ленивые импорты тяжёлых Python-модулей. Все изменения измеримы: до/после сравниваются по скрипту замера и размерам артефактов.

**Tech Stack:** Python 3.11+/FastAPI + PyInstaller, Kotlin/JVM + jlink 17, Rust/Tauri 2 + WebView2 (crate `webview2-com` 0.39, `windows-core` 0.62), PowerShell.

**Spec:** Запрос пользователя от 2026-12-17 и раздел «Контекст и замеры» ниже (отдельного spec-документа нет; план самодостаточен).

## Контекст и замеры (базовая линия)

Замерено на текущей сборке 2.0.0 (Windows 11, Edge WebView2 159):

| Компонент | Рабочий набор | Частная память |
|---|---:|---:|
| `melodown.exe` (Tauri) | 48 МБ | 23 МБ |
| `melodown-server.exe` (родитель + дочерний) | 199 МБ | 167 МБ |
| `java.exe` (`desktop-music`, `-Xmx128m`) | 159 МБ | 195 МБ |
| `msedgewebview2.exe` (7 процессов) | 776 МБ | 515 МБ |
| **Итого приложение** | **~1,18 ГБ** | **~0,90 ГБ** |

Размеры:
- `src-tauri/target/release/bundle/nsis/SoundTube_2.0.0_x64-setup.exe` — 237,79 MiB; MSI — 238,10 MiB.
- `melodown-server.exe` — 242 199 057 байт; `melodown.exe` — 19,2 МБ.
- Внутри sidecar (несжатые компоненты): `build/media-tools/x86_64-pc-windows-msvc` — 344,7 МБ (`deno.exe` 93,5 + `ffmpeg.exe` 125,7 + `ffprobe.exe` 125,5); `desktop-music/runtime` — 72,3 МБ; `desktop-music/build/install/music/lib` — 12,7 МБ; `PYZ-00.pyz` — 21,8 МБ.

Где смотреть код:
- Java-хелпер: `app/core/innertube.py` (`_launch`, `start`, `stop`, `resolve`, `sabr`, `_process`).
- Tauri: `src-tauri/src/lib.rs` (`open_window`, `show_main_window`, `on_window_event`, `run`).
- Сборка: `scripts/build_music.py`, `scripts/prepare_media_tools.py`, `melodown-server.spec`, `scripts/build-sidecar.ps1`.

## Global Constraints

- Python ≥ 3.11; JDK 17 (`jlink`, `jdeps`) для сборки; Rust/Tauri 2; Windows — основной таргет, Linux-сборка не должна ломаться (изменения в Rust под `#[cfg(windows)]`, в Python — кроссплатформенные).
- Не добавлять новых runtime-зависимостей; `webview2-com` и `windows-core` уже есть в `src-tauri/Cargo.lock` — только явно подключить их для Windows-таргета.
- Не менять пользовательские контракты API и формат БД (`history.db`), кроме добавленных ранее таблиц.
- Java-хелпер не должен запускаться при локальном старте без YouTube-запросов; все сетевые лимиты/таймауты (`25` с, `NETWORK_BUDGET`) сохранить.
- После каждого изменения — зелёные релевантные тесты; коммит на задачу.

## Review Focus

1. **Активный SABR-поток во время простоя:** авто-остановка JVM не должна убивать процесс, пока `sabr()` отдаёт чанки; таймер запускается только после закрытия потока — тест в Task 2.
2. **Повторный/параллельный `resolve` после простоя:** после остановки по таймауту следующий запрос перезапускает ровно один JVM и возвращает URL; `stop()` во время ожидания таймера не должен оставлять висящий task — тесты в Task 2.
3. **Скрытие окна в трей:** `MemoryUsageTargetLevel=Low` применяется только к скрытому окну и снимается при показе; воспроизведение в трее и возврат окна не ломаются — ручная проверка в Task 4 + проверка аргументов WebView2.
4. **Ленивые импорты в frozen-сборке:** `import app.main` не тянет `yt_dlp`/`ytmusicapi`, но первый реальный вызов поиска/каталога работает и в packaged sidecar — subprocess-тест в Task 5 и smoke-проверка в Task 8.
5. **Удаление `ffprobe.exe`:** поиск, скачивание и конвертация в MP3 работают без него; при регрессии `ffprobe` возвращается, а задача 6 остаётся — проверочный чек-лист в Task 7.

---

### Task 1: Скрипт замера ОЗУ и фиксация базовой линии

**Files:**
- Create: `scripts/measure-desktop.ps1`

**Interfaces:**
- Consumes: запущенное приложение SoundTube (`melodown.exe`).
- Produces: `scripts/measure-desktop.ps1 [-Json]` — печатает таблицу процессов дерева `melodown.exe` (сам `melodown`, все потомки, включая `melodown-server`, `java`, `msedgewebview2`) с `WorkingSet64`, `PrivateMemorySize64` в МБ и итогами; с `-Json` — JSON с полями `processes`, `total_working_set_mb`, `total_private_mb`.

- [ ] **Step 1: Написать `scripts/measure-desktop.ps1`**

Логика: найти все процессы `melodown.exe`; построить множество PID по цепочке `ParentProcessId` (через `Get-CimInstance Win32_Process`), включая потомков; для каждого найденного PID взять `Get-Process -Id` и посчитать `WorkingSet64/1MB`, `PrivateMemorySize64/1MB`; вывести `Format-Table` и суммы; для `-Json` — `ConvertTo-Json`.

- [ ] **Step 2: Проверить скрипт на запущенном приложении**

Запустить приложение (портативная сборка `dist\SoundTube-2.0.0\melodown.exe`), затем:
```powershell
powershell -ExecutionPolicy Bypass -File scripts\measure-desktop.ps1
powershell -ExecutionPolicy Bypass -File scripts\measure-desktop.ps1 -Json
```
Ожидается: в таблице есть `melodown`, `melodown-server`, `java`, `msedgewebview2`, суммы в районе ~1,1–1,2 ГБ WS (до оптимизаций).

- [ ] **Step 3: Commit**

```bash
git add scripts/measure-desktop.ps1
git commit -m "chore: add desktop memory measurement script"
```

---

### Task 2: Авто-остановка Java-хелпера по простою

**Files:**
- Modify: `app/core/innertube.py`
- Test: `tests/test_innertube_idle.py`

**Interfaces:**
- Consumes: `innertube.start()`, `restart()`, `stop()`, `resolve(video)`, `sabr(video, start)`, `_process`, `_launch`, `_terminate`.
- Produces: `INNERTUBE_IDLE_SECONDS: int = 300` (module-level, monkeypatchable); `_active_streams: int`, `_last_used: float`, `_idle_task: asyncio.Task | None`; `_touch() -> None`; `_start_idle_watchdog() -> None`; `_idle_watchdog() -> None`; `async def _drop_idle_process(proc) -> None`. Поведение: при `IDLE_SECONDS == 0` таймер отключён; `stop()` отменяет `_idle_task`; `_launch`/`resolve`/`sabr` обновляют `_touch()`; `sabr` увеличивает `_active_streams` и уменьшает в `close()` (включая ошибки/отмену).

- [ ] **Step 1: Написать падающие тесты `tests/test_innertube_idle.py`**

Фейковый процесс:
```python
class FakeProc:
    def __init__(self, lines): self.stdin = FakeStdin(); self.stdout = FakeStdout(lines); self.returncode = None; self.killed = False
    async def wait(self): ...
    def kill(self): self.returncode = -9; self.killed = True
```
Тесты:
- `test_idle_watchdog_stops_jvm_after_timeout`: `IDLE_SECONDS = 0.05`, фейковый `_launch`; после `resolve` и `await asyncio.sleep(0.2)` процесс завершён, `_process is None`.
- `test_sabr_stream_keeps_jvm_alive_until_closed`: открыть `chunks, close, mime = await innertube.sabr(...)`, прочитать первый чанк, `sleep(0.15)` — процесс жив; `await close()`, `sleep(0.2)` — процесс завершён.
- `test_resolve_relaunches_after_idle_stop`: счётчик запусков `_launch`; после простоя повторный `resolve` возвращает результат и число запусков == 2.
- `test_stop_cancels_idle_task`: после `start()`/`resolve` вызвать `await stop()`; `_idle_task is None` (или cancelled) и процесс завершён.
- `test_concurrent_resolve_uses_single_process`: два параллельных `resolve` с `asyncio.gather` — `_launch` вызван один раз.

- [ ] **Step 2: Запустить тесты — убедиться, что падают**

Run: `.venv\scripts\python -m pytest tests/test_innertube_idle.py -q`
Expected: FAIL (нет `INNERTUBE_IDLE_SECONDS`, процесс не останавливается).

- [ ] **Step 3: Реализовать таймер в `app/core/innertube.py`**

Добавить `import time`; константу `INNERTUBE_IDLE_SECONDS = 300`; поля `_active_streams`, `_last_used`, `_idle_task`. В `resolve()` после получения ответа/ошибки вызывать `_touch()`; после установки `_process` — `_start_idle_watchdog()`. В `sabr()` перед возвратом `chunks/close` увеличивать `_active_streams`, вернуть обёрнутый `close`, который уменьшает счётчик (`try/finally`), вызывает `_touch()` и перезапускает watchdog. В `stop()` — отменить `_idle_task` (`task.cancel(); await asyncio.gather(task, return_exceptions=True)` при необходимости) и обнулить. `_idle_watchdog`: цикл `while _process is not None`; если `_active_streams > 0` — `await asyncio.sleep(0.5)`; иначе проверить `remaining = IDLE - (monotonic() - _last_used)`; если ≤ 0 — забрать `_process`, обнулить и закрыть его через существующую логику `stop()` без рекурсивной отмены; иначе `await asyncio.sleep(min(remaining, 5))`.

- [ ] **Step 4: Запустить тесты**

Run: `.venv\scripts\python -m pytest tests/test_innertube_idle.py tests/test_music.py tests/test_music_stream.py tests/test_linux_parity.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/core/innertube.py tests/test_innertube_idle.py
git commit -m "perf: stop idle Java helper after inactivity"
```

---

### Task 3: Экономные флаги запуска JVM

**Files:**
- Modify: `app/core/innertube.py`
- Test: `tests/test_innertube_idle.py` (или `tests/test_innertube_args.py`)

**Interfaces:**
- Produces: `_jvm_command(java: str, *args: str) -> list[str]` — полная команда запуска `MainKt` с флагами:
  `-Xmx128m`, `-XX:+UseSerialGC`, `-XX:ActiveProcessorCount=2`, `-XX:MaxMetaspaceSize=96m`, `-XX:ReservedCodeCacheSize=48m`, `-XX:TieredStopAtLevel=1`, `-Xss512k`, затем `-Dmusic.data.dir=...`, `-Dmusic.sidecar.port=...`, `-cp`, `<lib>/*`, `MainKt`, `*args`.
- `_launch` вызывает `_jvm_command(str(java) if java.exists() else "java", *args)`.

- [ ] **Step 1: Написать тест**

```python
def test_jvm_command_has_memory_flags(monkeypatch, tmp_path):
    monkeypatch.setattr(innertube, "_lib", tmp_path)
    cmd = innertube._jvm_command("java", "sabr")
    for flag in ("-Xmx128m", "-XX:+UseSerialGC", "-XX:ActiveProcessorCount=2",
                 "-XX:MaxMetaspaceSize=96m", "-XX:ReservedCodeCacheSize=48m",
                 "-XX:TieredStopAtLevel=1", "-Xss512k"):
        assert flag in cmd
    assert cmd[-2:] == ["MainKt", "sabr"]
```
Плюс тест, что `_launch` передаёт команду в `asyncio.create_subprocess_exec` (monkeypatch `innertube.asyncio.create_subprocess_exec` и проверить первый элемент/наличие `-XX:+UseSerialGC`).

- [ ] **Step 2: Запустить — убедиться, что падает**

Run: `.venv\scripts\python -m pytest tests/test_innertube_idle.py -q`
Expected: FAIL (`_jvm_command` не существует).

- [ ] **Step 3: Реализовать `_jvm_command` и использовать в `_launch`**

- [ ] **Step 4: Тесты + замер вручную**

Run: `.venv\scripts\python -m pytest tests/test_innertube_idle.py tests/test_music.py -q`
Expected: PASS.
Ручная проверка: запустить портативную сборку, включить трек YouTube, замерить `scripts\measure-desktop.ps1` (Java WS/private должны быть ниже базовых 159/195 МБ; ожидаемо −30…60 МБ).

- [ ] **Step 5: Commit**

```bash
git add app/core/innertube.py tests/test_innertube_idle.py
git commit -m "perf: tune Java helper for lower memory use"
```

---

### Task 4: WebView2 — ограничение V8-кучи и low-memory в трее

**Files:**
- Modify: `src-tauri/Cargo.toml`
- Create: `src-tauri/src/memory.rs`
- Modify: `src-tauri/src/lib.rs` (`mod memory;`, `open_window`, `show_main_window`, `on_window_event`)
- Test: `src-tauri/src/memory.rs` (`#[cfg(test)]` юнит-тест аргументов)

**Interfaces:**
- Produces:
  - `memory::MAIN_BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --js-flags=--max-old-space-size=256"` (дефолтные фичи wry сохраняются, т.к. `additional_browser_args` их заменяет).
  - `memory::set_low_memory(window: &tauri::WebviewWindow, low: bool)`: на Windows через `window.with_webview`, `let controller = webview.controller(); let core = controller.CoreWebView2()?; let webview19: ICoreWebView2_19 = core.cast()?; webview19.SetMemoryUsageTargetLevel(if low { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW } else { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL })?;` (ошибки игнорировать, логировать при желании); на других ОС — no-op.
- В `open_window` для главного окна добавить `.additional_browser_args(memory::MAIN_BROWSER_ARGS)`.
- В `on_window_event` при `CloseRequested` (не Linux) после `window.hide()` вызвать `memory::set_low_memory(window, true)`.
- В `show_main_window` перед/после `window.show()` вызвать `memory::set_low_memory(&window, false)`.

- [ ] **Step 1: Добавить зависимости**

В `src-tauri/Cargo.toml`:
```toml
[target.'cfg(target_os = "windows")'.dependencies]
webview2-com = "0.39"
windows-core = "0.62"
```

- [ ] **Step 2: Написать `src-tauri/src/memory.rs` и юнит-тест**

```rust
#[test]
fn main_browser_args_keep_wry_defaults_and_cap_v8_heap() {
    assert!(MAIN_BROWSER_ARGS.contains("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection"));
    assert!(MAIN_BROWSER_ARGS.contains("--js-flags=--max-old-space-size=256"));
}
```

- [ ] **Step 3: Подключить в `src-tauri/src/lib.rs`**

`mod memory;` рядом с другими модулями; вызовы как в Interfaces.

- [ ] **Step 4: Сборка и ручная проверка**

Run: `cd src-tauri; cargo test`
Expected: PASS, сборка без ошибок.
Запустить приложение (портативная сборка), замерить память скриптом:
```powershell
powershell -ExecutionPolicy Bypass -File scripts\measure-desktop.ps1
```
Закрыть окно (свернётся в трей), подождать 10–15 с, замерить снова; затем открыть из трея и убедиться, что интерфейс и воспроизведение работают. Ожидается: WS процессов WebView2 в трее заметно ниже (ориентир −100…300 МБ), после показа memory target возвращается к Normal без перезапуска.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/Cargo.toml src-tauri/Cargo.lock src-tauri/src/memory.rs src-tauri/src/lib.rs
git commit -m "perf: lower WebView2 memory in tray and cap V8 heap"
```

---

### Task 5: Ленивые импорты тяжёлых Python-модулей

**Files:**
- Create: `app/core/lazy.py`
- Modify: `app/core/online.py`, `app/core/downloader.py`, `app/core/similar.py`, `app/core/ytdlp.py`, `app/core/web_library.py`, `app/core/artists.py`, `app/api/music.py`
- Test: `tests/test_lazy_imports.py`

**Interfaces:**
- Produces: `class LazyModule: def __init__(self, name: str); def __getattr__(self, item)` — импортирует реальный модуль через `importlib.import_module(name)` при первом обращении и кеширует его; `yt_dlp = LazyModule("yt_dlp")` в `online.py`, `downloader.py`, `similar.py`, `ytdlp.py`.
- `web_library.client()` делает `from ytmusicapi import YTMusic` внутри функции; `artists.set_liked()` импортирует `LikeStatus` внутри; `music.py`: `YTMusic = None`, в `catalogue()` — `cls = YTMusic` или `from ytmusicapi import YTMusic as cls`.

- [ ] **Step 1: Написать падающий тест `tests/test_lazy_imports.py`**

```python
def test_app_main_import_defers_heavy_modules():
    code = "import app.main, sys; print(int('yt_dlp' in sys.modules), int('ytmusicapi' in sys.modules))"
    result = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, cwd=ROOT)
    assert result.returncode == 0
    assert result.stdout.strip() == "0 0"

def test_lazy_module_loads_on_first_attr_access():
    from app.core import online
    assert online.yt_dlp.YoutubeDL is not None  # реальный атрибут после ленивой загрузки
```

- [ ] **Step 2: Запустить — убедиться, что падает**

Run: `.venv\scripts\python -m pytest tests/test_lazy_imports.py -q`
Expected: FAIL (на старте `yt_dlp`/`ytmusicapi` уже в `sys.modules`).

- [ ] **Step 3: Реализовать ленивые импорты**

Проверить, что тесты `monkeypatch.setattr(music, "YTMusic", ...)` и `monkeypatch.setattr(online.yt_dlp.YoutubeDL, "extract_info", ...)` продолжают работать без правок.

- [ ] **Step 4: Запустить тесты**

Run: `.venv\scripts\python -m pytest tests/test_lazy_imports.py tests/test_online.py tests/test_music.py tests/test_artists.py tests/test_web_library.py tests/test_auth_flow_unit.py tests/test_platforms.py tests/test_stream_resilience.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/core/lazy.py app/core/online.py app/core/downloader.py app/core/similar.py app/core/ytdlp.py app/core/web_library.py app/core/artists.py app/api/music.py tests/test_lazy_imports.py
git commit -m "perf: lazily import heavy media modules in sidecar"
```

---

### Task 6: Минимальный jlink-runtime для `desktop-music`

**Files:**
- Modify: `scripts/build_music.py`
- Test: `tests/test_build_music.py`

**Interfaces:**
- Produces:
  - `RUNTIME_VERSION = "2"`; маркер `.soundtube-host` = `f"{os.name}-{platform.machine().lower()}-v{RUNTIME_VERSION}"` (старый маркер без `-v2` считается несовпадением и пересобирает runtime).
  - `def jlink_args(modules: str, jdk_major: int) -> list[str]` — `["--add-modules", modules, "--strip-debug", "--no-man-pages", "--no-header-files", "--compress", "zip-6" if jdk_major >= 21 else "2", "--output", "runtime"]`.
  - `RUNTIME_MODULES` — строка модулей, вычисленная через `jdeps` (см. шаг 1), например `"java.base,java.logging,java.net.http,java.naming,java.security.jgss,java.xml,jdk.crypto.ec,jdk.zipfs"` (итоговый набор фиксируется по выводу `jdeps`, лишние модули не включать; `java.desktop`/`java.awt` исключены).
  - `def jdk_major(jlink: str) -> int` — парсит `jlink --version` (`17.0.x` → 17, `21.x` → 21).

- [ ] **Step 1: Вычислить реальные модули через `jdeps`**

```powershell
jdeps --print-module-deps --ignore-missing-deps --multi-release 17 `
  --class-path "desktop-music\build\install\music\lib\*" `
  desktop-music\build\install\music\lib\*.jar
```
Записать полученный список + `jdk.crypto.ec` (TLS) в `RUNTIME_MODULES`.

- [ ] **Step 2: Написать тест `tests/test_build_music.py`**

```python
def test_jlink_args_use_compression_for_jdk_version():
    assert "zip-6" in build_music.jlink_args("java.base", 21)
    assert "2" in build_music.jlink_args("java.base", 17)

def test_runtime_marker_changes_with_runtime_version():
    assert build_music.host_marker() == f"{os.name}-{platform.machine().lower()}-v{build_music.RUNTIME_VERSION}"
```
(Для импорта `scripts/build_music.py` тест добавляет `scripts` в `sys.path`; скрипт обернуть в `def main()` с `if __name__ == "__main__": main()`.)

- [ ] **Step 3: Запустить — убедиться, что падает**

Run: `.venv\scripts\python -m pytest tests/test_build_music.py -q`
Expected: FAIL.

- [ ] **Step 4: Реализовать в `scripts/build_music.py` и пересобрать runtime**

Run: `uv run python scripts/build_music.py` (или удалить `desktop-music/runtime` и запустить `powershell -File scripts\build_sidecar...` — в рамках задачи достаточно `build_music.py`).
Проверка: `desktop-music/runtime` пересобран; размер должен снизиться с 72,3 МБ (цель ≤ 50 МБ). `py -c ...`/`Get-ChildItem` — сравнить размер.

- [ ] **Step 5: Commit**

```bash
git add scripts/build_music.py tests/test_build_music.py
git commit -m "build: shrink jlink runtime for desktop-music helper"
```

---

### Task 7: Убрать `ffprobe.exe` из дистрибутива

**Files:**
- Modify: `scripts/prepare_media_tools.py`, `melodown-server.spec`, `scripts/build-sidecar.ps1`
- Test: `tests/test_prepare_media_tools.py`

**Interfaces:**
- Produces: `MEDIA_TOOL_NAMES = ("deno", "ffmpeg")` в `scripts/prepare_media_tools.py`; `prepare()` стейджит только `ffmpeg` (без `ffprobe`); `melodown-server.spec` проверяет и кладёт в `media-tools` только `deno` и `ffmpeg`; `build-sidecar.ps1` не требует `ffprobe.exe`.

- [ ] **Step 1: Написать тест `tests/test_prepare_media_tools.py`**

```python
def test_prepare_stages_only_ffmpeg_and_deno(tmp_path, monkeypatch):
    # мини-архив с ffmpeg.exe и ffprobe.exe: после prepare() в output только ffmpeg.exe
    ...
    assert sorted(p.name for p in output.iterdir()) == ["ffmpeg.exe"]
```
(Создать zip-архив с двумя файлами в `tmp_path`, подменить `_download` и имя/структуру каталога под ожидаемый формат `directory/bin/...`; `deno_only=False`; проверить отсутствие `ffprobe.exe`.)

- [ ] **Step 2: Запустить — убедиться, что падает**

Run: `.venv\scripts\python -m pytest tests/test_prepare_media_tools.py -q`
Expected: FAIL (ffprobe попадает в output).

- [ ] **Step 3: Реализовать**

В `prepare_media_tools.py`: `members = {f"ffmpeg{suffix}": f"{directory}/bin/ffmpeg{suffix}"}` (или `MEDIA_TOOL_NAMES`); в `melodown-server.spec`: `for name in ("deno", "ffmpeg"):`; проверить `scripts/build-sidecar.ps1`/`.sh` на упоминания ffprobe (их нет — не менять).

- [ ] **Step 4: Тесты и функциональная проверка**

Run: `.venv\scripts\python -m pytest tests/test_prepare_media_tools.py -q` → PASS.
Собрать sidecar (`powershell -ExecutionPolicy Bypass -File scripts\build-sidecar.ps1`) и проверить в портативной сборке: поиск трека, воспроизведение YouTube-трека, скачивание с конвертацией в MP3 (`ffmpeg`), работа без ошибок `ffprobe not found`. Если yt-dlp где-то требует ffprobe — вернуть `ffprobe` в `prepare_media_tools.py` и `spec` и зафиксировать это в отчёте, оставив остальные задачи.

- [ ] **Step 5: Commit**

```bash
git add scripts/prepare_media_tools.py melodown-server.spec tests/test_prepare_media_tools.py
git commit -m "build: drop unused ffprobe from desktop bundle"
```

---

### Task 8: Финальная проверка и замеры до/после

**Files:**
- Modify: ничего (только проверка; при желании — обновить `docs/superpowers/plans/2026-12-17-ram-and-size.md` чекбоксы).

**Interfaces:**
- Consumes: все изменения Tasks 1–7.

- [ ] **Step 1: Полный набор тестов**

Run:
```powershell
.venv\scripts\python -m pytest -q
node --test tests/wave.test.js
cd src-tauri; cargo test
```
Expected: все PASS.

- [ ] **Step 2: Пересобрать релиз и замерить размеры**

Run: `powershell -ExecutionPolicy Bypass -File scripts\build-desktop.ps1`
Зафиксировать:
- размер `SoundTube_2.0.0_x64-setup.exe` (база 237,79 MiB) и `melodown-server.exe` (база 242 199 057 байт);
- размер `desktop-music/runtime` (база 72,3 МБ);
- размер `build/media-tools/...` (база 344,7 МБ).

- [ ] **Step 3: Замерить ОЗУ на новой сборке**

Запустить портативную сборку, замерить `scripts\measure-desktop.ps1` в трёх состояниях: (а) простой через 2–3 мин без воспроизведения, (б) играет YouTube-трек, (в) окно скрыто в трее 10–15 с. Сравнить с базой (Java в простое должна отсутствовать/быть ниже; итог в простое — ниже ~1,18 ГБ WS и ~0,90 ГБ private; в трее — ниже, чем при открытом окне).

- [ ] **Step 4: Ручной smoke-тест функций**

Проверить: локальная библиотека, «Мой звук», поиск, YouTube-воспроизведение, скачивание с конвертацией, лайк/анлайк синхронизируется с YouTube Music, окно сворачивается/разворачивается из трея, настройки/шрифты/темы работают.

- [ ] **Step 5: Commit (если менялись файлы)**

```bash
git add -A
git commit -m "docs: record RAM and size optimization results"
```
