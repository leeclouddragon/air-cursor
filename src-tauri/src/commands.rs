//! Thin Tauri IPC forwarding layer (delegates all business logic to `storage` / `sessions` / `telemetry`).

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::State;

use crate::cli_sessions;
use crate::git;
use crate::process::SessionPool;
use crate::protocol::{
    AutomationJob, ChatItem, CliInfo, CliType, CustomizationItem, CustomizationKind, ExecutionMode,
    GitRepoStatus, LocalSkill, MessagePage, SystemMetrics, TaskSummary, UsageOverview,
};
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
#[allow(clippy::too_many_arguments)]
pub async fn create_task(
    state: State<'_, AppState>,
    project_dir: String,
    cli_type: CliType,
    title: Option<String>,
    model: Option<String>,
    effort: Option<String>,
    fast_mode: Option<bool>,
    execution_mode: Option<ExecutionMode>,
) -> Result<TaskSummary, String> {
    state
        .sessions
        .create_task_with_config(
            project_dir,
            cli_type,
            title,
            model,
            effort,
            fast_mode.unwrap_or(false),
            execution_mode.unwrap_or_default(),
        )
        .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn update_task_config(
    state: State<'_, AppState>,
    task_id: String,
    model: Option<String>,
    effort: Option<String>,
    fast_mode: Option<bool>,
    execution_mode: Option<ExecutionMode>,
) -> Result<TaskSummary, String> {
    state
        .sessions
        .update_task_config(
            &task_id,
            model,
            effort,
            fast_mode.unwrap_or(false),
            execution_mode,
        )
        .await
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
            let candidate = expand_home_path(&path)
                .ok_or_else(|| orig_err.clone())?
                .canonicalize()
                .map_err(|_| orig_err.clone())?;
            if is_allowed_local_path(&state, &candidate) {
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
pub async fn get_provider_usage(force: Option<bool>) -> Result<UsageOverview, String> {
    use std::sync::{Mutex, OnceLock};
    static CACHE: OnceLock<Mutex<Option<(u64, UsageOverview)>>> = OnceLock::new();
    const TTL_MS: u64 = 30_000;

    let now = crate::storage::now_ms();
    if !force.unwrap_or(false) {
        if let Some((ts, cached)) = CACHE.get_or_init(|| Mutex::new(None)).lock().ok().and_then(|g| g.clone()) {
            if now.saturating_sub(ts) < TTL_MS {
                return Ok(cached);
            }
        }
    }

    let fresh = tokio::task::spawn_blocking(cli_sessions::collect_provider_usage)
        .await
        .map_err(|e| e.to_string())?;
    if let Ok(mut guard) = CACHE.get_or_init(|| Mutex::new(None)).lock() {
        *guard = Some((crate::storage::now_ms(), fresh.clone()));
    }
    Ok(fresh)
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
    found.sort_by_key(|a| std::cmp::Reverse(a.0));
    found.into_iter().take(24).map(|(_, p)| p).collect()
}

fn expand_home_path(raw: &str) -> Option<PathBuf> {
    let trimmed = raw.trim().strip_prefix("file://").unwrap_or(raw.trim());
    if let Some(rest) = trimmed.strip_prefix("~/") {
        let home = std::env::var_os("HOME")?;
        return Some(PathBuf::from(home).join(rest));
    }
    (!trimmed.is_empty()).then(|| PathBuf::from(trimmed))
}

fn should_skip_walk_dir(name: &str) -> bool {
    matches!(
        name,
        ".git"
            | "node_modules"
            | "target"
            | "dist"
            | "build"
            | ".next"
            | ".svelte-kit"
            | ".venv"
            | "venv"
            | "__pycache__"
            | ".cache"
            | ".turbo"
            | "vendor"
    ) || name.ends_with(".app")
}

fn walk_project_files(
    root: &Path,
    dir: &Path,
    depth: usize,
    out: &mut Vec<String>,
    limit: usize,
) {
    if depth > 7 || out.len() >= limit {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut subdirs = Vec::new();
    for entry in entries.flatten() {
        if out.len() >= limit {
            return;
        }
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        if name_str == ".DS_Store" {
            continue;
        }
        let path = entry.path();
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        if ft.is_dir() {
            if !should_skip_walk_dir(name_str) {
                subdirs.push(path);
            }
        } else if ft.is_file() {
            if let Ok(rel) = path.strip_prefix(root) {
                if let Some(s) = rel.to_str() {
                    out.push(s.to_owned());
                }
            }
        }
    }
    for sub in subdirs {
        if out.len() >= limit {
            break;
        }
        walk_project_files(root, &sub, depth + 1, out, limit);
    }
}

fn fuzzy_rank_file(path: &str, query: &str) -> Option<u32> {
    if query.is_empty() {
        return Some(100 + path.len().min(200) as u32);
    }
    let lp = path.to_ascii_lowercase();
    let base = lp.rsplit('/').next().unwrap_or(&lp);
    if base.starts_with(query) {
        return Some(base.len() as u32);
    }
    if let Some(pos) = base.find(query) {
        return Some(200 + pos as u32 + base.len() as u32);
    }
    if let Some(pos) = lp.find(query) {
        return Some(500 + pos as u32 + lp.len() as u32);
    }
    // Subsequence match
    let mut qi = query.bytes().peekable();
    for b in lp.bytes() {
        if qi.peek().is_some_and(|&qb| qb == b) {
            qi.next();
        }
    }
    qi.peek().is_none().then_some(900 + lp.len() as u32)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_project_files(
    project_dir: String,
    query: Option<String>,
) -> Result<Vec<String>, String> {
    let Some(root) = expand_home_path(&project_dir).and_then(|p| p.canonicalize().ok()) else {
        return Ok(vec![]);
    };
    if !root.is_dir() {
        return Ok(vec![]);
    }
    let q = query.unwrap_or_default().trim().to_ascii_lowercase();
    tokio::task::spawn_blocking(move || {
        let mut all = Vec::with_capacity(512);
        walk_project_files(&root, &root, 0, &mut all, 2000);
        let mut ranked: Vec<(u32, String)> = all
            .into_iter()
            .filter_map(|p| fuzzy_rank_file(&p, &q).map(|score| (score, p)))
            .collect();
        ranked.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
        ranked.into_iter().take(40).map(|(_, p)| p).collect()
    })
    .await
    .map_err(|e| e.to_string())
}

fn parse_skill_markdown(path: &Path, fallback_name: &str, source: &str) -> Option<LocalSkill> {
    let raw = std::fs::read_to_string(path).ok()?;
    let mut name = String::new();
    let mut desc = String::new();
    let trimmed = raw.trim_start();
    if let Some(rest) = trimmed.strip_prefix("---") {
        if let Some((fm, _)) = rest.split_once("\n---") {
            for line in fm.lines() {
                let l = line.trim();
                if let Some(v) = l.strip_prefix("name:") {
                    name = v.trim().trim_matches(['"', '\'']).to_owned();
                } else if let Some(v) = l.strip_prefix("description:") {
                    desc = v.trim().trim_matches(['"', '\'']).to_owned();
                }
            }
        }
    }
    if name.is_empty() {
        name = fallback_name.to_owned();
    }
    if desc.is_empty() {
        desc = trimmed
            .lines()
            .map(str::trim)
            .find(|l| !l.is_empty() && !l.starts_with("---") && !l.starts_with('#'))
            .unwrap_or("")
            .to_owned();
    }
    if desc.chars().count() > 96 {
        desc = format!("{}…", desc.chars().take(95).collect::<String>());
    }
    (!name.is_empty()).then_some(LocalSkill {
        name,
        description: desc,
        source: source.to_owned(),
    })
}

fn scan_skills_dir(dir: &Path, source: &str, seen: &mut HashSet<String>, out: &mut Vec<LocalSkill>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() {
            let skill_md = p.join("SKILL.md");
            if skill_md.is_file() {
                let fallback = entry.file_name().to_string_lossy().into_owned();
                if let Some(skill) = parse_skill_markdown(&skill_md, &fallback, source) {
                    if seen.insert(skill.name.to_ascii_lowercase()) {
                        out.push(skill);
                    }
                }
            }
        } else if p.extension().and_then(|e| e.to_str()) == Some("md") {
            let fallback = p
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_owned();
            if fallback.eq_ignore_ascii_case("README") || fallback.is_empty() {
                continue;
            }
            if let Some(skill) = parse_skill_markdown(&p, &fallback, source) {
                if seen.insert(skill.name.to_ascii_lowercase()) {
                    out.push(skill);
                }
            }
        }
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_local_skills(project_dir: Option<String>) -> Result<Vec<LocalSkill>, String> {
    tokio::task::spawn_blocking(move || {
        let mut seen = HashSet::new();
        let mut out = Vec::new();
        if let Some(proj) = project_dir.as_deref().and_then(expand_home_path) {
            scan_skills_dir(&proj.join(".agents/skills"), "project", &mut seen, &mut out);
            scan_skills_dir(&proj.join(".claude/commands"), "project", &mut seen, &mut out);
            scan_skills_dir(&proj.join(".claude/skills"), "project", &mut seen, &mut out);
        }
        if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
            scan_skills_dir(&home.join(".agents/skills"), "skills", &mut seen, &mut out);
            scan_skills_dir(&home.join(".claude/skills"), "claude", &mut seen, &mut out);
            scan_skills_dir(&home.join(".claude/commands"), "claude", &mut seen, &mut out);
            scan_skills_dir(&home.join(".gemini/config/skills"), "agy", &mut seen, &mut out);
            scan_skills_dir(&home.join(".codex/prompts"), "codex", &mut seen, &mut out);
        }
        out.sort_by_key(|a| a.name.to_ascii_lowercase());
        out.truncate(80);
        out
    })
    .await
    .map_err(|e| e.to_string())
}

fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((n >> 6) & 63) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(n & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}

fn is_allowed_local_path(state: &AppState, candidate: &Path) -> bool {
    if state.storage.local_path(candidate).is_ok() {
        return true;
    }
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        for rel in [".air-cursor", ".agents", ".gemini", ".codex", ".claude", ".cursor"] {
            if let Ok(root) = home.join(rel).canonicalize() {
                if candidate.starts_with(&root) {
                    return true;
                }
            }
        }
    }
    if list_workspace_repos().into_iter().any(|r| {
        Path::new(&r)
            .canonicalize()
            .is_ok_and(|root| candidate.starts_with(&root))
    }) {
        return true;
    }
    cli_sessions::discover_recent_sessions().into_iter().any(|s| {
        !s.project_dir.is_empty()
            && Path::new(&s.project_dir)
                .canonicalize()
                .is_ok_and(|root| candidate.starts_with(&root))
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn read_local_image_data_url(
    state: State<'_, AppState>,
    path: String,
) -> Result<String, String> {
    let candidate = expand_home_path(&path)
        .ok_or_else(|| "invalid image path".to_string())?
        .canonicalize()
        .map_err(|e| e.to_string())?;
    let ext = candidate
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    let mime = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        _ => return Err("unsupported image format".into()),
    };
    if !is_allowed_local_path(&state, &candidate) {
        return Err("image path is outside allowed workspaces".into());
    }
    let meta = std::fs::metadata(&candidate).map_err(|e| e.to_string())?;
    if meta.len() > 15 * 1024 * 1024 {
        return Err("image exceeds 15 MiB preview limit".into());
    }
    tokio::task::spawn_blocking(move || {
        let bytes = std::fs::read(&candidate).map_err(|e| e.to_string())?;
        Ok::<String, String>(format!("data:{mime};base64,{}", encode_base64(&bytes)))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn read_local_text_file(
    state: State<'_, AppState>,
    path: String,
    max_bytes: Option<usize>,
) -> Result<String, String> {
    let candidate = expand_home_path(&path)
        .ok_or_else(|| "invalid file path".to_string())?
        .canonicalize()
        .map_err(|e| e.to_string())?;
    if !candidate.is_file() {
        return Err("target is not a regular file".into());
    }
    if !is_allowed_local_path(&state, &candidate) {
        return Err("file path is outside allowed workspaces".into());
    }
    let cap = max_bytes.unwrap_or(160 * 1024).min(256 * 1024);
    tokio::task::spawn_blocking(move || {
        let bytes = std::fs::read(&candidate).map_err(|e| e.to_string())?;
        let truncated = bytes.len() > cap;
        let slice = if truncated { &bytes[..cap] } else { &bytes[..] };
        let mut text = String::from_utf8_lossy(slice).into_owned();
        if truncated {
            text.push_str("\n\n[output truncated]");
        }
        Ok::<String, String>(text)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_git_status(project_dir: String) -> Result<GitRepoStatus, String> {
    tokio::task::spawn_blocking(move || git::inspect_repo(&project_dir))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_git_diff(project_dir: String, rel_path: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || git::read_file_diff(&project_dir, &rel_path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn git_discard_file(project_dir: String, rel_path: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || git::discard_file_change(&project_dir, &rel_path))
        .await
        .map_err(|e| e.to_string())?
}

fn push_rule_file(path: &Path, name: &str, source: &str, out: &mut Vec<CustomizationItem>) {
    if !path.is_file() {
        return;
    }
    let desc = std::fs::read_to_string(path)
        .ok()
        .and_then(|s| {
            s.lines()
                .map(str::trim)
                .find(|l| !l.is_empty() && !l.starts_with("---"))
                .map(|l| l.trim_start_matches('#').trim().chars().take(84).collect::<String>())
        })
        .unwrap_or_default();
    out.push(CustomizationItem {
        name: name.to_owned(),
        kind: CustomizationKind::Rule,
        description: desc,
        source: source.to_owned(),
        path: path.to_string_lossy().into_owned(),
    });
}

fn scan_mcp_json(path: &Path, source: &str, seen: &mut HashSet<String>, out: &mut Vec<CustomizationItem>) {
    let Ok(raw) = std::fs::read_to_string(path) else { return };
    let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else { return };
    let Some(map) = val.get("mcpServers").and_then(|v| v.as_object()) else { return };
    for (name, cfg) in map {
        if !seen.insert(format!("{source}:{name}")) {
            continue;
        }
        let desc = cfg
            .get("command")
            .and_then(|v| v.as_str())
            .or_else(|| cfg.get("url").and_then(|v| v.as_str()))
            .or_else(|| cfg.get("serverUrl").and_then(|v| v.as_str()))
            .unwrap_or("MCP server")
            .to_owned();
        out.push(CustomizationItem {
            name: name.clone(),
            kind: CustomizationKind::Mcp,
            description: desc,
            source: source.to_owned(),
            path: path.to_string_lossy().into_owned(),
        });
    }
}

fn scan_codex_mcp_toml(path: &Path, seen: &mut HashSet<String>, out: &mut Vec<CustomizationItem>) {
    let Ok(raw) = std::fs::read_to_string(path) else { return };
    for line in raw.lines() {
        let t = line.trim();
        if let Some(rest) = t.strip_prefix("[mcp_servers.").and_then(|s| s.strip_suffix(']')) {
            let name = rest.trim_matches(['"', '\'']).split('.').next().unwrap_or("");
            if !name.is_empty() && seen.insert(format!("codex:{name}")) {
                out.push(CustomizationItem {
                    name: name.to_owned(),
                    kind: CustomizationKind::Mcp,
                    description: "Codex MCP server".into(),
                    source: "codex".into(),
                    path: path.to_string_lossy().into_owned(),
                });
            }
        }
    }
}

fn scan_skill_items(dir: &Path, source: &str, seen: &mut HashSet<String>, out: &mut Vec<CustomizationItem>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() {
            let md = p.join("SKILL.md");
            if md.is_file() {
                let fb = entry.file_name().to_string_lossy().into_owned();
                if let Some(s) = parse_skill_markdown(&md, &fb, source) {
                    if seen.insert(s.name.to_ascii_lowercase()) {
                        out.push(CustomizationItem {
                            name: s.name,
                            kind: CustomizationKind::Skill,
                            description: s.description,
                            source: s.source,
                            path: md.to_string_lossy().into_owned(),
                        });
                    }
                }
            }
        } else if p.extension().and_then(|e| e.to_str()) == Some("md") {
            let fb = p.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_owned();
            if fb.is_empty() || fb.eq_ignore_ascii_case("README") {
                continue;
            }
            if let Some(s) = parse_skill_markdown(&p, &fb, source) {
                if seen.insert(s.name.to_ascii_lowercase()) {
                    out.push(CustomizationItem {
                        name: s.name,
                        kind: CustomizationKind::Skill,
                        description: s.description,
                        source: s.source,
                        path: p.to_string_lossy().into_owned(),
                    });
                }
            }
        }
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_customizations(
    project_dir: Option<String>,
) -> Result<Vec<CustomizationItem>, String> {
    tokio::task::spawn_blocking(move || {
        let mut out = Vec::new();
        let mut seen_skills = HashSet::new();
        let mut seen_mcp = HashSet::new();

        if let Some(proj) = project_dir.as_deref().and_then(expand_home_path) {
            push_rule_file(&proj.join("AGENTS.md"), "AGENTS.md", "project", &mut out);
            push_rule_file(&proj.join("CLAUDE.md"), "CLAUDE.md", "project", &mut out);
            push_rule_file(&proj.join(".cursorrules"), ".cursorrules", "project", &mut out);
            if let Ok(entries) = std::fs::read_dir(proj.join(".cursor/rules")) {
                for entry in entries.flatten() {
                    let p = entry.path();
                    if p.is_file() {
                        let name = entry.file_name().to_string_lossy().into_owned();
                        push_rule_file(&p, &name, "project", &mut out);
                    }
                }
            }
            scan_mcp_json(&proj.join(".mcp.json"), "project", &mut seen_mcp, &mut out);
            scan_skill_items(&proj.join(".agents/skills"), "project", &mut seen_skills, &mut out);
            scan_skill_items(&proj.join(".claude/skills"), "project", &mut seen_skills, &mut out);
            scan_skill_items(&proj.join(".claude/commands"), "project", &mut seen_skills, &mut out);
        }

        if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
            push_rule_file(&home.join(".gemini/GEMINI.md"), "GEMINI.md", "agy", &mut out);
            push_rule_file(&home.join(".claude/CLAUDE.md"), "CLAUDE.md", "claude", &mut out);
            push_rule_file(&home.join(".codex/AGENTS.md"), "AGENTS.md", "codex", &mut out);

            scan_mcp_json(&home.join(".claude.json"), "claude", &mut seen_mcp, &mut out);
            scan_mcp_json(&home.join(".gemini/antigravity/mcp_config.json"), "agy", &mut seen_mcp, &mut out);
            scan_mcp_json(&home.join(".gemini/antigravity-cli/settings.json"), "agy", &mut seen_mcp, &mut out);
            scan_codex_mcp_toml(&home.join(".codex/config.toml"), &mut seen_mcp, &mut out);

            scan_skill_items(&home.join(".agents/skills"), "skills", &mut seen_skills, &mut out);
            scan_skill_items(&home.join(".claude/skills"), "claude", &mut seen_skills, &mut out);
            scan_skill_items(&home.join(".gemini/config/skills"), "agy", &mut seen_skills, &mut out);
            scan_skill_items(&home.join(".codex/prompts"), "codex", &mut seen_skills, &mut out);
        }

        out
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub fn list_automations(state: State<'_, AppState>) -> Result<Vec<AutomationJob>, String> {
    state.storage.list_automations()
}

#[tauri::command(rename_all = "snake_case")]
pub fn save_automation(
    state: State<'_, AppState>,
    job: AutomationJob,
) -> Result<AutomationJob, String> {
    state.storage.save_automation(job)
}

#[tauri::command(rename_all = "snake_case")]
pub fn delete_automation(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.storage.delete_automation(&id)
}

pub(crate) async fn execute_automation_job(
    storage: &StorageEngine,
    sessions: &SessionPool,
    job: &AutomationJob,
) -> Result<TaskSummary, String> {
    let task = sessions
        .create_task_with_config(
            job.project_dir.clone(),
            job.cli_type,
            Some(job.name.clone()),
            None,
            None,
            false,
            ExecutionMode::Auto,
        )
        .await?;
    let _ = sessions
        .send_turn(&task.task_id, job.prompt.clone(), None)
        .await?;
    let _ = storage.mark_automation_ran(&job.id, crate::storage::now_ms(), &task.task_id);
    Ok(task)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn run_automation_now(
    state: State<'_, AppState>,
    id: String,
) -> Result<TaskSummary, String> {
    let job = state
        .storage
        .list_automations()?
        .into_iter()
        .find(|j| j.id == id)
        .ok_or_else(|| "automation not found".to_string())?;
    execute_automation_job(&state.storage, &state.sessions, &job).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn send_desktop_notification(title: String, body: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let t = title.chars().take(100).collect::<String>();
        let b = body.chars().take(240).collect::<String>();
        let _ = tokio::process::Command::new("/usr/bin/osascript")
            .args([
                "-e",
                "on run argv\ndisplay notification (item 2 of argv) with title (item 1 of argv)\nend run",
                "--",
                &t,
                &b,
            ])
            .output()
            .await;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn encode_base64_matches_rfc4648_vectors() {
        assert_eq!(encode_base64(b""), "");
        assert_eq!(encode_base64(b"f"), "Zg==");
        assert_eq!(encode_base64(b"fo"), "Zm8=");
        assert_eq!(encode_base64(b"foo"), "Zm9v");
        assert_eq!(encode_base64(b"foobar"), "Zm9vYmFy");
        assert_eq!(encode_base64(&[0x89, 0x50, 0x4e, 0x47]), "iVBORw==");
    }

    #[test]
    fn fuzzy_rank_file_prioritizes_basename_prefix_over_subsequence() {
        let prefix = fuzzy_rank_file("src/lib/Composer.svelte", "comp").unwrap();
        let mid_name = fuzzy_rank_file("src/lib/MyComposer.svelte", "comp").unwrap();
        let path_hit = fuzzy_rank_file("components/Button.svelte", "comp").unwrap();
        let subseq = fuzzy_rank_file("src/c_o_m_p.ts", "comp").unwrap();
        assert!(prefix < mid_name);
        assert!(mid_name < path_hit);
        assert!(path_hit < subseq);
        assert!(fuzzy_rank_file("src/App.svelte", "zzzz").is_none());
    }

    #[test]
    fn walk_project_files_skips_ignored_dirs_and_symlinks() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        fs::create_dir_all(root.join("src")).unwrap();
        fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        fs::create_dir_all(root.join(".git/objects")).unwrap();
        fs::create_dir_all(root.join("target/debug")).unwrap();
        fs::create_dir_all(root.join("AirCursor.app/Contents")).unwrap();
        fs::write(root.join("src/App.svelte"), "ok").unwrap();
        fs::write(root.join(".DS_Store"), "junk").unwrap();
        fs::write(root.join("node_modules/pkg/index.js"), "skip").unwrap();
        fs::write(root.join(".git/objects/abc"), "skip").unwrap();
        fs::write(root.join("target/debug/bin"), "skip").unwrap();
        fs::write(root.join("AirCursor.app/Contents/Info.plist"), "skip").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(root.join("src/App.svelte"), root.join("src/link.svelte")).unwrap();

        let mut out = Vec::new();
        walk_project_files(root, root, 0, &mut out, 100);
        assert_eq!(out, vec!["src/App.svelte"]);
    }

    #[test]
    fn parse_skill_markdown_and_scan_handle_frontmatter_utf8_truncation_and_dedup() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        fs::create_dir_all(root.join("deploy")).unwrap();
        let long_cn = "这是一个非常长的中文技能说明，用来验证超过九十六个字符时按字符边界安全截断而绝不会在多字节编码中间触发崩溃。".repeat(3);
        fs::write(
            root.join("deploy/SKILL.md"),
            format!("---\nname: \"deploy-prod\"\ndescription: '{long_cn}'\n---\n# Body\n"),
        )
        .unwrap();
        fs::write(root.join("README.md"), "# Ignore me\n").unwrap();
        fs::write(root.join("quick.md"), "# Heading\nFirst useful description line.\n").unwrap();
        fs::write(root.join("dup.md"), "---\nname: DEPLOY-PROD\ndescription: dup\n---\n").unwrap();

        let mut seen = HashSet::new();
        let mut out = Vec::new();
        scan_skills_dir(root, "project", &mut seen, &mut out);
        out.sort_by_key(|a| a.name.clone());

        assert_eq!(out.len(), 2);
        assert_eq!(out[0].name, "deploy-prod");
        assert!(out[0].description.ends_with('…'));
        assert!(out[0].description.chars().count() <= 96);
        assert_eq!(out[1].name, "quick");
        assert_eq!(out[1].description, "First useful description line.");
    }

    #[test]
    fn external_url_and_attachment_guards_reject_unsafe_inputs() {
        assert!(open_external_url("file:///etc/passwd".into()).is_err());
        assert!(open_external_url("javascript:alert(1)".into()).is_err());
        assert!(open_external_url("ssh://host".into()).is_err());

        let oversized = vec![0u8; 25 * 1024 * 1024 + 1];
        assert!(save_clipboard_attachment("big.png".into(), oversized).is_err());
    }

    #[test]
    fn expand_home_path_strips_file_scheme_and_rejects_blank() {
        assert!(expand_home_path("   ").is_none());
        assert_eq!(
            expand_home_path("file:///tmp/demo.png"),
            Some(PathBuf::from("/tmp/demo.png"))
        );
    }
}
