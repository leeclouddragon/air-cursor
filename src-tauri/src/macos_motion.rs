//! Native macOS ProMotion (120Hz) & NSWindow theme hooks.
use std::sync::atomic::{AtomicU32, Ordering};
use tauri::{window::Color, Theme, WebviewWindow};

const LIGHT_CANVAS: Color = Color(0xf7, 0xf7, 0xf8, 0xff);
const DARK_CANVAS: Color = Color(0x18, 0x18, 0x1a, 0xff);
static DETECTED_REFRESH_HZ: AtomicU32 = AtomicU32::new(60);

pub fn configure_native_window(window: &WebviewWindow) {
    let _ = window.set_background_color(Some(LIGHT_CANVAS));
    #[cfg(target_os = "macos")]
    {
        if let Some(fps) = unsafe { query_macos_screen_fps(std::ptr::null_mut()) } {
            DETECTED_REFRESH_HZ.store(fps, Ordering::Relaxed);
        }
        let _ = window.with_webview(|wv| unsafe {
            unlock_wkwebview_promotion(wv.inner());
            if let Some(fps) = query_macos_screen_fps(wv.ns_window()) {
                DETECTED_REFRESH_HZ.store(fps, Ordering::Relaxed);
            }
        });
    }
}

pub fn apply_window_theme(window: &WebviewWindow, theme: &str) -> Result<(), String> {
    let (t, bg) = if theme == "dark" { (Theme::Dark, DARK_CANVAS) } else { (Theme::Light, LIGHT_CANVAS) };
    let _ = window.set_theme(Some(t));
    window.set_background_color(Some(bg)).map_err(|e| e.to_string())
}

pub fn display_max_fps() -> u32 {
    DETECTED_REFRESH_HZ.load(Ordering::Relaxed)
}

pub fn refresh_window_fps(window: &WebviewWindow) -> u32 {
    #[cfg(target_os = "macos")]
    let _ = window.with_webview(|wv| unsafe {
        if let Some(fps) = query_macos_screen_fps(wv.ns_window()) {
            DETECTED_REFRESH_HZ.store(fps, Ordering::Relaxed);
        }
    });
    #[cfg(not(target_os = "macos"))]
    let _ = window;
    display_max_fps()
}

#[cfg(target_os = "macos")]
unsafe fn query_macos_screen_fps(ns_window_ptr: *mut std::ffi::c_void) -> Option<u32> {
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2::{msg_send, sel};

    let mut screen: *mut AnyObject = std::ptr::null_mut();
    if !ns_window_ptr.is_null() {
        let win = ns_window_ptr as *mut AnyObject;
        if msg_send![win, respondsToSelector: sel!(screen)] {
            screen = msg_send![win, screen];
        }
    }
    if screen.is_null() {
        screen = msg_send![AnyClass::get(c"NSScreen")?, mainScreen];
    }
    if screen.is_null() {
        return None;
    }
    let has_fps: Bool = msg_send![screen, respondsToSelector: sel!(maximumFramesPerSecond)];
    if !has_fps.as_bool() {
        return Some(60);
    }
    let fps: isize = msg_send![screen, maximumFramesPerSecond];
    Some(if fps <= 0 { 60 } else { (fps as u32).clamp(60, 240) })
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
    let has_mag: Bool = msg_send![webview, respondsToSelector: sel!(setAllowsMagnification:)];
    if has_mag.as_bool() {
        let _: () = msg_send![webview, setAllowsMagnification: Bool::NO];
    }
    let config: *mut AnyObject = msg_send![webview, configuration];
    if config.is_null() {
        return;
    }
    let prefs: *mut AnyObject = msg_send![config, preferences];
    let Some(prefs_cls) = AnyClass::get(c"WKPreferences") else { return };
    if prefs.is_null() || !msg_send![prefs, respondsToSelector: sel!(_setEnabled:forFeature:)] {
        return;
    }

    for list_sel in [sel!(_features), sel!(_experimentalFeatures)] {
        if !msg_send![prefs_cls, respondsToSelector: list_sel] {
            continue;
        }
        let features: *mut AnyObject = msg_send![prefs_cls, performSelector: list_sel];
        if features.is_null() {
            continue;
        }
        let count: usize = msg_send![features, count];
        for i in 0..count {
            let f: *mut AnyObject = msg_send![features, objectAtIndex: i];
            if f.is_null() || !msg_send![f, respondsToSelector: sel!(key)] {
                continue;
            }
            let key_ns: *mut AnyObject = msg_send![f, key];
            let utf8: *const std::ffi::c_char = if key_ns.is_null() { std::ptr::null() } else { msg_send![key_ns, UTF8String] };
            if !utf8.is_null() && matches!(CStr::from_ptr(utf8).to_str(), Ok("PreferPageRenderingUpdatesNear60FPSEnabled" | "PreferPageRenderingUpdatesNear60FPS")) {
                let _: () = msg_send![prefs, _setEnabled: Bool::NO, forFeature: f];
                return;
            }
        }
    }
}
