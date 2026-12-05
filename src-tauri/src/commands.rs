//! 模块定位：Tauri IPC 薄命令转发层。只做参数承接并分发给 `storage` / `sessions` / `telemetry`，禁止在此处堆放业务逻辑。

use std::process::Command;
use tauri::State;

use crate::process::SessionPool;
use crate::protocol::{ChatItem, CliInfo, CliType, MessagePage, SystemMetrics, TaskSummary};
use crate::storage::{ShadowGitCheckpointer, StorageEngine};
use crate::telemetry::TelemetryCollector;

pub struct AppState {
    pub storage: StorageEngine,
    pub sessions: SessionPool,
}

#[tauri::command]
pub fn detect_clis() -> Result<Vec<CliInfo>, String> {
    Ok(SessionPool::detect_installed_clis())
}

#[tauri::command]
pub fn list_tasks(state: State<'_, AppState>) -> Result<Vec<TaskSummary>, String> {
    Ok(state.storage.list_tasks())
}

#[tauri::command]
pub fn create_task(
    state: State<'_, AppState>,
    project_dir: String,
    cli_type: CliType,
    title: Option<String>,
) -> Result<TaskSummary, String> {
    let summary = state.storage.create_task(project_dir.clone(), cli_type, title);
    state
        .sessions
        .register_task(summary.task_id.clone(), cli_type, project_dir);
    Ok(summary)
}

#[tauri::command]
pub fn close_task(state: State<'_, AppState>, task_id: String) -> Result<(), String> {
    state.sessions.close_session(&task_id);
    state.storage.remove_task(&task_id);
    Ok(())
}

#[tauri::command]
pub fn get_messages(
    state: State<'_, AppState>,
    task_id: String,
    cursor: Option<u64>,
    limit: usize,
) -> Result<MessagePage, String> {
    Ok(state.storage.get_messages(&task_id, cursor, limit.min(250)))
}

#[tauri::command]
pub fn send_message(
    state: State<'_, AppState>,
    task_id: String,
    text: String,
    attachments: Option<Vec<String>>,
) -> Result<ChatItem, String> {
    if let Some(task) = state.storage.get_task(&task_id) {
        let _ = ShadowGitCheckpointer::create_checkpoint(&task.project_dir, &task_id, 0);
    }
    let user_msg = state
        .storage
        .append_user_message(&task_id, text.clone(), attachments.clone())?;
    state
        .sessions
        .send_turn(&task_id, &text, attachments.as_deref())?;
    Ok(user_msg)
}

#[tauri::command]
pub fn respond_approval(
    state: State<'_, AppState>,
    task_id: String,
    approval_id: String,
    allow: bool,
) -> Result<(), String> {
    state
        .sessions
        .respond_approval(&task_id, &approval_id, allow)
}

#[tauri::command]
pub fn stop_task(state: State<'_, AppState>, task_id: String) -> Result<(), String> {
    state.sessions.stop_turn(&task_id)
}

#[tauri::command]
pub fn rollback_last_turn(
    state: State<'_, AppState>,
    task_id: String,
) -> Result<TaskSummary, String> {
    let task = state
        .storage
        .get_task(&task_id)
        .ok_or_else(|| format!("task not found: {task_id}"))?;
    ShadowGitCheckpointer::rollback_latest(&task.project_dir, &task_id)?;
    Ok(task)
}

#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("Only http/https preview URLs are permitted".into());
    }
    Command::new("/usr/bin/open")
        .arg(&url)
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn get_metrics(state: State<'_, AppState>) -> Result<SystemMetrics, String> {
    let app_pid = std::process::id();
    let cli_pids = state.sessions.active_cli_pids();
    Ok(TelemetryCollector::sample(app_pid, &cli_pids))
}
