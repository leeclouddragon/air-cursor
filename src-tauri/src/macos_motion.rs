//! Native macOS ProMotion (120Hz) & NSWindow visual smoothness hooks.
//! Unlocks WKWebView's 120Hz display-linked rendering cadence on ProMotion Macs,
//! detects the host screen's native refresh rate, and syncs NSWindow appearance &
//! background color with the active theme to eliminate resize flicker.

use std::sync::atomic::{AtomicU32, Ordering};
use tauri::window::Color;
use tauri::{Theme, WebviewWindow};

/// Light/dark canvas RGB values matching `src/app.css` (`--bg-canvas`).
const LIGHT_CANVAS: Color = Color(0xf7, 0xf7, 0xf8, 0xff);
const DARK_CANVAS: Color = Color(0x18, 0x18, 0x1a, 0xff);

static DETECTED_REFRESH_HZ: AtomicU32 = AtomicU32::new(60);

/// Configure the native window and underlying WKWebView for 120Hz ProMotion smoothness.
/// Must be called on the main thread (e.g. inside `tauri::Builder::setup`).
pub fn configure_native_window(window: &WebviewWindow) {
    let _ = window.set_background_color(Some(LIGHT_CANVAS));

    #[cfg(target_os = "macos")]
    {
        if let Some(fps) = unsafe { query_macos_screen_fps(std::ptr::null_mut()) } {
            DETECTED_REFRESH_HZ.store(fps, Ordering::Relaxed);
        }
        let _ = window.with_webview(|platform_webview| unsafe {
            unlock_wkwebview_promotion(platform_webview.inner());
            if let Some(fps) = query_macos_screen_fps(platform_webview.ns_window()) {
                DETECTED_REFRESH_HZ.store(fps, Ordering::Relaxed);
            }
        });
    }
}

/// Sync native NSWindow theme appearance and backing color so resizing and
/// native menus never flash mismatched colors.
pub fn apply_window_theme(window: &WebviewWindow, theme: &str) -> Result<(), String> {
    match theme {
        "dark" => {
            let _ = window.set_theme(Some(Theme::Dark));
            window
                .set_background_color(Some(DARK_CANVAS))
                .map_err(|e| e.to_string())?;
        }
        _ => {
            let _ = window.set_theme(Some(Theme::Light));
            window
                .set_background_color(Some(LIGHT_CANVAS))
                .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// Query the native display maximum refresh rate (120 on ProMotion XDR, 60 on Air).
/// Safe to call from any thread; returns the last main-thread detected refresh rate
/// and triggers a non-blocking refresh when a window handle is supplied.
pub fn display_max_fps() -> u32 {
    DETECTED_REFRESH_HZ.load(Ordering::Relaxed)
}

pub fn refresh_window_fps(window: &WebviewWindow) -> u32 {
    #[cfg(target_os = "macos")]
    {
        let _ = window.with_webview(|platform_webview| unsafe {
            if let Some(fps) = query_macos_screen_fps(platform_webview.ns_window()) {
                DETECTED_REFRESH_HZ.store(fps, Ordering::Relaxed);
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window;
    }
    DETECTED_REFRESH_HZ.load(Ordering::Relaxed)
}

#[cfg(target_os = "macos")]
unsafe fn query_macos_screen_fps(ns_window_ptr: *mut std::ffi::c_void) -> Option<u32> {
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2::{msg_send, sel};

    let mut screen: *mut AnyObject = std::ptr::null_mut();
    if !ns_window_ptr.is_null() {
        let win = ns_window_ptr as *mut AnyObject;
        let has_screen: Bool = msg_send![win, respondsToSelector: sel!(screen)];
        if has_screen.as_bool() {
            screen = msg_send![win, screen];
        }
    }
    if screen.is_null() {
        let screen_cls = AnyClass::get(c"NSScreen")?;
        screen = msg_send![screen_cls, mainScreen];
    }
    if screen.is_null() {
        return None;
    }
    let has_fps: Bool = msg_send![screen, respondsToSelector: sel!(maximumFramesPerSecond)];
    if !has_fps.as_bool() {
        return Some(60);
    }
    let fps: isize = msg_send![screen, maximumFramesPerSecond];
    if fps <= 0 {
        return Some(60);
    }
    Some((fps as u32).clamp(60, 240))
}

#[cfg(target_os = "macos")]
unsafe fn unlock_wkwebview_promotion(webview_ptr: *mut std::ffi::c_void) {
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2::{msg_send, sel};
    use std::ffi::CStr;

    if webview_ptr.is_null() {
        return;
    }
    let webview = webview_ptr as *mut AnyObject;

    // Disable WKWebView's built-in pinch magnification so trackpad pinch
    // flows directly into our custom 120Hz spring zoom controller.
    let has_mag: Bool = msg_send![webview, respondsToSelector: sel!(setAllowsMagnification:)];
    if has_mag.as_bool() {
        let _: () = msg_send![webview, setAllowsMagnification: Bool::NO];
    }

    let config: *mut AnyObject = msg_send![webview, configuration];
    if config.is_null() {
        return;
    }
    let prefs: *mut AnyObject = msg_send![config, preferences];
    if prefs.is_null() {
        return;
    }

    let Some(prefs_cls) = AnyClass::get(c"WKPreferences") else {
        return;
    };

    let set_enabled_sel = sel!(_setEnabled:forFeature:);
    let can_set: Bool = msg_send![prefs, respondsToSelector: set_enabled_sel];
    if !can_set.as_bool() {
        return;
    }

    // Walk WebKit's private feature catalog safely via respondsToSelector:
    // and disable PreferPageRenderingUpdatesNear60FPSEnabled so rAF locks to 120Hz ProMotion.
    for list_sel in [sel!(_features), sel!(_experimentalFeatures)] {
        let has_list: Bool = msg_send![prefs_cls, respondsToSelector: list_sel];
        if !has_list.as_bool() {
            continue;
        }
        let features: *mut AnyObject = msg_send![prefs_cls, performSelector: list_sel];
        if features.is_null() {
            continue;
        }
        let count: usize = msg_send![features, count];
        for i in 0..count {
            let feature: *mut AnyObject = msg_send![features, objectAtIndex: i];
            if feature.is_null() {
                continue;
            }
            let has_key: Bool = msg_send![feature, respondsToSelector: sel!(key)];
            if !has_key.as_bool() {
                continue;
            }
            let key_ns: *mut AnyObject = msg_send![feature, key];
            if key_ns.is_null() {
                continue;
            }
            let utf8_ptr: *const std::ffi::c_char = msg_send![key_ns, UTF8String];
            if utf8_ptr.is_null() {
                continue;
            }
            let Ok(key_str) = CStr::from_ptr(utf8_ptr).to_str() else {
                continue;
            };
            if key_str == "PreferPageRenderingUpdatesNear60FPSEnabled"
                || key_str == "PreferPageRenderingUpdatesNear60FPS"
            {
                let _: () = msg_send![prefs, _setEnabled: Bool::NO, forFeature: feature];
                return;
            }
        }
    }
}
