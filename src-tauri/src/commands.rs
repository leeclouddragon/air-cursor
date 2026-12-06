//! Thin Tauri IPC forwarding layer (delegates all business logic to `storage` / `sessions` / `telemetry`).

use std::path::Path;
use std::process::Command;
use tauri::State;

use crate::cli_sessions;
use crate::process::SessionPool;
use crate::protocol::{ChatItem, CliInfo, CliType, MessagePage, SystemMetrics, TaskSummary};
use crate::storage::StorageEngine;
use crate::telemetry::TelemetryCollector;

pub struct AppState {
    pub storage: StorageEngine,
    pub sessions: SessionPool,
}

#[tauri::command(rename_all = "snake_case")]
pub fn detect_clis() -> Result<Vec<CliInfo>, String> {
    Ok(SessionPool::detect_installed_clis())
}

#[tauri::command(rename_all = "snake_case")]
pub fn list_tasks(state: State<'_, AppState>, cursor: Option<u64>, limit: Option<usize>) -> Result<Vec<TaskSummary>, String> {
    let local = state.storage.list_tasks(cursor, limit.unwrap_or(i64::MAX as usize))?;
    if cursor.is_some() {
        return Ok(local);
    }
    let known = state.storage.list_known_sessions().unwrap_or_default();
    Ok(cli_sessions::merge_with_local_tasks(local, known))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn create_task(
    state: State<'_, AppState>,
    project_dir: String,
    cli_type: CliType,
    title: Option<String>,
    model: Option<String>,
    effort: Option<String>,
    fast_mode: Option<bool>,
) -> Result<TaskSummary, String> {
    state.sessions.create_task_with_config(project_dir, cli_type, title, model, effort, fast_mode.unwrap_or(false)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn update_task_config(
    state: State<'_, AppState>,
    task_id: String,
    model: Option<String>,
    effort: Option<String>,
    fast_mode: Option<bool>,
) -> Result<TaskSummary, String> {
    state.sessions.update_task_config(&task_id, model, effort, fast_mode.unwrap_or(false)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn close_task(state: State<'_, AppState>, task_id: String) -> Result<(), String> {
    state.sessions.close_session(&task_id).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn rename_task(state: State<'_, AppState>, task_id: String, title: String) -> Result<TaskSummary, String> {
    state.sessions.rename_task(&task_id, title).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn open_local_path(state: State<'_, AppState>, path: String) -> Result<(), String> {
    let target = match state.storage.local_path(Path::new(&path)) {
        Ok(t) => t,
        Err(orig_err) => {
            let candidate = Path::new(&path)
                .canonicalize()
                .map_err(|_| orig_err.clone())?;
            let allowed = cli_sessions::discover_recent_sessions().into_iter().any(|s| {
                Path::new(&s.project_dir)
                    .canonicalize()
                    .is_ok_and(|root| candidate.starts_with(&root))
            });
            if allowed {
                candidate
            } else {
                return Err(orig_err);
            }
        }
    };
    let mut open = tokio::process::Command::new("/usr/bin/open");
    if target.is_dir() {
        open.args(["-a", "Finder"]);
    } else if target.is_file() {
        open.arg("-t");
    } else {
        return Err("只支持普通文件与文件夹".into());
    }
    let result = open.arg("--").arg(target).output().await.map_err(|e| e.to_string())?;
    if !result.status.success() {
        return Err(String::from_utf8_lossy(&result.stderr).trim().to_owned());
    }
    Ok(())
}

#[tauri::command(rename_all = "snake_case")]
pub fn get_messages(state: State<'_, AppState>, task_id: String, cursor: Option<u64>, limit: usize) -> Result<MessagePage, String> {
    if cli_sessions::parse_external_id(&task_id).is_some() && state.storage.get_task(&task_id).is_err() {
        return cli_sessions::read_external_messages(&task_id, cursor, limit);
    }
    state.storage.get_messages(&task_id, cursor, limit)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn send_message(state: State<'_, AppState>, task_id: String, text: String, attachments: Option<Vec<String>>) -> Result<ChatItem, String> {
    state.sessions.send_turn(&task_id, text, attachments).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn respond_approval(state: State<'_, AppState>, task_id: String, approval_id: String, allow: bool) -> Result<(), String> {
    state.sessions.respond_approval(&task_id, &approval_id, allow).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn stop_task(state: State<'_, AppState>, task_id: String) -> Result<(), String> {
    state.sessions.stop_turn(&task_id).await
}

#[tauri::command(rename_all = "snake_case")]
pub fn open_external_url(url: String) -> Result<(), String> {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("Only http/https preview URLs are permitted".into());
    }
    Command::new("/usr/bin/open").arg(&url).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command(rename_all = "snake_case")]
pub fn save_clipboard_attachment(file_name: String, bytes: Vec<u8>) -> Result<String, String> {
    if bytes.len() > 25 * 1024 * 1024 {
        return Err("attachment exceeds 25 MiB limit".into());
    }
    let home = std::env::var_os("HOME").ok_or("missing HOME")?;
    let dir = std::path::PathBuf::from(home).join(".air-cursor/attachments");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let safe: String = file_name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') { c } else { '_' })
        .collect();
    let target = dir.join(format!("{}-{}", crate::storage::now_ms(), if safe.is_empty() { "paste.png" } else { &safe }));
    std::fs::write(&target, &bytes).map_err(|e| e.to_string())?;
    Ok(target.to_string_lossy().into_owned())
}

#[tauri::command(rename_all = "snake_case")]
pub fn get_metrics(state: State<'_, AppState>) -> Result<SystemMetrics, String> {
    Ok(TelemetryCollector::sample(std::process::id(), &state.sessions.active_cli_pids()))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn pick_directory() -> Result<Option<String>, String> {
    #[cfg(target_os = "macos")]
    {
        let out = tokio::process::Command::new("/usr/bin/osascript")
            .args(["-e", "POSIX path of (choose folder with prompt \"选择项目文件夹\")"])
            .output()
            .await
            .map_err(|e| format!("无法打开目录选择器：{e}"))?;
        if !out.status.success() {
            return Ok(None);
        }
        let raw = String::from_utf8_lossy(&out.stdout).trim().to_string();
        Ok((!raw.is_empty()).then(|| if raw.len() > 1 { raw.trim_end_matches('/').to_string() } else { raw }))
    }
    #[cfg(not(target_os = "macos"))]
    Ok(None)
}

#[tauri::command(rename_all = "snake_case")]
pub fn get_display_refresh_rate(window: tauri::WebviewWindow) -> u32 {
    crate::macos_motion::refresh_window_fps(&window)
}

#[tauri::command(rename_all = "snake_case")]
pub fn set_window_theme(window: tauri::WebviewWindow, theme: String) -> Result<(), String> {
    crate::macos_motion::apply_window_theme(&window, &theme)
}

#[tauri::command(rename_all = "snake_case")]
pub fn list_workspace_repos() -> Vec<String> {
    let Some(home) = std::env::var_os("HOME").map(std::path::PathBuf::from) else {
        return vec![];
    };
    let mut found = Vec::new();
    for root in ["codebase", "Projects"] {
        let Ok(entries) = std::fs::read_dir(home.join(root)) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            if entry.file_name().to_string_lossy().starts_with('.') || !path.is_dir() {
                continue;
            }
            let modified = entry.metadata().and_then(|m| m.modified()).unwrap_or(std::time::UNIX_EPOCH);
            found.push((modified, path.to_string_lossy().into_owned()));
        }
        if !found.is_empty() {
            break;
        }
    }
    found.sort_by(|a, b| b.0.cmp(&a.0));
    found.into_iter().take(24).map(|(_, p)| p).collect()
}
