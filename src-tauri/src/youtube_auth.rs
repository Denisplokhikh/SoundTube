//! YouTube Music web-session login.
//!
//! Adapted from LiMusic's session flow (src-tauri/src/session.rs, GPL-3.0): a persistent
//! WebView signs in to Google, the resulting `.youtube.com` cookies are exported into a
//! Cookie header, validated by the local sidecar and handed to the InnerTube helper.
//! The webview holds the Google session so an expired short-lived cookie can be re-minted
//! without asking the user for a password again.
use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::sync::mpsc;
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use tauri::webview::cookie::Cookie;
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

const LOGIN_LABEL: &str = "youtube-login";
const REFRESH_LABEL: &str = "youtube-refresh";

const LOGIN_URL: &str =
    "https://accounts.google.com/ServiceLogin?service=youtube&continue=https://music.youtube.com/";
const ADD_ACCOUNT_URL: &str =
    "https://accounts.google.com/AddSession?service=youtube&continue=https://music.youtube.com/";
const REFRESH_URL: &str = "https://music.youtube.com/";

/// WebKitGTK (and WKWebView) look like Safari; Google rejects embedded login pages whose UA
/// does not match the engine. WebView2 is Chromium/Edge and sends matching client hints, so its
/// own UA must not be replaced.
#[cfg(not(target_os = "windows"))]
const LOGIN_UA: Option<&str> = Some(
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 \
     (KHTML, like Gecko) Version/17.4.1 Safari/605.1.15",
);
#[cfg(target_os = "windows")]
const LOGIN_UA: Option<&str> = None;

/// wry on WebKitGTK forces WebGL on in its default webview settings, and Tauri's
/// `additional_browser_args` is Windows-only. The sign-in pages and the hidden refresh
/// visit do not need WebGL, and disabling it avoids GPU/DMA-BUF crashes and blank frames
/// on Linux machines with broken WebGL drivers.
#[cfg(target_os = "linux")]
fn configure_login_webview(window: &tauri::WebviewWindow) {
    let _ = window.with_webview(|webview| {
        use webkit2gtk::{SettingsExt, WebViewExt};
        if let Some(settings) = webview.inner().settings() {
            settings.set_enable_webgl(false);
        }
    });
}

#[cfg(not(target_os = "linux"))]
fn configure_login_webview(_window: &tauri::WebviewWindow) {}

static LAST_REFRESH: Mutex<Option<Instant>> = Mutex::new(None);
const REFRESH_COOLDOWN: Duration = Duration::from_secs(30);

fn login_url(add_account: bool) -> &'static str {
    if add_account {
        ADD_ACCOUNT_URL
    } else {
        LOGIN_URL
    }
}

/// Once Google redirects back to YouTube, the login window must be hidden immediately
/// (on `PageLoadEvent::Started`, before the page renders) so the user never sees the full
/// YouTube Music interface. Cookie capture continues in the hidden webview afterwards.
fn login_should_hide(url: &tauri::Url) -> bool {
    url.scheme() == "https"
        && matches!(
            url.host_str(),
            Some("music.youtube.com" | "www.youtube.com" | "m.youtube.com")
        )
}

const COOKIE_POLL_ATTEMPTS: usize = 40;
const COOKIE_POLL_INTERVAL: Duration = Duration::from_millis(500);
const FAILED_LOGIN_COOLDOWN: Duration = Duration::from_secs(2);

pub fn cookie_sapisid(cookie: &str) -> Option<&str> {
    cookie.split(';').find_map(|kv| {
        let (name, value) = kv.split_once('=')?;
        matches!(name.trim(), "SAPISID" | "__Secure-3PAPISID" | "__Secure-1PAPISID")
            .then(|| value.trim())
            .filter(|value| !value.is_empty())
    })
}

fn youtube_cookie_header(mut cookies: Vec<Cookie<'static>>) -> String {
    // Most specific domain last so it wins a name collision, like a browser jar.
    cookies.sort_by_key(|cookie| cookie.domain().unwrap_or_default().len());
    let mut jar: BTreeMap<String, String> = BTreeMap::new();
    for cookie in cookies {
        let domain = cookie.domain().unwrap_or_default();
        if domain == "youtube.com" || domain.ends_with(".youtube.com") {
            jar.insert(cookie.name().to_string(), cookie.value().to_string());
        }
    }
    jar.into_iter()
        .map(|(name, value)| format!("{name}={value}"))
        .collect::<Vec<_>>()
        .join("; ")
}

#[cfg(target_os = "windows")]
fn read_window_cookies(app: &AppHandle, label: &'static str) -> String {
    // WebView2's CookieManager needs the UI message loop free; blocking the main thread here
    // deadlocks, so read directly from our worker thread.
    app.get_webview_window(label)
        .and_then(|window| window.cookies().ok())
        .map(youtube_cookie_header)
        .unwrap_or_default()
}

#[cfg(not(target_os = "windows"))]
fn read_window_cookies(app: &AppHandle, label: &'static str) -> String {
    // WebKitGTK pumps gtk::main_iteration inside cookies(), so it must run on the main thread.
    let (tx, rx) = mpsc::channel();
    let app2 = app.clone();
    if app
        .run_on_main_thread(move || {
            let header = app2
                .get_webview_window(label)
                .and_then(|window| window.cookies().ok())
                .map(youtube_cookie_header)
                .unwrap_or_default();
            let _ = tx.send(header);
        })
        .is_err()
    {
        return String::new();
    }
    rx.recv_timeout(Duration::from_secs(8)).unwrap_or_default()
}

fn close_window(app: &AppHandle, label: &'static str) {
    let app2 = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(window) = app2.get_webview_window(label) {
            let _ = window.close();
        }
    });
}

/// Bring the hidden login window back to the Google sign-in page after a failed capture.
fn show_login_window(app: &AppHandle, label: &'static str, raw_url: &'static str) {
    let Ok(url) = tauri::Url::parse(raw_url) else {
        return;
    };
    let app2 = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(window) = app2.get_webview_window(label) {
            let _ = window.navigate(url);
            let _ = window.show();
            let _ = window.set_focus();
        }
    });
}

fn clear_google_cookies_now(app: &AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or("Главное окно ещё не готово")?;
    let cookies = window.cookies().map_err(|error| error.to_string())?;
    let mut failed = 0usize;
    let mut first_error = String::new();
    for cookie in cookies {
        let domain = cookie.domain().unwrap_or_default().trim_start_matches('.').to_owned();
        let google = domain == "google.com" || domain.ends_with(".google.com");
        let youtube = domain == "youtube.com" || domain.ends_with(".youtube.com");
        if google || youtube {
            if let Err(error) = window.delete_cookie(cookie) {
                failed += 1;
                if first_error.is_empty() {
                    first_error = error.to_string();
                }
            }
        }
    }
    if failed > 0 {
        return Err(format!("{failed} cookie(s) could not be removed: {first_error}"));
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn clear_google_cookies(app: &AppHandle) -> Result<(), String> {
    clear_google_cookies_now(app)
}

#[cfg(not(target_os = "windows"))]
fn clear_google_cookies(app: &AppHandle) -> Result<(), String> {
    let (tx, rx) = mpsc::channel();
    let app2 = app.clone();
    app.run_on_main_thread(move || {
        let _ = tx.send(clear_google_cookies_now(&app2));
    })
    .map_err(|error| error.to_string())?;
    rx.recv_timeout(Duration::from_secs(8))
        .map_err(|error| error.to_string())?
}

fn sidecar_request(port: u16, method: &str, path: &str, body: Option<&str>) -> Result<String, String> {
    let address: SocketAddr = format!("127.0.0.1:{port}")
        .parse()
        .map_err(|error| format!("Некорректный порт sidecar: {error}"))?;
    let mut stream = TcpStream::connect_timeout(&address, Duration::from_secs(2))
        .map_err(|error| format!("Sidecar недоступен: {error}"))?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(25)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));
    let payload = body.unwrap_or("");
    let request = format!(
        "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX-SoundTube: desktop\r\nOrigin: http://127.0.0.1:{port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
        payload.len()
    );
    stream
        .write_all(request.as_bytes())
        .map_err(|error| format!("Ошибка отправки в sidecar: {error}"))?;
    let mut response = Vec::new();
    stream
        .take(256 * 1024)
        .read_to_end(&mut response)
        .map_err(|error| format!("Ошибка ответа sidecar: {error}"))?;
    let text = String::from_utf8_lossy(&response);
    let status_line = text.lines().next().unwrap_or_default().to_string();
    let body_start = text
        .find("\r\n\r\n")
        .map(|index| index + 4)
        .ok_or_else(|| "Некорректный ответ sidecar".to_string())?;
    let response_body = text[body_start..].to_string();
    let ok = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|code| code.parse::<u16>().ok())
        .is_some_and(|code| (200..300).contains(&code));
    if ok {
        Ok(response_body)
    } else {
        // Never echo body snippets: session validation errors can mention submitted cookies.
        Err(format!("sidecar: {status_line}"))
    }
}

fn sign_in_and_forward(port: u16, cookie: &str) -> Result<String, String> {
    let body = serde_json::json!({ "cookie": cookie }).to_string();
    let response = sidecar_request(port, "POST", "/api/music/youtube-session", Some(&body))?;
    // Never log the cookie or the request body.
    Ok(response)
}

fn refresh_and_forward(port: u16, cookie: &str) -> Result<String, String> {
    let body = serde_json::json!({ "cookie": cookie }).to_string();
    // Same-account guard: the sidecar refuses to switch accounts behind the user's back.
    sidecar_request(port, "POST", "/api/music/youtube-session/refresh", Some(&body))
}

pub fn open_login(app: &AppHandle, port: u16, add_account: bool) -> Result<(), String> {
    if add_account {
        clear_google_cookies(app).map_err(|error| {
            format!("Не удалось очистить прошлую сессию: {error}")
        })?;
    }
    let (tx, rx) = mpsc::channel::<()>();
    let (built_tx, built_rx) = mpsc::channel::<Result<(), String>>();
    let app_ui = app.clone();
    app.run_on_main_thread(move || {
        if let Some(existing) = app_ui.get_webview_window(LOGIN_LABEL) {
            let _ = existing.close();
        }
        let raw_url = login_url(add_account);
        let url = match tauri::Url::parse(raw_url) {
            Ok(url) => url,
            Err(error) => {
                let _ = built_tx.send(Err(error.to_string()));
                return;
            }
        };
        let mut builder = WebviewWindowBuilder::new(&app_ui, LOGIN_LABEL, WebviewUrl::External(url))
            .title("Вход в Google")
            .inner_size(480.0, 720.0)
            .center()
            .on_page_load(move |window, payload| {
                if matches!(payload.event(), PageLoadEvent::Started)
                    && login_should_hide(payload.url())
                {
                    // Google just sent us back to YouTube: hide before the page paints.
                    let _ = window.hide();
                    let _ = tx.send(());
                }
            });
        if let Some(user_agent) = LOGIN_UA {
            builder = builder.user_agent(user_agent);
        }
        match builder.build() {
            Ok(window) => {
                configure_login_webview(&window);
                let _ = built_tx.send(Ok(()));
            }
            Err(error) => {
                let _ = built_tx.send(Err(format!("Не удалось открыть окно входа: {error}")));
            }
        }
    })
    .map_err(|error| error.to_string())?;
    built_rx
        .recv_timeout(Duration::from_secs(15))
        .map_err(|error| error.to_string())??;

    let raw_url = login_url(add_account);
    let app_worker = app.clone();
    thread::spawn(move || {
        while rx.recv().is_ok() {
            let mut forward_failed = false;
            for _ in 0..COOKIE_POLL_ATTEMPTS {
                let cookie = read_window_cookies(&app_worker, LOGIN_LABEL);
                if cookie_sapisid(&cookie).is_some() {
                    if sign_in_and_forward(port, &cookie).is_ok() {
                        close_window(&app_worker, LOGIN_LABEL);
                        return;
                    }
                    // The sidecar rejected the cookie: let the user retry below.
                    forward_failed = true;
                    break;
                }
                if app_worker.get_webview_window(LOGIN_LABEL).is_none() {
                    return;
                }
                thread::sleep(COOKIE_POLL_INTERVAL);
            }
            if app_worker.get_webview_window(LOGIN_LABEL).is_none() {
                return;
            }
            if forward_failed {
                // Avoid a tight hide/show loop if Google immediately redirects back.
                thread::sleep(FAILED_LOGIN_COOLDOWN);
                if app_worker.get_webview_window(LOGIN_LABEL).is_none() {
                    return;
                }
            }
            // No usable auth cookie appeared (or sign-in was rejected): bring the Google
            // login page back instead of leaving a hidden, dead window behind.
            show_login_window(&app_worker, LOGIN_LABEL, raw_url);
        }
    });
    Ok(())
}

fn claim_refresh() -> bool {
    let Ok(mut last) = LAST_REFRESH.lock() else {
        return false;
    };
    if last.is_some_and(|at| at.elapsed() < REFRESH_COOLDOWN) {
        return false;
    }
    *last = Some(Instant::now());
    true
}

pub fn refresh_session(app: &AppHandle, port: u16) -> Result<String, String> {
    if !claim_refresh() {
        return Err("Сессия уже обновлялась только что, повторите позже".into());
    }
    let (tx, rx) = mpsc::channel::<()>();
    let (built_tx, built_rx) = mpsc::channel::<Result<(), String>>();
    let app_ui = app.clone();
    app.run_on_main_thread(move || {
        if let Some(existing) = app_ui.get_webview_window(REFRESH_LABEL) {
            let _ = existing.close();
        }
        let url = match tauri::Url::parse(REFRESH_URL) {
            Ok(url) => url,
            Err(error) => {
                let _ = built_tx.send(Err(error.to_string()));
                return;
            }
        };
        let mut builder = WebviewWindowBuilder::new(&app_ui, REFRESH_LABEL, WebviewUrl::External(url))
            .title("YouTube Music")
            .visible(false)
            .inner_size(1024.0, 768.0)
            .skip_taskbar(true)
            .decorations(false)
            .focused(false)
            .on_page_load(move |_window, payload| {
                if matches!(payload.event(), PageLoadEvent::Finished)
                    && payload.url().host_str() == Some("music.youtube.com")
                {
                    let _ = tx.send(());
                }
            });
        if let Some(user_agent) = LOGIN_UA {
            builder = builder.user_agent(user_agent);
        }
        match builder.build() {
            Ok(window) => {
                configure_login_webview(&window);
                let _ = built_tx.send(Ok(()));
            }
            Err(error) => {
                let _ = built_tx.send(Err(format!("Не удалось открыть окно обновления: {error}")));
            }
        }
    })
    .map_err(|error| error.to_string())?;
    built_rx
        .recv_timeout(Duration::from_secs(15))
        .map_err(|error| error.to_string())??;

    if rx.recv_timeout(Duration::from_secs(45)).is_err() {
        close_window(app, REFRESH_LABEL);
        return Err("Окно обновления сессии не загрузилось".into());
    }
    let mut result = Err("Не удалось получить обновлённую сессию".to_string());
    for _ in 0..8 {
        let cookie = read_window_cookies(app, REFRESH_LABEL);
        if cookie_sapisid(&cookie).is_some() {
            result = match refresh_and_forward(port, &cookie) {
                Ok(_) => sidecar_request(port, "GET", "/api/music/youtube-session", None),
                Err(error) => Err(error),
            };
            break;
        }
        thread::sleep(Duration::from_millis(500));
    }
    close_window(app, REFRESH_LABEL);
    result
}

pub fn logout(app: &AppHandle, port: u16) -> Result<String, String> {
    close_window(app, LOGIN_LABEL);
    close_window(app, REFRESH_LABEL);
    let cookies = clear_google_cookies(app);
    let session = sidecar_request(port, "DELETE", "/api/music/youtube-session", None);
    match (session, cookies) {
        (Ok(body), Ok(())) => Ok(body),
        (Ok(_), Err(error)) => Err(format!(
            "session cleared, but webview cookies were not fully removed: {error}"
        )),
        (Err(error), _) => Err(error),
    }
}

/// Periodic keepalive: while a web session is stored, re-mint its rotated cookies through
/// the hidden music.youtube.com webview so an idle app is still signed in tomorrow.
/// The sidecar keeps the same account's session update in place without interrupting playback.
pub fn spawn_keepalive(app: AppHandle, port: u16) {
    let interval_secs = std::env::var("SOUNDTUBE_KEEPALIVE_SECS")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(30 * 60)
        .max(30);
    thread::spawn(move || {
        // Let startup settle before the first hidden webview visit.
        thread::sleep(Duration::from_secs(interval_secs.min(120)));
        loop {
            let connected = sidecar_request(port, "GET", "/api/music/youtube-session", None)
                .ok()
                .and_then(|body| serde_json::from_str::<serde_json::Value>(&body).ok())
                .and_then(|value| value.get("connected").and_then(|value| value.as_bool()))
                .unwrap_or(false);
            // Optional background work: skip creating the hidden webview while
            // the main window is hidden in the tray or minimized.
            let main_visible = app
                .get_webview_window("main")
                .map(|window| {
                    window.is_visible().unwrap_or(true)
                        && !window.is_minimized().unwrap_or(false)
                })
                .unwrap_or(false);
            if connected
                && main_visible
                && app.get_webview_window(LOGIN_LABEL).is_none()
                && app.get_webview_window(REFRESH_LABEL).is_none()
            {
                let _ = refresh_session(&app, port);
            }
            thread::sleep(Duration::from_secs(interval_secs));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cookie(value: &str) -> Cookie<'static> {
        Cookie::parse(value.to_string()).unwrap()
    }

    #[test]
    fn keeps_only_youtube_domain_cookies_and_domain_priority() {
        let header = youtube_cookie_header(vec![
            cookie("SAPISID=abc; Domain=.youtube.com"),
            cookie("PREF=broad; Domain=.youtube.com"),
            cookie("PREF=specific; Domain=music.youtube.com"),
            cookie("SAPISID=wrong; Domain=.google.com"),
            cookie("SID=def; Domain=.youtube.com"),
        ]);
        assert!(header.contains("SAPISID=abc"));
        assert!(header.contains("PREF=specific"));
        assert!(!header.contains("PREF=broad"));
        assert!(!header.contains("wrong"));
        assert_eq!(cookie_sapisid(&header), Some("abc"));
    }

    #[test]
    fn detects_secure_sapisid_aliases() {
        assert_eq!(cookie_sapisid("SID=x; __Secure-3PAPISID=value; SID=y"), Some("value"));
        assert_eq!(cookie_sapisid("SID=x; __Secure-1PAPISID=value2"), Some("value2"));
        assert_eq!(cookie_sapisid("SID=x; __Secure-3PAPISID="), None);
        assert_eq!(cookie_sapisid("SID=x"), None);
    }

    #[test]
    fn hides_login_window_only_on_youtube_content_hosts() {
        for raw in [
            "https://music.youtube.com/",
            "https://music.youtube.com/watch?v=abc",
            "https://www.youtube.com/",
            "https://m.youtube.com/",
        ] {
            assert!(login_should_hide(&tauri::Url::parse(raw).unwrap()), "{raw}");
        }
        for raw in [
            "https://accounts.google.com/ServiceLogin",
            "https://accounts.youtube.com/accounts/SetSID",
            "https://consent.google.com/m",
            "https://consent.youtube.com/m",
            "https://myaccount.google.com/",
            "http://music.youtube.com/",
            "https://example.com/",
        ] {
            assert!(!login_should_hide(&tauri::Url::parse(raw).unwrap()), "{raw}");
        }
    }

    #[test]
    fn login_urls_point_to_google_sign_in() {
        assert_eq!(login_url(false), LOGIN_URL);
        assert_eq!(login_url(true), ADD_ACCOUNT_URL);
    }
}
