use std::{
    fs::{create_dir_all, OpenOptions},
    io::{Read, Write},
    net::{SocketAddr, TcpStream},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::Mutex,
    thread::sleep,
    time::{Duration, Instant},
};

use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_shell::{
    process::{CommandChild, CommandEvent},
    ShellExt,
};

mod memory;
mod single_instance;
mod updates;
mod youtube_auth;

const HOST: &str = "127.0.0.1";
/// Заголовок окна. По нему же второй экземпляр находит окно первого.
const WINDOW_TITLE: &str = "SoundTube";
const LAN_HOST: &str = "0.0.0.0";
const DEFAULT_PORT: u16 = 8765;
const STARTUP_TIMEOUT: Duration = Duration::from_secs(90);
/// Версия HTTP-API. Должна совпадать с API_REVISION в app/api/routes.py:
/// иначе новый интерфейс может открыться поверх старого сервера на том же
/// порту (например, забытого `uv run uvicorn` из репозитория), и запросы
/// к новым ручкам будут отдавать 404.
const API_REVISION: u32 = 17;
/// Сколько портов после основного пробовать, если он занят чужим сервером.
const PORT_PROBES: u16 = 20;

enum ServerProcess {
    Sidecar(CommandChild),
    Python(Child),
}

#[derive(Default)]
struct ServerState {
    child: Mutex<Option<ServerProcess>>,
    port: Mutex<Option<u16>>,
    busy: Mutex<()>,
}

fn port() -> u16 {
    std::env::var("MELODOWN_PORT")
        .ok()
        .and_then(|value| value.trim().parse().ok())
        .unwrap_or(DEFAULT_PORT)
}

/// Запрашивает `/api/health` и возвращает тело ответа, если сервер ответил 200.
fn health_body(port: u16) -> Option<String> {
    let address = format!("{HOST}:{port}").parse::<SocketAddr>().ok()?;
    let mut stream = TcpStream::connect_timeout(&address, Duration::from_millis(400)).ok()?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(900)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(900)));

    let request =
        format!("GET /api/health HTTP/1.1\r\nHost: {HOST}:{port}\r\nConnection: close\r\n\r\n");
    stream.write_all(request.as_bytes()).ok()?;

    let mut response = Vec::new();
    let mut chunk = [0u8; 512];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(read) => {
                response.extend_from_slice(&chunk[..read]);
                if response.len() >= 4096 {
                    break;
                }
            }
            Err(_) => break,
        }
    }

    let text = String::from_utf8_lossy(&response).into_owned();
    (text.starts_with("HTTP/1.1 200") || text.starts_with("HTTP/1.0 200")).then_some(text)
}

fn health_ok(port: u16) -> bool {
    health_body(port).is_some_and(|body| body.contains(&format!("\"api\":{API_REVISION}")))
}

fn expected_data_dir(app: &AppHandle) -> Option<String> {
    if let Ok(dir) = std::env::var("MELODOWN_DATA_DIR") {
        let dir = dir.trim();
        if !dir.is_empty() {
            return Some(dir.to_string());
        }
    }
    app.path()
        .app_local_data_dir()
        .ok()
        .map(|dir| dir.join("data").to_string_lossy().into_owned())
}

#[derive(serde::Serialize, serde::Deserialize, Default)]
struct LanConfig {
    #[serde(default)]
    enabled: bool,
}

fn lan_config_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_local_data_dir()
        .ok()
        .map(|dir| dir.join("lan.json"))
}

fn lan_enabled(app: &AppHandle) -> bool {
    let Some(path) = lan_config_path(app) else {
        return false;
    };
    let Ok(text) = std::fs::read_to_string(path) else {
        return false;
    };
    serde_json::from_str::<LanConfig>(&text)
        .map(|config| config.enabled)
        .unwrap_or(false)
}

fn save_lan_enabled(app: &AppHandle, enabled: bool) -> Result<(), String> {
    let path = lan_config_path(app).ok_or("Не удалось найти каталог данных приложения")?;
    if let Some(parent) = path.parent() {
        let _ = create_dir_all(parent);
    }
    let text = serde_json::to_string_pretty(&LanConfig { enabled })
        .map_err(|error| format!("Не удалось сохранить режим LAN: {error}"))?;
    std::fs::write(&path, text).map_err(|error| format!("Не удалось сохранить режим LAN: {error}"))
}

fn bind_host(app: &AppHandle) -> &'static str {
    if lan_enabled(app) {
        LAN_HOST
    } else {
        HOST
    }
}

fn json_escape(value: &str) -> String {
    value.replace('\\', "\\\\").replace('"', "\\\"")
}

/// Проверяет, что на порту крутится совместимый сервер этого же приложения.
///
/// В dev-сборке достаточно совпадения версии API — так `npm run desktop`
/// подхватывает запущенный uvicorn с горячей перезагрузкой. В release
/// дополнительно сверяем каталог данных, чтобы не открыть чужую копию
/// (например, сервер из репозитория) поверх установленного приложения.
fn server_is_compatible(app: &AppHandle, port: u16) -> bool {
    let Some(body) = health_body(port) else {
        return false;
    };
    if !body.contains(&format!("\"api\":{API_REVISION}")) {
        return false;
    }
    if cfg!(debug_assertions) {
        return true;
    }
    expected_data_dir(app).is_some_and(|dir| body.contains(&json_escape(&dir)))
}

fn port_free(port: u16) -> bool {
    format!("{HOST}:{port}")
        .parse::<SocketAddr>()
        .map(|address| TcpStream::connect_timeout(&address, Duration::from_millis(250)).is_err())
        .unwrap_or(false)
}

/// Возвращает свободный порт: основной, если он пуст, иначе следующий по порядку.
fn pick_port(preferred: u16) -> u16 {
    if port_free(preferred) {
        return preferred;
    }
    (1..=PORT_PROBES)
        .map(|offset| preferred.saturating_add(offset))
        .find(|candidate| port_free(*candidate))
        .unwrap_or(preferred)
}

fn set_active_port(app: &AppHandle, port: u16) {
    *app.state::<ServerState>().port.lock().unwrap() = Some(port);
}

fn active_port(app: &AppHandle) -> u16 {
    app.state::<ServerState>()
        .port
        .lock()
        .unwrap()
        .unwrap_or_else(port)
}

fn log_path(app: &AppHandle) -> PathBuf {
    app.path()
        .app_log_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("server.log")
}

fn append_log(path: &Path, text: &str) {
    if let Some(parent) = path.parent() {
        let _ = create_dir_all(parent);
    }
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
        let _ = file.write_all(text.as_bytes());
    }
}

fn spawn_sidecar(app: &AppHandle, port: u16, host: &str) -> Result<ServerProcess, String> {
    let shell = app.shell();
    let mut command = shell
        .sidecar("melodown-server")
        .map_err(|error| format!("sidecar не найден: {error}"))?;

    let log = log_path(app);
    if let Some(parent) = log.parent() {
        let _ = create_dir_all(parent);
    }

    command = command
        .env("MELODOWN_HOST", host)
        .env("MELODOWN_PORT", port.to_string())
        .env("MELODOWN_LOG_FILE", log.to_string_lossy().to_string());

    if let Some(data_dir) = expected_data_dir(app) {
        let data_dir = PathBuf::from(&data_dir);
        let _ = create_dir_all(&data_dir);
        command = command.env("MELODOWN_DATA_DIR", data_dir.to_string_lossy().to_string());
    }

    let (mut events, child) = command
        .spawn()
        .map_err(|error| format!("не удалось запустить сервер: {error}"))?;

    tauri::async_runtime::spawn(async move {
        while let Some(event) = events.recv().await {
            match event {
                CommandEvent::Stdout(bytes) | CommandEvent::Stderr(bytes) => {
                    append_log(&log, &String::from_utf8_lossy(&bytes));
                }
                CommandEvent::Error(message) => {
                    append_log(&log, &format!("[error] {message}\n"));
                }
                CommandEvent::Terminated(payload) => {
                    append_log(&log, &format!("[exit] code={:?}\n", payload.code));
                }
                _ => {}
            }
        }
    });

    Ok(ServerProcess::Sidecar(child))
}

fn dev_python() -> Option<(PathBuf, PathBuf)> {
    let root = std::env::var("MELODOWN_ROOT")
        .ok()
        .map(PathBuf::from)
        .or_else(|| {
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .parent()
                .map(Path::to_path_buf)
        })?;

    if !root.join("app").join("main.py").exists() {
        return None;
    }

    let python = std::env::var("MELODOWN_PYTHON")
        .ok()
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            if cfg!(windows) {
                root.join(".venv").join("Scripts").join("python.exe")
            } else {
                root.join(".venv").join("bin").join("python")
            }
        });

    python.exists().then_some((python, root))
}

fn spawn_python(python: &Path, root: &Path, port: u16, host: &str) -> Result<ServerProcess, String> {
    let mut command = Command::new(python);
    command
        .arg("-m")
        .arg("uvicorn")
        .arg("app.main:app")
        .arg("--host")
        .arg(host)
        .arg("--port")
        .arg(port.to_string())
        .current_dir(root)
        .env("PYTHONUNBUFFERED", "1")
        .env("PYTHONPATH", root)
        .env("MELODOWN_HOST", host)
        .env("MELODOWN_PORT", port.to_string())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    command
        .spawn()
        .map(ServerProcess::Python)
        .map_err(|error| format!("не удалось запустить Python: {error}"))
}

fn start_server(app: &AppHandle, port: u16, host: &str) -> Result<(), String> {
    match spawn_sidecar(app, port, host) {
        Ok(process) => {
            *app.state::<ServerState>().child.lock().unwrap() = Some(process);
            Ok(())
        }
        Err(sidecar_error) => match dev_python() {
            Some((python, root)) => {
                let process = spawn_python(&python, &root, port, host)?;
                *app.state::<ServerState>().child.lock().unwrap() = Some(process);
                Ok(())
            }
            None => Err(format!(
                "{sidecar_error}\n\nСоберите сервер командой:\n{}",
                if cfg!(windows) {
                    "scripts\\build-sidecar.ps1"
                } else {
                    "scripts/build-sidecar.sh"
                }
            )),
        },
    }
}

#[cfg(unix)]
fn child_pids(pid: u32) -> Vec<u32> {
    // The JVM spawns its bgutil child from a thread-pool thread, so scan every
    // task's children file rather than only the thread-group leader's.
    let task_dir = format!("/proc/{pid}/task");
    let Ok(tasks) = std::fs::read_dir(task_dir) else {
        return Vec::new();
    };
    let mut children: Vec<u32> = Vec::new();
    for task in tasks.flatten() {
        let path = task.path().join("children");
        if let Ok(text) = std::fs::read_to_string(path) {
            children.extend(
                text.split_whitespace()
                    .filter_map(|value| value.parse::<u32>().ok()),
            );
        }
    }
    children.sort_unstable();
    children.dedup();
    children
}

/// Collects descendants children-first, so the bootloader cannot respawn or
/// outlive the actual server process.
#[cfg(unix)]
fn collect_descendants(pid: u32, out: &mut Vec<u32>) {
    for child in child_pids(pid) {
        collect_descendants(child, out);
        out.push(child);
    }
}

/// PyInstaller onefile runs a bootloader parent that spawns a real child process,
/// so killing the handle alone leaves the server alive on the port.
fn kill_tree(pid: u32) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let pid = pid.to_string();
        let _ = Command::new("taskkill")
            .args(["/PID", pid.as_str(), "/T", "/F"])
            .creation_flags(CREATE_NO_WINDOW)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    #[cfg(unix)]
    {
        let mut targets = Vec::new();
        collect_descendants(pid, &mut targets);
        targets.push(pid);

        for target in targets {
            // SAFETY: signal 0/9 to an existing pid we own; ESRCH is ignored.
            unsafe {
                libc::kill(target as libc::pid_t, libc::SIGKILL);
            }
        }
    }
}

fn stop_server(state: &ServerState) {
    let child = state.child.lock().unwrap().take();
    match child {
        Some(ServerProcess::Sidecar(child)) => {
            kill_tree(child.pid());
            let _ = child.kill();
        }
        Some(ServerProcess::Python(mut child)) => {
            kill_tree(child.id());
            let _ = child.kill();
            let _ = child.wait();
        }
        None => {}
    }
}

fn music_url(video: Option<&str>) -> Result<tauri::Url, String> {
    let mut url = tauri::Url::parse("https://music.youtube.com/").unwrap();
    if let Some(id) = video {
        if id.len() != 11 || !id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_') {
            return Err("Invalid YouTube track".into());
        }
        url.set_path("/watch");
        url.query_pairs_mut().append_pair("v", id);
    }
    Ok(url)
}

// This window has no SoundTube IPC permissions. Google handles its own login.
#[tauri::command]
async fn youtube_music(app: AppHandle, video: Option<String>, action: String) -> Result<(), String> {
    let url = music_url(video.as_deref())?;
    let existing = app.get_webview_window("youtube-music");
    if action == "close" {
        if let Some(window) = existing {
            window.close().map_err(|err| err.to_string())?;
        }
        return Ok(());
    }
    if action == "browser" {
        return app.opener().open_url(url.as_str(), None::<&str>).map_err(|e| e.to_string());
    }
    if action != "open" {
        return Err("Invalid action".into());
    }
    if let Some(window) = existing {
        if video.is_some() {
            window.navigate(url).map_err(|e| e.to_string())?;
        }
        window.show().map_err(|e| e.to_string())?;
        window.unminimize().map_err(|e| e.to_string())?;
        return window.set_focus().map_err(|e| e.to_string());
    }
    WebviewWindowBuilder::new(&app, "youtube-music", WebviewUrl::External(url))
        .title("YouTube Music")
        .inner_size(1024.0, 720.0)
        .center()
        .on_navigation(|url| {
            url.scheme() == "https" && matches!(url.host_str(),
                Some("music.youtube.com" | "www.youtube.com" | "accounts.google.com" |
                     "consent.google.com" | "consent.youtube.com" | "accounts.youtube.com"))
        })
        .build().map_err(|e| e.to_string())?;
    Ok(())
}

/// Web-session login for YouTube playback (adapted from LiMusic's session flow).
/// "login" opens the persistent Google sign-in webview, "refresh" re-mints the stored
/// cookie through a hidden music.youtube.com visit, "logout" clears both sides.
#[tauri::command]
async fn youtube_session(
    app: AppHandle,
    action: String,
    add_account: Option<bool>,
) -> Result<serde_json::Value, String> {
    let active = active_port(&app);
    match action.as_str() {
        "login" => {
            let app2 = app.clone();
            let add = add_account.unwrap_or(false);
            tauri::async_runtime::spawn_blocking(move || {
                youtube_auth::open_login(&app2, active, add)
            })
            .await
            .map_err(|error| error.to_string())??;
            Ok(serde_json::json!({ "started": true }))
        }
        "refresh" => {
            let app2 = app.clone();
            let body = tauri::async_runtime::spawn_blocking(move || {
                youtube_auth::refresh_session(&app2, active)
            })
            .await
            .map_err(|error| error.to_string())??;
            serde_json::from_str(&body).map_err(|error| format!("invalid sidecar response: {error}"))
        }
        "logout" => {
            let app2 = app.clone();
            let body = tauri::async_runtime::spawn_blocking(move || youtube_auth::logout(&app2, active))
                .await
                .map_err(|error| error.to_string())??;
            serde_json::from_str(&body).map_err(|error| format!("invalid sidecar response: {error}"))
        }
        "state" => Ok(serde_json::json!({
            "login_open": app.get_webview_window("youtube-login").is_some(),
            "refresh_open": app.get_webview_window("youtube-refresh").is_some(),
        })),
        _ => Err("Invalid action".into()),
    }
}

fn show_main_window(app: &AppHandle) {
    match app.get_webview_window("main") {
        Some(window) => {
            memory::set_low_memory(&window, false);
            let _ = window.show();
            let _ = window.unminimize();
            let _ = window.set_focus();
            let _ = window.emit("soundtube-visibility", serde_json::json!({ "hidden": false }));
        }
        None => open_window(app, active_port(app)),
    }
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Открыть SoundTube", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Выход", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .tooltip(WINDOW_TITLE)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show_main_window(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app)?;
    Ok(())
}

fn open_window(app: &AppHandle, port: u16) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }

    let Ok(url) = format!("http://{HOST}:{port}").parse::<tauri::Url>() else {
        return;
    };

    // Ссылки за пределы локального сервера (страница релиза, YouTube и т.п.)
    // открываем в системном браузере, а не внутри окна приложения.
    let handle = app.clone();

    let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
        .title(WINDOW_TITLE)
        .inner_size(1180.0, 820.0)
        .min_inner_size(520.0, 560.0)
        .decorations(false)
        .center()
        .additional_browser_args(memory::MAIN_BROWSER_ARGS)
        .on_navigation(move |url| {
            // Only the exact local sidecar origin may stay in the privileged main window.
            if url.scheme() == "http" && url.host_str() == Some(HOST) && url.port() == Some(port) {
                return true;
            }
            if url.scheme() == "https" {
                let _ = handle.opener().open_url(url.as_str(), None::<&str>);
            }
            false
        });
    // Isolated test profile: never share WebView2's user-data folder with a
    // running normal instance (Chromium locks it per profile).
    if let Ok(dir) = std::env::var("SOUNDTUBE_WEBVIEW_DATA_DIR") {
        let dir = dir.trim();
        if !dir.is_empty() {
            builder = builder.data_directory(PathBuf::from(dir));
        }
    }
    let _ = builder.build();
}

fn fail(app: &AppHandle, message: &str) {    append_log(&log_path(app), &format!("[fatal] {message}\n"));
    app.dialog()
        .message(message)
        .title(WINDOW_TITLE)
        .kind(MessageDialogKind::Error)
        .blocking_show();
    app.exit(1);
}

#[tauri::command]
fn get_lan_mode(app: AppHandle) -> bool {
    lan_enabled(&app)
}

/// Переключает прослушивание 127.0.0.1 ↔ 0.0.0.0, перезапуская sidecar.
/// Активные загрузки при этом прерываются — интерфейс предупреждает об этом.
#[tauri::command]
fn set_lan_mode(app: AppHandle, enabled: bool) -> Result<bool, String> {
    if lan_enabled(&app) == enabled {
        return Ok(enabled);
    }

    let state = app.state::<ServerState>();
    let _guard = state.busy.lock().unwrap();
    save_lan_enabled(&app, enabled)?;

    let port = active_port(&app);
    stop_server(state.inner());

    let host = if enabled { LAN_HOST } else { HOST };
    let mut last_error = String::new();
    let mut started = false;
    for _ in 0..20 {
        match start_server(&app, port, host) {
            Ok(()) => {
                started = true;
                break;
            }
            Err(error) => {
                last_error = error;
                sleep(Duration::from_millis(300));
            }
        }
    }

    if !started {
        // Вернуть прежний режим, чтобы при следующем запуске всё было как было.
        let _ = save_lan_enabled(&app, !enabled);
        let _ = start_server(&app, port, if enabled { HOST } else { LAN_HOST });
        return Err(last_error);
    }

    let deadline = Instant::now() + Duration::from_secs(30);
    while Instant::now() < deadline {
        if health_ok(port) {
            return Ok(enabled);
        }
        sleep(Duration::from_millis(300));
    }

    Err("Сервер не ответил после перезапуска".to_string())
}

/// Ищет работающий совместимый сервер: сначала на основном порту, затем на
/// PORT_PROBES следующих. Одного основного порта мало: если его когда-то занял
/// чужой сервер, наш sidecar поднялся на 8766, и без поиска по диапазону каждый
/// следующий запуск оболочки плодил бы ещё один сервер.
fn find_compatible_port(app: &AppHandle, preferred: u16) -> Option<u16> {
    std::iter::once(preferred)
        .chain((1..=PORT_PROBES).map(|offset| preferred.saturating_add(offset)))
        .find(|candidate| server_is_compatible(app, *candidate))
}

fn boot(app: AppHandle) {
    let preferred = port();

    // Переиспользуем только свой сервер: чужой (устаревший или из другой
    // копии проекта) отдаст старый API и сломает новые экраны.
    if let Some(existing) = find_compatible_port(&app, preferred) {
        if existing != preferred {
            append_log(
                &log_path(&app),
                &format!("[boot] переиспользую сервер с порта {existing}\n"),
            );
        }
        set_active_port(&app, existing);
        youtube_auth::spawn_keepalive(app.clone(), existing);
        open_window(&app, existing);
        return;
    }

    let chosen = pick_port(preferred);
    if chosen != preferred {
        append_log(
            &log_path(&app),
            &format!("[boot] порт {preferred} занят, использую {chosen}\n"),
        );
    }
    set_active_port(&app, chosen);

    if let Err(error) = start_server(&app, chosen, bind_host(&app)) {
        fail(
            &app,
            &format!("Не удалось запустить локальный сервер.\n\n{error}"),
        );
        return;
    }

    let deadline = Instant::now() + STARTUP_TIMEOUT;
    while Instant::now() < deadline {
        if health_ok(chosen) {
            youtube_auth::spawn_keepalive(app.clone(), chosen);
            open_window(&app, chosen);
            return;
        }
        sleep(Duration::from_millis(300));
    }

    stop_server(app.state::<ServerState>().inner());
    fail(
        &app,
        &format!(
            "Сервер не ответил за {} секунд.\n\nЛог: {}",
            STARTUP_TIMEOUT.as_secs(),
            log_path(&app).display()
        ),
    );
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Второй экземпляр блокировку не получит: показываем окно уже работающего
    // приложения и выходим, не поднимая второй сервер, трей и окно.
    if !single_instance::acquire() {
        single_instance::focus_existing(WINDOW_TITLE);
        return;
    }

    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(ServerState::default())
        .manage(updates::UpdateState::default())
        .invoke_handler(tauri::generate_handler![
            youtube_music,
            youtube_session,
            get_lan_mode,
            set_lan_mode,
            updates::prepare_desktop_update,
            updates::install_desktop_update
        ])
        .on_window_event(|window, event| {
            if window.label() != "main" { return; }
            // Крестик скрывает окно в трей на Windows/macOS. На Linux иконка
            // в трее часто недоступна (GNOME без расширения), поэтому закрытие
            // окна завершает приложение целиком.
            match event {
                tauri::WindowEvent::CloseRequested { api, .. } => {
                    #[cfg(target_os = "linux")]
                    {
                        let _ = api;
                        window.app_handle().exit(0);
                    }

                    #[cfg(not(target_os = "linux"))]
                    {
                        api.prevent_close();
                        let _ = window.hide();
                        if let Some(webview) = window.app_handle().get_webview_window("main") {
                            memory::set_low_memory(&webview, true);
                        }
                        let _ = window.emit(
                            "soundtube-visibility",
                            serde_json::json!({ "hidden": true }),
                        );
                    }
                }
                tauri::WindowEvent::Resized(_) => {
                    // Minimizing the window is a low-power state too: stop the
                    // visualizer in the page and ask WebView2 to trim its heap.
                    // Restoring the window reverses both.
                    let hidden = window.is_minimized().unwrap_or(false)
                        || !window.is_visible().unwrap_or(true);
                    if let Some(webview) = window.app_handle().get_webview_window("main") {
                        memory::set_low_memory(&webview, hidden);
                    }
                    let _ = window.emit(
                        "soundtube-visibility",
                        serde_json::json!({ "hidden": hidden }),
                    );
                }
                _ => {}
            }
        })
        .setup(|app| {
            let handle = app.handle().clone();
            if handle.config().plugins.0.contains_key("updater") {
                handle.plugin(tauri_plugin_updater::Builder::new().build())?;
            }
            // Повторный запуск (ярлык, меню Пуск) будит первый экземпляр:
            // событие приходит в фоновый поток, а окно показывает main thread
            // штатным show(), иначе кнопки окна начинают работать неправильно.
            #[cfg(windows)]
            {
                let listener = handle.clone();
                single_instance::on_activate(move || {
                    let handle = listener.clone();
                    let for_main = handle.clone();
                    let _ = handle.run_on_main_thread(move || show_main_window(&for_main));
                });
            }
            build_tray(&handle).unwrap_or_else(|error| {
                append_log(&log_path(&handle), &format!("[tray] {error}\n"));
            });
            std::thread::spawn(move || boot(handle));
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building the melodown app")
        .run(|app, event| {
            if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
                stop_server(app.state::<ServerState>().inner());
            }
        });
}
