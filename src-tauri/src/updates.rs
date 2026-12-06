use std::time::Duration;

use tauri::{async_runtime::Mutex, AppHandle, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};

#[cfg(target_os = "linux")]
use tauri::utils::{config::BundleType, platform::bundle_type};

struct PreparedUpdate {
    update: Update,
    bytes: Vec<u8>,
}

#[derive(Default)]
pub(crate) struct UpdateState(Mutex<Option<PreparedUpdate>>);

#[tauri::command]
pub(crate) async fn prepare_desktop_update(
    app: AppHandle,
    state: State<'_, UpdateState>,
) -> Result<Option<String>, String> {
    if !app.config().plugins.0.contains_key("updater") {
        return Ok(None);
    }

    #[cfg(target_os = "linux")]
    if !matches!(
        bundle_type(),
        Some(BundleType::AppImage | BundleType::Deb | BundleType::Rpm)
    ) {
        return Ok(None);
    }

    let mut prepared = state.0.lock().await;
    let builder = app.updater_builder().timeout(Duration::from_secs(300));
    #[cfg(windows)]
    let builder = {
        let app = app.clone();
        builder
            .on_before_exit(move || super::stop_server(app.state::<super::ServerState>().inner()))
    };

    let updater = builder.build().map_err(|error| error.to_string())?;
    let Some(update) = updater.check().await.map_err(|error| error.to_string())? else {
        *prepared = None;
        return Ok(None);
    };

    let version = update.version.clone();
    if !prepared
        .as_ref()
        .is_some_and(|current| current.update.version == version)
    {
        let bytes = update
            .download(|_, _| {}, || {})
            .await
            .map_err(|error| error.to_string())?;
        *prepared = Some(PreparedUpdate { update, bytes });
    }
    Ok(Some(version))
}

#[tauri::command]
pub(crate) async fn install_desktop_update(
    app: AppHandle,
    state: State<'_, UpdateState>,
    version: String,
) -> Result<(), String> {
    let prepared = state.0.lock().await;
    let Some(package) = prepared
        .as_ref()
        .filter(|package| package.update.version == version)
    else {
        return Err("Update package is not ready".into());
    };

    #[cfg(windows)]
    {
        let server = app.state::<super::ServerState>();
        let _guard = server.busy.lock().unwrap();
        let was_running = server.child.lock().unwrap().is_some();
        if let Err(error) = package.update.install(&package.bytes) {
            if was_running && server.child.lock().unwrap().is_none() {
                let _ = super::start_server(&app, super::active_port(&app), super::bind_host(&app));
            }
            return Err(error.to_string());
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        package
            .update
            .install(&package.bytes)
            .map_err(|error| error.to_string())?;
        super::stop_server(app.state::<super::ServerState>().inner());
        // Tauri starts the replacement before this process exits.
        #[cfg(unix)]
        super::single_instance::release();
        app.restart();
    }
}
