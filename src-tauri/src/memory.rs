pub const MAIN_BROWSER_ARGS: &str =
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --js-flags=--max-old-space-size=256";

#[cfg(windows)]
pub fn set_low_memory(window: &tauri::WebviewWindow, low: bool) {
    use std::sync::atomic::{AtomicBool, Ordering};
    static LOW_MEMORY: AtomicBool = AtomicBool::new(false);
    // Resized fires continuously while the user drags the window edge; only
    // cross the WebView2 COM boundary when the target level actually changes.
    if LOW_MEMORY.swap(low, Ordering::AcqRel) == low {
        return;
    }
    let _ = window.with_webview(move |webview| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
            ICoreWebView2_19,
        };
        use windows_core::Interface;

        let controller = webview.controller();
        let Ok(core) = controller.CoreWebView2() else {
            return;
        };
        let Ok(extended) = core.cast::<ICoreWebView2_19>() else {
            return;
        };
        let level = if low {
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
        } else {
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
        };
        let _ = extended.SetMemoryUsageTargetLevel(level);
    });
}

#[cfg(not(windows))]
pub fn set_low_memory(_window: &tauri::WebviewWindow, _low: bool) {}

#[cfg(test)]
mod tests {
    #[test]
    fn main_browser_args_keep_wry_defaults_and_cap_v8_heap() {
        assert!(super::MAIN_BROWSER_ARGS
            .contains("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection"));
        assert!(super::MAIN_BROWSER_ARGS.contains("--js-flags=--max-old-space-size=256"));
    }
}
