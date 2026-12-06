//! Read-only bridge to native local CLI session stores (Codex, Claude Code, Antigravity).
//! Never mutates external CLI databases or transcripts; parses transcripts lazily on open.

use crate::protocol::{
    ChatItem, CliType, MessagePage, MessageRole, TaskStatus, TaskSummary, ToolActivityCard,
    ToolRunStatus,
};
use crate::storage::{distill_session_title, now_ms};
use rusqlite::{Connection, OpenFlags};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::time::Duration;

const DEFAULT_WINDOW_DAYS: u64 = 180;
const MAX_PER_PROVIDER: usize = 80;
const MAX_TRANSCRIPT_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct ExternalSession {
    pub task_id: String,
    pub session_id: String,
    pub cli_type: CliType,
    pub title: String,
    pub project_dir: String,
    pub updated_at: u64,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub transcript_path: Option<PathBuf>,
}

impl ExternalSession {
    pub fn into_summary(self) -> TaskSummary {
        TaskSummary {
            task_id: self.task_id,
            title: self.title,
            project_dir: self.project_dir,
            cli_type: self.cli_type,
            status: TaskStatus::Idle,
            updated_at: self.updated_at,
            preview_url: None,
            last_summary: None,
            model: self.model,
            effort: self.effort,
            fast_mode: false,
            external: true,
        }
    }
}

pub fn make_external_id(cli: CliType, session_id: &str) -> String {
    let prefix = match cli {
        CliType::Codex => "codex",
        CliType::Claude => "claude",
        CliType::Agy => "agy",
        CliType::GrokBuild => "grok",
    };
    format!("ext:{prefix}:{session_id}")
}

pub fn parse_external_id(task_id: &str) -> Option<(CliType, &str)> {
    let rest = task_id.strip_prefix("ext:")?;
    let (kind, sid) = rest.split_once(':')?;
    if sid.is_empty() {
        return None;
    }
    let cli = match kind {
        "codex" => CliType::Codex,
        "claude" => CliType::Claude,
        "agy" => CliType::Agy,
        _ => return None,
    };
    Some((cli, sid))
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from)
}

fn is_home_dir(path: &str, home: &Path) -> bool {
    let p = path.trim().trim_end_matches('/');
    let h = home.to_string_lossy();
    let h = h.trim_end_matches('/');
    !h.is_empty() && p == h
}

fn is_temp_dir(trimmed: &str) -> bool {
    trimmed == "/"
        || trimmed.starts_with("/tmp")
        || trimmed.starts_with("/private/tmp")
        || trimmed.starts_with("/private/var/folders")
        || trimmed.starts_with("/var/folders")
        || trimmed.contains("scratch-workspaces")
}

/// Returns `Some("")` for no-project sessions (empty / `$HOME`), `Some(dir)` for real project dirs,
/// or `None` for throwaway temp/deleted directories that should be skipped.
fn classify_project_dir(raw: &str, home: &Path) -> Option<String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() || is_home_dir(trimmed, home) {
        return Some(String::new());
    }
    if !trimmed.starts_with('/') || is_temp_dir(trimmed) || !Path::new(trimmed).is_dir() {
        return None;
    }
    Some(trimmed.to_owned())
}

fn open_ro_sqlite(path: &Path) -> Option<Connection> {
    if !path.is_file() {
        return None;
    }
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()?;
    let _ = conn.busy_timeout(Duration::from_millis(200));
    Some(conn)
}

fn latest_codex_state_db(home: &Path) -> Option<PathBuf> {
    let codex = home.join(".codex");
    let entries = fs::read_dir(&codex).ok()?;
    let mut best: Option<(u32, PathBuf)> = None;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(s) = name.to_str() else { continue };
        let Some(num) = s
            .strip_prefix("state_")
            .and_then(|r| r.strip_suffix(".sqlite"))
            .and_then(|n| n.parse::<u32>().ok())
        else {
            continue;
        };
        if best.as_ref().is_none_or(|(b, _)| num > *b) {
            best = Some((num, entry.path()));
        }
    }
    best.map(|(_, p)| p)
}

fn discover_codex(home: &Path, cutoff_ms: u64) -> Vec<ExternalSession> {
    let Some(db_path) = latest_codex_state_db(home) else {
        return vec![];
    };
    let Some(conn) = open_ro_sqlite(&db_path) else {
        return vec![];
    };
    let Ok(mut stmt) = conn.prepare(
        "SELECT id, title, first_user_message, cwd,
                COALESCE(updated_at_ms, updated_at * 1000) AS ts,
                model, reasoning_effort, rollout_path
         FROM threads
         WHERE archived = 0
           AND (has_user_event = 1 OR preview <> '')
           AND COALESCE(updated_at_ms, updated_at * 1000) >= ?1
         ORDER BY ts DESC
         LIMIT ?2",
    ) else {
        return vec![];
    };
    let Ok(rows) = stmt.query_map(rusqlite::params![cutoff_ms as i64, MAX_PER_PROVIDER as i64], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, i64>(4)?,
            r.get::<_, Option<String>>(5)?,
            r.get::<_, Option<String>>(6)?,
            r.get::<_, String>(7)?,
        ))
    }) else {
        return vec![];
    };
    let mut out = Vec::new();
    for row in rows.flatten() {
        let (sid, raw_title, first_msg, cwd, ts, model, effort, rollout) = row;
        let Some(project_dir) = classify_project_dir(&cwd, home) else {
            continue;
        };
        let source = if !raw_title.trim().is_empty() {
            raw_title.as_str()
        } else {
            first_msg.as_str()
        };
        let title = distill_session_title(source);
        if title.is_empty() {
            continue;
        }
        let rollout_path = PathBuf::from(&rollout);
        out.push(ExternalSession {
            task_id: make_external_id(CliType::Codex, &sid),
            session_id: sid,
            cli_type: CliType::Codex,
            title,
            project_dir,
            updated_at: ts.max(0) as u64,
            model: model.filter(|s| !s.trim().is_empty()),
            effort: effort.filter(|s| !s.trim().is_empty()),
            transcript_path: rollout_path.is_file().then_some(rollout_path),
        });
    }
    out
}

fn percent_decode_path(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// Parses UTC timestamps like `2026-12-06 09:26:51.962+00:00` or `2026-12-06T09:26:51Z` to epoch ms.
pub(crate) fn parse_iso_utc_ms(s: &str) -> Option<u64> {
    let s = s.trim();
    if s.len() < 19 {
        return None;
    }
    let b = s.as_bytes();
    let year: i64 = s.get(0..4)?.parse().ok()?;
    let month: i64 = s.get(5..7)?.parse().ok()?;
    let day: i64 = s.get(8..10)?.parse().ok()?;
    let hour: i64 = s.get(11..13)?.parse().ok()?;
    let min: i64 = s.get(14..16)?.parse().ok()?;
    let sec: i64 = s.get(17..19)?.parse().ok()?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    // Howard Hinnant's civil-from-days inverse algorithm.
    let y = year - if month <= 2 { 1 } else { 0 };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let m = month + if month > 2 { -3 } else { 9 };
    let doy = (153 * m + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    let mut secs = days * 86400 + hour * 3600 + min * 60 + sec;

    // Optional fractional seconds & offset (`+HH:MM` / `-HH:MM`).
    let mut ms: i64 = 0;
    let mut pos = 19;
    if pos < b.len() && b[pos] == b'.' {
        pos += 1;
        let start = pos;
        while pos < b.len() && b[pos].is_ascii_digit() {
            pos += 1;
        }
        let frac = &s[start..pos];
        let mut scale = 100i64;
        for ch in frac.bytes().take(3) {
            ms += (ch - b'0') as i64 * scale;
            scale /= 10;
        }
    }
    if pos < b.len() && (b[pos] == b'+' || b[pos] == b'-') && pos + 6 <= b.len() {
        let sign = if b[pos] == b'+' { 1 } else { -1 };
        if let (Ok(oh), Ok(om)) = (
            s[pos + 1..pos + 3].parse::<i64>(),
            s[pos + 4..pos + 6].parse::<i64>(),
        ) {
            secs -= sign * (oh * 3600 + om * 60);
        }
    }
    let total = secs * 1000 + ms;
    (total >= 0).then_some(total as u64)
}

/// Classifies an Antigravity conversation's workspace into `Some("")` (no project / outside-of-project),
/// `Some(dir)` (valid project directory), or `None` (temp/deleted scratch dir to hide).
fn agy_classify_project_dir(workspace_uris: &str, project_id: &str, home: &Path) -> Option<String> {
    let trimmed_uris = workspace_uris.trim();
    if project_id == "outside-of-project"
        || trimmed_uris.is_empty()
        || trimmed_uris == "[]"
        || trimmed_uris == "null"
    {
        return Some(String::new());
    }
    let Ok(list) = serde_json::from_str::<Vec<String>>(trimmed_uris) else {
        return Some(String::new());
    };
    if list.is_empty() {
        return Some(String::new());
    }
    for uri in list {
        let path = uri
            .strip_prefix("file://")
            .map(percent_decode_path)
            .unwrap_or(uri);
        if let Some(dir) = classify_project_dir(&path, home) {
            return Some(dir);
        }
    }
    None
}

fn agy_transcript_path(home: &Path, conv_id: &str) -> Option<PathBuf> {
    let logs = home
        .join(".gemini/antigravity/brain")
        .join(conv_id)
        .join(".system_generated/logs");
    let full = logs.join("transcript_full.jsonl");
    if full
        .metadata()
        .is_ok_and(|m| m.is_file() && m.len() > 0 && m.len() <= MAX_TRANSCRIPT_BYTES)
    {
        return Some(full);
    }
    let compact = logs.join("transcript.jsonl");
    compact
        .metadata()
        .is_ok_and(|m| m.is_file() && m.len() > 0)
        .then_some(compact)
}

fn discover_agy(home: &Path, cutoff_ms: u64) -> Vec<ExternalSession> {
    let db_path = home.join(".gemini/antigravity/conversation_summaries.db");
    let Some(conn) = open_ro_sqlite(&db_path) else {
        return vec![];
    };
    let Ok(mut stmt) = conn.prepare(
        "SELECT conversation_id, title, preview, workspace_uris, project_id, last_modified_time
         FROM conversation_summaries
         WHERE parent_conversation_id = '' AND step_count > 0
         ORDER BY last_modified_time DESC
         LIMIT ?1",
    ) else {
        return vec![];
    };
    let Ok(rows) = stmt.query_map([MAX_PER_PROVIDER as i64], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, String>(4)?,
            r.get::<_, String>(5)?,
        ))
    }) else {
        return vec![];
    };
    let mut out = Vec::new();
    for row in rows.flatten() {
        let (conv_id, raw_title, preview, uris, project_id, modified) = row;
        let Some(ts) = parse_iso_utc_ms(&modified) else {
            continue;
        };
        if ts < cutoff_ms {
            continue;
        }
        let Some(project_dir) = agy_classify_project_dir(&uris, &project_id, home) else {
            continue;
        };
        let source = if !raw_title.trim().is_empty() {
            raw_title.as_str()
        } else {
            preview.as_str()
        };
        let title = distill_session_title(source);
        if title.is_empty() {
            continue;
        }
        let transcript_path = agy_transcript_path(home, &conv_id);
        out.push(ExternalSession {
            task_id: make_external_id(CliType::Agy, &conv_id),
            session_id: conv_id,
            cli_type: CliType::Agy,
            title,
            project_dir,
            updated_at: ts,
            model: None,
            effort: None,
            transcript_path,
        });
    }
    out
}

fn encode_claude_project_dir(cwd: &str) -> String {
    cwd.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' {
                c
            } else {
                '-'
            }
        })
        .collect()
}

fn find_claude_transcript(home: &Path, cwd: &str, session_id: &str) -> Option<PathBuf> {
    let encoded = encode_claude_project_dir(cwd);
    let direct = home
        .join(".claude/projects")
        .join(encoded)
        .join(format!("{session_id}.jsonl"));
    if direct.is_file() {
        return Some(direct);
    }
    None
}

fn discover_claude(home: &Path, cutoff_ms: u64) -> Vec<ExternalSession> {
    let hist = home.join(".claude/history.jsonl");
    let Ok(file) = File::open(&hist) else {
        return vec![];
    };
    struct Acc {
        project: String,
        title: String,
        updated_at: u64,
    }
    let mut by_id: HashMap<String, Acc> = HashMap::new();
    for line in BufReader::new(file).lines().map_while(Result::ok) {
        if line.trim().is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let Some(sid) = v.get("sessionId").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
            continue;
        };
        let Some(project) = v.get("project").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
            continue;
        };
        let ts = v.get("timestamp").and_then(Value::as_u64).unwrap_or(0);
        let display = v.get("display").and_then(Value::as_str).unwrap_or("").trim();
        let entry = by_id.entry(sid.to_owned()).or_insert_with(|| Acc {
            project: project.to_owned(),
            title: String::new(),
            updated_at: ts,
        });
        if ts > entry.updated_at {
            entry.updated_at = ts;
            entry.project = project.to_owned();
        }
        if entry.title.is_empty() && !display.is_empty() && !display.starts_with('/') {
            entry.title = distill_session_title(display);
        }
    }
    let mut out: Vec<ExternalSession> = by_id
        .into_iter()
        .filter_map(|(sid, acc)| {
            if acc.updated_at < cutoff_ms {
                return None;
            }
            let project_dir = classify_project_dir(&acc.project, home)?;
            let transcript_path = find_claude_transcript(home, &acc.project, &sid)?;
            if acc.title.is_empty() {
                return None;
            }
            Some(ExternalSession {
                task_id: make_external_id(CliType::Claude, &sid),
                session_id: sid,
                cli_type: CliType::Claude,
                title: acc.title,
                project_dir,
                updated_at: acc.updated_at,
                model: None,
                effort: None,
                transcript_path: Some(transcript_path),
            })
        })
        .collect();
    out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    out.truncate(MAX_PER_PROVIDER);
    out
}

pub fn discover_recent_sessions() -> Vec<ExternalSession> {
    let Some(home) = home_dir() else {
        return vec![];
    };
    let cutoff = now_ms().saturating_sub(DEFAULT_WINDOW_DAYS * 86_400_000);
    let mut all = Vec::new();
    all.extend(discover_codex(&home, cutoff));
    all.extend(discover_agy(&home, cutoff));
    all.extend(discover_claude(&home, cutoff));
    all.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    all
}

pub fn merge_with_local_tasks(
    mut local: Vec<TaskSummary>,
    known_sessions: Vec<(CliType, String)>,
) -> Vec<TaskSummary> {
    let known: HashSet<(CliType, String)> = known_sessions.into_iter().collect();
    for ext in discover_recent_sessions() {
        if known.contains(&(ext.cli_type, ext.session_id.clone())) {
            continue;
        }
        local.push(ext.into_summary());
    }
    local.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    local
}

pub fn find_external_session(task_id: &str) -> Option<ExternalSession> {
    let (cli, sid) = parse_external_id(task_id)?;
    let home = home_dir()?;
    match cli {
        CliType::Codex => {
            let conn = open_ro_sqlite(&latest_codex_state_db(&home)?)?;
            let (raw_title, first_msg, cwd, ts, model, effort, rollout): (
                String,
                String,
                String,
                i64,
                Option<String>,
                Option<String>,
                String,
            ) = conn
                .query_row(
                    "SELECT title, first_user_message, cwd, COALESCE(updated_at_ms, updated_at * 1000), model, reasoning_effort, rollout_path FROM threads WHERE id = ?1",
                    [sid],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)),
                )
                .ok()?;
            let source = if !raw_title.trim().is_empty() { raw_title.as_str() } else { first_msg.as_str() };
            let title = distill_session_title(source);
            let rp = PathBuf::from(rollout);
            let project_dir = classify_project_dir(&cwd, &home).unwrap_or_default();
            Some(ExternalSession {
                task_id: task_id.to_owned(),
                session_id: sid.to_owned(),
                cli_type: CliType::Codex,
                title: if title.is_empty() { "Codex".into() } else { title },
                project_dir,
                updated_at: ts.max(0) as u64,
                model: model.filter(|s| !s.trim().is_empty()),
                effort: effort.filter(|s| !s.trim().is_empty()),
                transcript_path: rp.is_file().then_some(rp),
            })
        }
        CliType::Agy => {
            let conn = open_ro_sqlite(&home.join(".gemini/antigravity/conversation_summaries.db"))?;
            let (raw_title, preview, uris, project_id, modified): (
                String,
                String,
                String,
                String,
                String,
            ) = conn
                .query_row(
                    "SELECT title, preview, workspace_uris, project_id, last_modified_time FROM conversation_summaries WHERE conversation_id = ?1",
                    [sid],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                )
                .ok()?;
            let project_dir = agy_classify_project_dir(&uris, &project_id, &home).unwrap_or_default();
            let source = if !raw_title.trim().is_empty() { raw_title.as_str() } else { preview.as_str() };
            let title = distill_session_title(source);
            Some(ExternalSession {
                task_id: task_id.to_owned(),
                session_id: sid.to_owned(),
                cli_type: CliType::Agy,
                title: if title.is_empty() { "Antigravity".into() } else { title },
                project_dir,
                updated_at: parse_iso_utc_ms(&modified).unwrap_or_else(now_ms),
                model: None,
                effort: None,
                transcript_path: agy_transcript_path(&home, sid),
            })
        }
        CliType::Claude => discover_claude(&home, 0)
            .into_iter()
            .find(|s| s.session_id == sid),
        CliType::GrokBuild => None,
    }
}

pub fn read_external_messages(
    task_id: &str,
    cursor: Option<u64>,
    limit: usize,
) -> Result<MessagePage, String> {
    let Some(ext) = find_external_session(task_id) else {
        return Ok(MessagePage {
            items: vec![],
            next_cursor: None,
            total_count: 0,
        });
    };
    let all = match ext.transcript_path.as_deref() {
        Some(path) => match ext.cli_type {
            CliType::Codex => parse_codex_transcript(path),
            CliType::Claude => parse_claude_transcript(path),
            CliType::Agy => parse_agy_transcript(path),
            CliType::GrokBuild => vec![],
        },
        None => vec![],
    };
    Ok(paginate_items(all, cursor, limit.clamp(1, 250)))
}

fn paginate_items(items: Vec<ChatItem>, cursor: Option<u64>, limit: usize) -> MessagePage {
    let total_count = items.len();
    let end = match cursor {
        Some(c) => items.partition_point(|m| m.seq < c),
        None => items.len(),
    };
    let start = end.saturating_sub(limit);
    let page = items[start..end].to_vec();
    let next_cursor = (start > 0).then(|| page[0].seq);
    MessagePage {
        items: page,
        next_cursor,
        total_count,
    }
}

fn extract_text_parts(content: &Value) -> String {
    match content {
        Value::String(s) => s.clone(),
        Value::Array(arr) => {
            let mut out = String::new();
            for item in arr {
                let kind = item.get("type").and_then(Value::as_str).unwrap_or("");
                if matches!(kind, "text" | "Text" | "input_text" | "output_text" | "") {
                    if let Some(t) = item.get("text").and_then(Value::as_str) {
                        if !out.is_empty() && !t.is_empty() {
                            out.push('\n');
                        }
                        out.push_str(t);
                    }
                }
            }
            out
        }
        _ => String::new(),
    }
}

fn is_codex_injected_wrapper(text: &str) -> bool {
    let t = text.trim_start();
    t.starts_with("<app-context>")
        || t.starts_with("# AGENTS.md")
        || t.starts_with("<environment_context>")
        || t.starts_with("<INSTRUCTIONS>")
        || t.starts_with("<permissions instructions>")
}

fn parse_codex_transcript(path: &Path) -> Vec<ChatItem> {
    let Ok(file) = File::open(path) else {
        return vec![];
    };
    let mut from_events = Vec::new();
    let mut from_responses = Vec::new();

    for line in BufReader::new(file).lines().map_while(Result::ok) {
        if line.trim().is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let ts = v
            .get("timestamp")
            .and_then(Value::as_str)
            .and_then(parse_iso_utc_ms)
            .unwrap_or(0);
        match v.get("type").and_then(Value::as_str) {
            Some("event_msg") => {
                let Some(payload) = v.get("payload") else { continue };
                match payload.get("type").and_then(Value::as_str) {
                    Some("item_completed") => {
                        let Some(item) = payload.get("item") else { continue };
                        let role = match item.get("type").and_then(Value::as_str) {
                            Some("UserMessage") => MessageRole::User,
                            Some("AgentMessage") => MessageRole::Assistant,
                            _ => continue,
                        };
                        let text = item
                            .get("content")
                            .map(extract_text_parts)
                            .unwrap_or_default()
                            .trim()
                            .to_owned();
                        if !text.is_empty() {
                            from_events.push((role, text, ts));
                        }
                    }
                    Some("user_message") => {
                        if let Some(t) = payload.get("message").and_then(Value::as_str) {
                            let clean = t.trim().to_owned();
                            if !clean.is_empty() {
                                from_events.push((MessageRole::User, clean, ts));
                            }
                        }
                    }
                    Some("agent_message") => {
                        if let Some(t) = payload.get("message").and_then(Value::as_str) {
                            let clean = t.trim().to_owned();
                            if !clean.is_empty() {
                                from_events.push((MessageRole::Assistant, clean, ts));
                            }
                        }
                    }
                    _ => {}
                }
            }
            Some("response_item") => {
                let Some(payload) = v.get("payload") else { continue };
                if payload.get("type").and_then(Value::as_str) != Some("message") {
                    continue;
                }
                let role = match payload.get("role").and_then(Value::as_str) {
                    Some("user") => MessageRole::User,
                    Some("assistant") => MessageRole::Assistant,
                    _ => continue,
                };
                let text = payload
                    .get("content")
                    .map(extract_text_parts)
                    .unwrap_or_default()
                    .trim()
                    .to_owned();
                if !text.is_empty() && (role != MessageRole::User || !is_codex_injected_wrapper(&text)) {
                    from_responses.push((role, text, ts));
                }
            }
            _ => {}
        }
    }

    let chosen = if !from_events.is_empty() {
        from_events
    } else {
        from_responses
    };
    chosen
        .into_iter()
        .enumerate()
        .map(|(i, (role, text, created_at))| ChatItem {
            id: format!("ext-codex-{}", i + 1),
            seq: (i as u64) + 1,
            role,
            text,
            thinking: None,
            attachments: None,
            tools: None,
            approval: None,
            turn_summary: None,
            created_at,
        })
        .collect()
}

fn parse_claude_transcript(path: &Path) -> Vec<ChatItem> {
    let Ok(file) = File::open(path) else {
        return vec![];
    };
    let mut items: Vec<ChatItem> = Vec::new();
    let mut last_assistant_msg_id: Option<String> = None;

    for line in BufReader::new(file).lines().map_while(Result::ok) {
        if line.trim().is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if v.get("isSidechain").and_then(Value::as_bool) == Some(true)
            || v.get("isMeta").and_then(Value::as_bool) == Some(true)
        {
            continue;
        }
        let ts = v
            .get("timestamp")
            .and_then(Value::as_str)
            .and_then(parse_iso_utc_ms)
            .unwrap_or(0);
        let Some(msg) = v.get("message") else { continue };
        match v.get("type").and_then(Value::as_str) {
            Some("user") => {
                let text = msg
                    .get("content")
                    .map(extract_text_parts)
                    .unwrap_or_default()
                    .trim()
                    .to_owned();
                if text.is_empty() || text.starts_with("<local-command") {
                    continue;
                }
                last_assistant_msg_id = None;
                let seq = (items.len() as u64) + 1;
                items.push(ChatItem {
                    id: format!("ext-claude-{seq}"),
                    seq,
                    role: MessageRole::User,
                    text,
                    thinking: None,
                    attachments: None,
                    tools: None,
                    approval: None,
                    turn_summary: None,
                    created_at: ts,
                });
            }
            Some("assistant") => {
                let msg_id = msg
                    .get("id")
                    .and_then(Value::as_str)
                    .map(str::to_owned);
                let mut text_chunk = String::new();
                let mut think_chunk = String::new();
                let mut tools: Vec<ToolActivityCard> = Vec::new();
                if let Some(arr) = msg.get("content").and_then(Value::as_array) {
                    for b in arr {
                        match b.get("type").and_then(Value::as_str) {
                            Some("text") => {
                                if let Some(t) = b.get("text").and_then(Value::as_str) {
                                    text_chunk.push_str(t);
                                }
                            }
                            Some("thinking") => {
                                if let Some(t) = b.get("thinking").and_then(Value::as_str) {
                                    think_chunk.push_str(t);
                                }
                            }
                            Some("tool_use") => {
                                let name = b.get("name").and_then(Value::as_str).unwrap_or("Tool");
                                let tid = b.get("id").and_then(Value::as_str).unwrap_or("tool");
                                tools.push(ToolActivityCard {
                                    tool_id: tid.to_owned(),
                                    action_label: name.to_owned(),
                                    status: ToolRunStatus::Done,
                                    tail_lines: vec![],
                                    log_file_path: None,
                                });
                            }
                            _ => {}
                        }
                    }
                }
                if text_chunk.trim().is_empty() && think_chunk.trim().is_empty() && tools.is_empty() {
                    continue;
                }
                let same_as_prev = msg_id.is_some() && msg_id == last_assistant_msg_id;
                if same_as_prev {
                    if let Some(prev) = items.last_mut() {
                        if !text_chunk.is_empty() {
                            if !prev.text.is_empty() {
                                prev.text.push('\n');
                            }
                            prev.text.push_str(&text_chunk);
                        }
                        if !think_chunk.is_empty() {
                            let t = prev.thinking.get_or_insert_with(String::new);
                            t.push_str(&think_chunk);
                        }
                        if !tools.is_empty() {
                            prev.tools.get_or_insert_with(Vec::new).extend(tools);
                        }
                        continue;
                    }
                }
                last_assistant_msg_id = msg_id;
                let seq = (items.len() as u64) + 1;
                items.push(ChatItem {
                    id: format!("ext-claude-{seq}"),
                    seq,
                    role: MessageRole::Assistant,
                    text: text_chunk,
                    thinking: (!think_chunk.is_empty()).then_some(think_chunk),
                    attachments: None,
                    tools: (!tools.is_empty()).then_some(tools),
                    approval: None,
                    turn_summary: None,
                    created_at: ts,
                });
            }
            _ => {}
        }
    }
    items
}

fn unwrap_agy_user_request(raw: &str) -> String {
    if let Some(start) = raw.find("<USER_REQUEST>") {
        let rest = &raw[start + "<USER_REQUEST>".len()..];
        let body = rest
            .find("</USER_REQUEST>")
            .map(|end| &rest[..end])
            .unwrap_or(rest);
        return body.trim().to_owned();
    }
    raw.trim().to_owned()
}

fn parse_agy_transcript(path: &Path) -> Vec<ChatItem> {
    let Ok(file) = File::open(path) else {
        return vec![];
    };
    let mut items: Vec<ChatItem> = Vec::new();
    for line in BufReader::new(file).lines().map_while(Result::ok) {
        if line.trim().is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let ts = v
            .get("created_at")
            .and_then(Value::as_str)
            .and_then(parse_iso_utc_ms)
            .unwrap_or(0);
        match v.get("type").and_then(Value::as_str) {
            Some("USER_INPUT") => {
                let raw = v.get("content").and_then(Value::as_str).unwrap_or("");
                let clean = unwrap_agy_user_request(raw);
                if clean.is_empty() {
                    continue;
                }
                let seq = (items.len() as u64) + 1;
                items.push(ChatItem {
                    id: format!("ext-agy-{seq}"),
                    seq,
                    role: MessageRole::User,
                    text: clean,
                    thinking: None,
                    attachments: None,
                    tools: None,
                    approval: None,
                    turn_summary: None,
                    created_at: ts,
                });
            }
            Some("PLANNER_RESPONSE") => {
                let content = v
                    .get("content")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("");
                let thinking = v
                    .get("thinking")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                if content.is_empty() {
                    continue;
                }
                if let Some(prev) = items.last_mut().filter(|m| m.role == MessageRole::Assistant) {
                    prev.text.push_str("\n\n");
                    prev.text.push_str(content);
                    if let Some(th) = thinking {
                        let buf = prev.thinking.get_or_insert_with(String::new);
                        if !buf.is_empty() {
                            buf.push_str("\n\n");
                        }
                        buf.push_str(th);
                    }
                    continue;
                }
                let seq = (items.len() as u64) + 1;
                items.push(ChatItem {
                    id: format!("ext-agy-{seq}"),
                    seq,
                    role: MessageRole::Assistant,
                    text: content.to_owned(),
                    thinking: thinking.map(str::to_owned),
                    attachments: None,
                    tools: None,
                    approval: None,
                    turn_summary: None,
                    created_at: ts,
                });
            }
            _ => {}
        }
    }
    items
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_iso_utc_and_unwraps_agy_user_request() {
        assert_eq!(
            parse_iso_utc_ms("2026-12-06T09:00:00Z"),
            parse_iso_utc_ms("2026-12-06 09:00:00.000+00:00")
        );
        assert_eq!(
            unwrap_agy_user_request(
                "<USER_REQUEST>\n帮我看下这个仓库\n</USER_REQUEST>\n<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>"
            ),
            "帮我看下这个仓库"
        );
        assert_eq!(
            parse_external_id("ext:codex:019c-abc"),
            Some((CliType::Codex, "019c-abc"))
        );
        assert_eq!(parse_external_id("task-123"), None);
    }

    #[test]
    fn parses_agy_and_codex_transcript_samples() {
        let tmp = tempfile::tempdir().unwrap();
        let agy_file = tmp.path().join("agy.jsonl");
        fs::write(
            &agy_file,
            concat!(
                r#"{"type":"USER_INPUT","created_at":"2026-12-06T09:00:00Z","content":"<USER_REQUEST>\nHello Agy\n</USER_REQUEST>"}"#,
                "\n",
                r#"{"type":"PLANNER_RESPONSE","created_at":"2026-12-06T09:00:03Z","thinking":"plan","content":"Hi there!"}"#,
                "\n"
            ),
        )
        .unwrap();
        let msgs = parse_agy_transcript(&agy_file);
        assert_eq!(msgs.len(), 2);
        assert_eq!(msgs[0].role, MessageRole::User);
        assert_eq!(msgs[0].text, "Hello Agy");
        assert_eq!(msgs[1].role, MessageRole::Assistant);
        assert_eq!(msgs[1].text, "Hi there!");
        assert_eq!(msgs[1].thinking.as_deref(), Some("plan"));

        let codex_file = tmp.path().join("codex.jsonl");
        fs::write(
            &codex_file,
            concat!(
                r#"{"timestamp":"2026-12-06T09:00:00Z","type":"event_msg","payload":{"type":"item_completed","item":{"type":"UserMessage","content":[{"type":"text","text":"Fix bug"}]}}}"#,
                "\n",
                r#"{"timestamp":"2026-12-06T09:00:05Z","type":"event_msg","payload":{"type":"item_completed","item":{"type":"AgentMessage","content":[{"type":"Text","text":"Done."}]}}}"#,
                "\n"
            ),
        )
        .unwrap();
        let cmsgs = parse_codex_transcript(&codex_file);
        assert_eq!(cmsgs.len(), 2);
        assert_eq!(cmsgs[0].text, "Fix bug");
        assert_eq!(cmsgs[1].text, "Done.");
    }
}
