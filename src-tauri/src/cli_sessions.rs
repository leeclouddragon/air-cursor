//! Read-only bridge to native local CLI session stores (Codex, Claude Code, Antigravity).
//! Never mutates external CLI databases or transcripts; parses transcripts lazily on open.

use crate::protocol::{
    ChangedFile, ChatItem, CliType, ExecutionMode, MessagePage, MessageRole, ProviderUsage,
    QuotaLimit, StepStatus, TaskStatus, TaskStep, TaskSummary, ToolActivityCard, ToolRunStatus,
    TurnSummaryCard, UsageOverview, UsageWindow,
};
use crate::storage::{distill_session_title, now_ms};
use rusqlite::{Connection, OpenFlags};
use serde_json::Value;
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::time::Duration;

const DEFAULT_WINDOW_DAYS: u64 = 180;
const MAX_PER_PROVIDER: usize = 80;
const MAX_TRANSCRIPT_BYTES: u64 = 16 * 1024 * 1024;
const MAX_TAIL_LINES: usize = 12;
const MAX_TAIL_LINE_CHARS: usize = 160;
const MAX_TOOLS_PER_TURN: usize = 120;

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
            execution_mode: ExecutionMode::Default,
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
    let _ = conn.busy_timeout(Duration::from_millis(500));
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

const AGY_DATA_DIRS: &[&str] = &[".gemini/antigravity-cli", ".gemini/antigravity"];

/// Returns `true` only when `agy --conversation <session_id>` can actually find the trajectory
/// inside `~/.gemini/antigravity-cli/conversations/`. Antigravity Desktop stores its own `.db`
/// files under `~/.gemini/antigravity/conversations/`, which `agy` CLI cannot resume directly.
pub(crate) fn agy_cli_has_conversation_in(home: &Path, session_id: &str) -> bool {
    let trimmed = session_id.trim();
    if trimmed.is_empty()
        || trimmed == "."
        || trimmed == ".."
        || trimmed.contains('/')
        || trimmed.contains('\\')
    {
        return false;
    }
    home.join(".gemini/antigravity-cli/conversations")
        .join(format!("{trimmed}.db"))
        .is_file()
}

fn agy_transcript_path_in_root(root: &Path, conv_id: &str) -> Option<PathBuf> {
    let logs = root.join("brain").join(conv_id).join(".system_generated/logs");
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

fn agy_transcript_path(home: &Path, conv_id: &str) -> Option<PathBuf> {
    agy_transcript_path_in_root(&home.join(".gemini/antigravity-cli"), conv_id)
}

fn discover_agy(home: &Path, cutoff_ms: u64) -> Vec<ExternalSession> {
    let db_path = home.join(".gemini/antigravity-cli/conversation_summaries.db");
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
    let Ok(rows) = stmt.query_map([(MAX_PER_PROVIDER * 3) as i64], |r| {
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
        if !agy_cli_has_conversation_in(home, &conv_id) {
            continue;
        }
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
        if out.len() >= MAX_PER_PROVIDER {
            break;
        }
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
    out.sort_by_key(|a| std::cmp::Reverse(a.updated_at));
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
    all.sort_by_key(|a| std::cmp::Reverse(a.updated_at));
    all
}

pub fn merge_with_local_tasks(
    mut local: Vec<TaskSummary>,
    known_sessions: Vec<(CliType, String)>,
) -> Vec<TaskSummary> {
    let known: HashSet<(CliType, String)> = known_sessions.into_iter().collect();
    let known_task_ids: HashSet<String> = local.iter().map(|t| t.task_id.clone()).collect();
    for ext in discover_recent_sessions() {
        if known_task_ids.contains(&ext.task_id)
            || known.contains(&(ext.cli_type, ext.session_id.clone()))
        {
            continue;
        }
        local.push(ext.into_summary());
    }
    local.sort_by_key(|a| std::cmp::Reverse(a.updated_at));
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
            if !agy_cli_has_conversation_in(&home, sid) {
                return None;
            }
            let conn =
                open_ro_sqlite(&home.join(".gemini/antigravity-cli/conversation_summaries.db"))?;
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
            let project_dir =
                agy_classify_project_dir(&uris, &project_id, &home).unwrap_or_default();
            let source = if !raw_title.trim().is_empty() {
                raw_title.as_str()
            } else {
                preview.as_str()
            };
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

fn truncate_chars(s: &str, max: usize) -> String {
    let mut chars = s.chars();
    let head: String = chars.by_ref().take(max).collect();
    if chars.next().is_some() {
        format!("{head}…")
    } else {
        head
    }
}

fn first_line_trimmed(s: &str) -> String {
    s.lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("")
        .to_owned()
}

fn first_meaningful_cmd_line(s: &str) -> String {
    let meaningful = s.lines().map(str::trim).find(|l| {
        !l.is_empty()
            && !l.starts_with('#')
            && !l.starts_with("set -")
            && !l.starts_with("set +")
            && !l.starts_with("shopt ")
    });
    meaningful
        .map(str::to_owned)
        .unwrap_or_else(|| first_line_trimmed(s))
}

fn short_basename(raw: &str) -> String {
    let clean = raw
        .trim()
        .strip_prefix("file://")
        .map(percent_decode_path)
        .unwrap_or_else(|| raw.trim().to_owned());
    let clean = clean.trim_end_matches('/');
    Path::new(clean)
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| !n.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| clean.to_owned())
}

fn unquote_json_string(v: &Value) -> String {
    match v {
        Value::String(s) => serde_json::from_str::<String>(s).unwrap_or_else(|_| s.clone()),
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => b.to_string(),
        _ => String::new(),
    }
}

fn tail_lines_from_text(raw: &str) -> Vec<String> {
    let mut filtered: Vec<String> = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim_end_matches('\r');
        let check = trimmed.trim();
        if check.is_empty()
            || check.starts_with("Created At:")
            || check.starts_with("Completed At:")
            || check == "Command output:"
            || check == "Output:"
        {
            continue;
        }
        filtered.push(truncate_chars(trimmed, MAX_TAIL_LINE_CHARS));
    }
    if filtered.len() > MAX_TAIL_LINES {
        filtered.split_off(filtered.len() - MAX_TAIL_LINES)
    } else {
        filtered
    }
}

fn ensure_assistant_turn(
    items: &mut Vec<ChatItem>,
    prefix: &str,
    ts: u64,
    split_if_has_text: bool,
) -> usize {
    let reuse = matches!(items.last(), Some(m) if m.role == MessageRole::Assistant && (!split_if_has_text || m.text.is_empty()));
    if reuse {
        return items.len() - 1;
    }
    let seq = (items.len() as u64) + 1;
    items.push(ChatItem {
        id: format!("ext-{prefix}-{seq}"),
        seq,
        role: MessageRole::Assistant,
        text: String::new(),
        thinking: None,
        thinking_ms: None,
        attachments: None,
        tools: None,
        steps: None,
        approval: None,
        turn_summary: None,
        created_at: ts,
    });
    items.len() - 1
}

fn push_thinking(item: &mut ChatItem, chunk: &str) {
    let clean = chunk.trim();
    if clean.is_empty() {
        return;
    }
    let buf = item.thinking.get_or_insert_with(String::new);
    if !buf.is_empty() {
        buf.push_str("\n\n");
    }
    buf.push_str(clean);
}

fn push_tool(item: &mut ChatItem, card: ToolActivityCard) -> Option<usize> {
    let tools = item.tools.get_or_insert_with(Vec::new);
    if tools.len() >= MAX_TOOLS_PER_TURN {
        return None;
    }
    tools.push(card);
    Some(tools.len() - 1)
}

fn record_changed_file(item: &mut ChatItem, path: &str) {
    let clean = path
        .trim()
        .strip_prefix("file://")
        .map(percent_decode_path)
        .unwrap_or_else(|| path.trim().to_owned());
    if clean.is_empty() {
        return;
    }
    let summary = item.turn_summary.get_or_insert_with(|| TurnSummaryCard {
        changed_files: Vec::new(),
        plain_summary: String::new(),
        preview_url: None,
    });
    if !summary.changed_files.iter().any(|f| f.path == clean) {
        summary
            .changed_files
            .push(ChangedFile::without_counts(clean));
    }
}

fn append_assistant_text(item: &mut ChatItem, text: &str) {
    let clean = text.trim();
    if clean.is_empty() {
        return;
    }
    if !item.text.is_empty() {
        item.text.push_str("\n\n");
    }
    item.text.push_str(clean);
}

fn format_codex_command_label(item: &Value) -> String {
    if let Some(parsed) = item
        .get("parsed_cmd")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
    {
        match parsed.get("type").and_then(Value::as_str) {
            Some("read") => {
                let target = parsed
                    .get("path")
                    .or_else(|| parsed.get("name"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if !target.is_empty() {
                    return format!("Read {}", short_basename(target));
                }
            }
            Some("search") => {
                let q = parsed
                    .get("query")
                    .or_else(|| parsed.get("cmd"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if !q.is_empty() {
                    return format!("Search {}", truncate_chars(&first_line_trimmed(q), 72));
                }
            }
            Some("list_files") => {
                let target = parsed.get("path").and_then(Value::as_str).unwrap_or(".");
                return format!("List {}", short_basename(target));
            }
            _ => {}
        }
    }
    let cmd = match item.get("command") {
        Some(Value::Array(arr)) => {
            let parts: Vec<&str> = arr.iter().filter_map(Value::as_str).collect();
            if parts.len() >= 3
                && (parts[1] == "-lc" || parts[1] == "-c")
                && (parts[0].ends_with("zsh") || parts[0].ends_with("bash") || parts[0].ends_with("sh"))
            {
                parts[2].to_owned()
            } else {
                parts.join(" ")
            }
        }
        Some(Value::String(s)) => s.clone(),
        _ => String::new(),
    };
    let line = first_meaningful_cmd_line(&cmd);
    if line.is_empty() {
        "$ command".to_owned()
    } else {
        format!("$ {}", truncate_chars(&line, 96))
    }
}

fn format_codex_mcp_result(result: &Value) -> Vec<String> {
    if let Some(s) = result.as_str() {
        return tail_lines_from_text(s);
    }
    if let Some(content) = result.get("content") {
        let txt = extract_text_parts(content);
        if !txt.is_empty() {
            return tail_lines_from_text(&txt);
        }
    }
    if let Some(ok) = result.get("Ok") {
        return format_codex_mcp_result(ok);
    }
    if let Some(err) = result.get("Err").and_then(Value::as_str) {
        return tail_lines_from_text(err);
    }
    vec![]
}

fn format_codex_call_label(name: &str, raw_input: &str) -> String {
    let trimmed = first_line_trimmed(raw_input);
    if name == "exec" || name == "shell" || name == "shell_command" {
        if let Ok(v) = serde_json::from_str::<Value>(raw_input) {
            if let Some(cmd) = v.get("command").or_else(|| v.get("cmd")).and_then(Value::as_str) {
                return format!("$ {}", truncate_chars(&first_meaningful_cmd_line(cmd), 96));
            }
        }
        return if trimmed.is_empty() {
            "$ exec".to_owned()
        } else {
            format!("$ {}", truncate_chars(&trimmed, 96))
        };
    }
    if trimmed.is_empty() {
        name.to_owned()
    } else {
        format!("{name} {}", truncate_chars(&trimmed, 72))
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
    let mut from_events: Vec<ChatItem> = Vec::new();
    let mut from_responses: Vec<ChatItem> = Vec::new();
    let mut resp_tools_by_call_id: HashMap<String, (usize, usize)> = HashMap::new();
    let mut tool_counter: u64 = 0;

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
                        let item_id = item.get("id").and_then(Value::as_str).unwrap_or("");
                        match item.get("type").and_then(Value::as_str) {
                            Some("UserMessage") => {
                                let text = item
                                    .get("content")
                                    .map(extract_text_parts)
                                    .unwrap_or_default()
                                    .trim()
                                    .to_owned();
                                if !text.is_empty() {
                                    let seq = (from_events.len() as u64) + 1;
                                    from_events.push(ChatItem {
                                        id: format!("ext-codex-{seq}"),
                                        seq,
                                        role: MessageRole::User,
                                        text,
                                        thinking: None,
                                        thinking_ms: None,
                                        attachments: None,
                                        tools: None,
                                        steps: None,
                                        approval: None,
                                        turn_summary: None,
                                        created_at: ts,
                                    });
                                }
                            }
                            Some("AgentMessage") => {
                                let text = item
                                    .get("content")
                                    .map(extract_text_parts)
                                    .unwrap_or_default()
                                    .trim()
                                    .to_owned();
                                if !text.is_empty() {
                                    let idx = ensure_assistant_turn(&mut from_events, "codex", ts, false);
                                    append_assistant_text(&mut from_events[idx], &text);
                                }
                            }
                            Some("Reasoning") => {
                                let mut parts = Vec::new();
                                for key in ["summary_text", "raw_content"] {
                                    if let Some(arr) = item.get(key).and_then(Value::as_array) {
                                        for s in arr.iter().filter_map(Value::as_str) {
                                            let clean = s.trim();
                                            if !clean.is_empty() {
                                                parts.push(clean);
                                            }
                                        }
                                    }
                                    if !parts.is_empty() {
                                        break;
                                    }
                                }
                                if !parts.is_empty() {
                                    let idx = ensure_assistant_turn(&mut from_events, "codex", ts, true);
                                    push_thinking(&mut from_events[idx], &parts.join("\n\n"));
                                }
                            }
                            Some("CommandExecution") => {
                                tool_counter += 1;
                                let tid = if item_id.is_empty() {
                                    format!("codex-cmd-{tool_counter}")
                                } else {
                                    item_id.to_owned()
                                };
                                let exit_code = item.get("exit_code").and_then(Value::as_i64);
                                let status_str = item.get("status").and_then(Value::as_str).unwrap_or("");
                                let failed = exit_code.is_some_and(|c| c != 0)
                                    || matches!(status_str, "failed" | "error" | "declined");
                                let output = item
                                    .get("aggregated_output")
                                    .and_then(Value::as_str)
                                    .unwrap_or("");
                                let idx = ensure_assistant_turn(&mut from_events, "codex", ts, true);
                                push_tool(
                                    &mut from_events[idx],
                                    ToolActivityCard {
                                        tool_id: tid,
                                        action_label: format_codex_command_label(item),
                                        status: if failed { ToolRunStatus::Failed } else { ToolRunStatus::Done },
                                        tail_lines: tail_lines_from_text(output),
                                        log_file_path: None,
                                    },
                                );
                            }
                            Some("FileChange") => {
                                if let Some(changes) = item.get("changes").and_then(Value::as_object) {
                                    let idx = ensure_assistant_turn(&mut from_events, "codex", ts, true);
                                    for (fpath, detail) in changes {
                                        tool_counter += 1;
                                        let kind = detail.get("type").and_then(Value::as_str).unwrap_or("update");
                                        let verb = match kind {
                                            "add" | "create" => "Write",
                                            "delete" | "remove" => "Delete",
                                            _ => "Edit",
                                        };
                                        let diff_preview = detail
                                            .get("unified_diff")
                                            .or_else(|| detail.get("diff"))
                                            .and_then(Value::as_str)
                                            .unwrap_or("");
                                        push_tool(
                                            &mut from_events[idx],
                                            ToolActivityCard {
                                                tool_id: format!("codex-file-{tool_counter}"),
                                                action_label: format!("{verb} {}", short_basename(fpath)),
                                                status: ToolRunStatus::Done,
                                                tail_lines: tail_lines_from_text(diff_preview),
                                                log_file_path: None,
                                            },
                                        );
                                        record_changed_file(&mut from_events[idx], fpath);
                                    }
                                }
                            }
                            Some("McpToolCall") => {
                                tool_counter += 1;
                                let server = item.get("server").and_then(Value::as_str).unwrap_or("");
                                let tool = item.get("tool").and_then(Value::as_str).unwrap_or("tool");
                                let label = if server.is_empty() {
                                    tool.to_owned()
                                } else {
                                    format!("{server} · {tool}")
                                };
                                let failed = matches!(
                                    item.get("status").and_then(Value::as_str),
                                    Some("failed" | "error")
                                ) || item.get("result").and_then(|r| r.get("Err")).is_some();
                                let tail = item
                                    .get("result")
                                    .map(format_codex_mcp_result)
                                    .unwrap_or_default();
                                let tid = if item_id.is_empty() {
                                    format!("codex-mcp-{tool_counter}")
                                } else {
                                    item_id.to_owned()
                                };
                                let idx = ensure_assistant_turn(&mut from_events, "codex", ts, true);
                                push_tool(
                                    &mut from_events[idx],
                                    ToolActivityCard {
                                        tool_id: tid,
                                        action_label: label,
                                        status: if failed { ToolRunStatus::Failed } else { ToolRunStatus::Done },
                                        tail_lines: tail,
                                        log_file_path: None,
                                    },
                                );
                            }
                            Some("Extension") => {
                                let kind = item.get("kind").and_then(Value::as_str).unwrap_or("");
                                if kind == "clock.sleep" {
                                    continue;
                                }
                                tool_counter += 1;
                                let (label, tail) = if kind == "web.search" {
                                    let q = item
                                        .get("query")
                                        .and_then(Value::as_str)
                                        .or_else(|| {
                                            item.pointer("/action/queries/0").and_then(Value::as_str)
                                        })
                                        .unwrap_or("");
                                    let lbl = if q.is_empty() {
                                        "Web search".to_owned()
                                    } else {
                                        format!("Web search {}", truncate_chars(&first_line_trimmed(q), 72))
                                    };
                                    let mut lines = Vec::new();
                                    if let Some(results) = item.get("results").and_then(Value::as_array) {
                                        for r in results.iter().take(6) {
                                            let title = r.get("title").and_then(Value::as_str).unwrap_or("");
                                            let domain = r.get("domain").and_then(Value::as_str).unwrap_or("");
                                            if !title.is_empty() {
                                                let entry = if domain.is_empty() {
                                                    title.to_owned()
                                                } else {
                                                    format!("{domain} — {title}")
                                                };
                                                lines.push(truncate_chars(&entry, MAX_TAIL_LINE_CHARS));
                                            }
                                        }
                                    }
                                    (lbl, lines)
                                } else if kind.starts_with("image_gen") {
                                    let prompt = item.get("revisedPrompt").and_then(Value::as_str).unwrap_or("");
                                    ("Generate image".to_owned(), tail_lines_from_text(prompt))
                                } else {
                                    let q = item.get("query").and_then(Value::as_str).unwrap_or("");
                                    let lbl = if q.is_empty() {
                                        kind.replace('.', " ")
                                    } else {
                                        format!("{} {}", kind.replace('.', " "), truncate_chars(q, 64))
                                    };
                                    (lbl, vec![])
                                };
                                let tid = if item_id.is_empty() {
                                    format!("codex-ext-{tool_counter}")
                                } else {
                                    item_id.to_owned()
                                };
                                let idx = ensure_assistant_turn(&mut from_events, "codex", ts, true);
                                push_tool(
                                    &mut from_events[idx],
                                    ToolActivityCard {
                                        tool_id: tid,
                                        action_label: label,
                                        status: ToolRunStatus::Done,
                                        tail_lines: tail,
                                        log_file_path: None,
                                    },
                                );
                            }
                            Some("ImageView") => {
                                if let Some(p) = item.get("path").and_then(Value::as_str) {
                                    tool_counter += 1;
                                    let tid = if item_id.is_empty() {
                                        format!("codex-img-{tool_counter}")
                                    } else {
                                        item_id.to_owned()
                                    };
                                    let idx = ensure_assistant_turn(&mut from_events, "codex", ts, true);
                                    push_tool(
                                        &mut from_events[idx],
                                        ToolActivityCard {
                                            tool_id: tid,
                                            action_label: format!("View {}", short_basename(p)),
                                            status: ToolRunStatus::Done,
                                            tail_lines: vec![],
                                            log_file_path: None,
                                        },
                                    );
                                }
                            }
                            Some("SubAgentActivity") => {
                                if item.get("kind").and_then(Value::as_str) != Some("started") {
                                    continue;
                                }
                                tool_counter += 1;
                                let agent_path = item
                                    .get("agent_path")
                                    .and_then(Value::as_str)
                                    .unwrap_or("subagent");
                                let tid = if item_id.is_empty() {
                                    format!("codex-sub-{tool_counter}")
                                } else {
                                    item_id.to_owned()
                                };
                                let idx = ensure_assistant_turn(&mut from_events, "codex", ts, true);
                                push_tool(
                                    &mut from_events[idx],
                                    ToolActivityCard {
                                        tool_id: tid,
                                        action_label: format!("Subagent {}", short_basename(agent_path)),
                                        status: ToolRunStatus::Done,
                                        tail_lines: vec![],
                                        log_file_path: None,
                                    },
                                );
                            }
                            _ => {}
                        }
                    }
                    Some("user_message") => {
                        if let Some(t) = payload.get("message").and_then(Value::as_str) {
                            let clean = t.trim().to_owned();
                            if !clean.is_empty() {
                                let seq = (from_events.len() as u64) + 1;
                                from_events.push(ChatItem {
                                    id: format!("ext-codex-{seq}"),
                                    seq,
                                    role: MessageRole::User,
                                    text: clean,
                                    thinking: None,
                                    thinking_ms: None,
                                    attachments: None,
                                    tools: None,
                                    steps: None,
                                    approval: None,
                                    turn_summary: None,
                                    created_at: ts,
                                });
                            }
                        }
                    }
                    Some("agent_message") => {
                        if let Some(t) = payload.get("message").and_then(Value::as_str) {
                            let clean = t.trim();
                            if !clean.is_empty() {
                                let idx = ensure_assistant_turn(&mut from_events, "codex", ts, false);
                                append_assistant_text(&mut from_events[idx], clean);
                            }
                        }
                    }
                    _ => {}
                }
            }
            Some("response_item") => {
                let Some(payload) = v.get("payload") else { continue };
                match payload.get("type").and_then(Value::as_str) {
                    Some("message") => {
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
                        if text.is_empty() || (role == MessageRole::User && is_codex_injected_wrapper(&text)) {
                            continue;
                        }
                        if role == MessageRole::User {
                            let seq = (from_responses.len() as u64) + 1;
                            from_responses.push(ChatItem {
                                id: format!("ext-codex-{seq}"),
                                seq,
                                role: MessageRole::User,
                                text,
                                thinking: None,
                                thinking_ms: None,
                                attachments: None,
                                tools: None,
                                steps: None,
                                approval: None,
                                turn_summary: None,
                                created_at: ts,
                            });
                        } else {
                            let idx = ensure_assistant_turn(&mut from_responses, "codex", ts, false);
                            append_assistant_text(&mut from_responses[idx], &text);
                        }
                    }
                    Some("function_call") | Some("custom_tool_call") => {
                        let name = payload.get("name").and_then(Value::as_str).unwrap_or("tool");
                        let call_id = payload.get("call_id").and_then(Value::as_str).unwrap_or("");
                        let raw_input = payload
                            .get("arguments")
                            .or_else(|| payload.get("input"))
                            .and_then(Value::as_str)
                            .unwrap_or("");
                        if name == "update_plan" {
                            if let Ok(val) = serde_json::from_str::<Value>(raw_input) {
                                if let Some(steps) = parse_steps_value(&val) {
                                    let idx = ensure_assistant_turn(&mut from_responses, "codex", ts, false);
                                    from_responses[idx].steps = Some(steps);
                                    continue;
                                }
                            }
                        }
                        tool_counter += 1;
                        let tid = if call_id.is_empty() {
                            format!("codex-call-{tool_counter}")
                        } else {
                            call_id.to_owned()
                        };
                        let idx = ensure_assistant_turn(&mut from_responses, "codex", ts, true);
                        if let Some(tidx) = push_tool(
                            &mut from_responses[idx],
                            ToolActivityCard {
                                tool_id: tid.clone(),
                                action_label: format_codex_call_label(name, raw_input),
                                status: ToolRunStatus::Done,
                                tail_lines: vec![],
                                log_file_path: None,
                            },
                        ) {
                            if !call_id.is_empty() {
                                resp_tools_by_call_id.insert(call_id.to_owned(), (idx, tidx));
                            }
                        }
                    }
                    Some("function_call_output") | Some("custom_tool_call_output") => {
                        let call_id = payload.get("call_id").and_then(Value::as_str).unwrap_or("");
                        if let Some(&(item_idx, tool_idx)) = resp_tools_by_call_id.get(call_id) {
                            let out = payload
                                .get("output")
                                .map(extract_text_parts)
                                .unwrap_or_default();
                            if let Some(tool) = from_responses
                                .get_mut(item_idx)
                                .and_then(|m| m.tools.as_mut())
                                .and_then(|ts| ts.get_mut(tool_idx))
                            {
                                tool.tail_lines = tail_lines_from_text(&out);
                            }
                        }
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }

    if !from_events.is_empty() {
        from_events
    } else {
        from_responses
    }
}

fn format_claude_tool_label(name: &str, input: Option<&Value>) -> (String, Option<String>) {
    let get_str = |k: &str| input.and_then(|v| v.get(k)).and_then(Value::as_str).unwrap_or("");
    match name {
        "Bash" => {
            let cmd = first_line_trimmed(get_str("command"));
            let label = if cmd.is_empty() {
                "$ bash".to_owned()
            } else {
                format!("$ {}", truncate_chars(&cmd, 96))
            };
            (label, None)
        }
        "Read" => {
            let p = get_str("file_path");
            let label = if p.is_empty() {
                "Read file".to_owned()
            } else {
                format!("Read {}", short_basename(p))
            };
            (label, None)
        }
        "Edit" | "MultiEdit" | "NotebookEdit" => {
            let p = get_str("file_path");
            let p = if p.is_empty() { get_str("notebook_path") } else { p };
            let label = if p.is_empty() {
                "Edit file".to_owned()
            } else {
                format!("Edit {}", short_basename(p))
            };
            (label, (!p.is_empty()).then(|| p.to_owned()))
        }
        "Write" => {
            let p = get_str("file_path");
            let label = if p.is_empty() {
                "Write file".to_owned()
            } else {
                format!("Write {}", short_basename(p))
            };
            (label, (!p.is_empty()).then(|| p.to_owned()))
        }
        "Grep" | "Glob" => {
            let q = get_str("pattern");
            let label = if q.is_empty() {
                format!("Search {}", name.to_lowercase())
            } else {
                format!("Search {}", truncate_chars(q, 72))
            };
            (label, None)
        }
        "WebSearch" => {
            let q = get_str("query");
            let label = if q.is_empty() {
                "Web search".to_owned()
            } else {
                format!("Web search {}", truncate_chars(q, 72))
            };
            (label, None)
        }
        "WebFetch" => {
            let u = get_str("url");
            let label = if u.is_empty() {
                "Web fetch".to_owned()
            } else {
                format!("Web fetch {}", truncate_chars(u, 72))
            };
            (label, None)
        }
        _ => {
            let hint = get_str("description");
            let label = if hint.is_empty() {
                name.to_owned()
            } else {
                format!("{name} · {}", truncate_chars(hint, 64))
            };
            (label, None)
        }
    }
}

fn parse_claude_transcript(path: &Path) -> Vec<ChatItem> {
    let Ok(file) = File::open(path) else {
        return vec![];
    };
    let mut items: Vec<ChatItem> = Vec::new();
    let mut last_assistant_msg_id: Option<String> = None;
    let mut tools_by_id: HashMap<String, (usize, usize)> = HashMap::new();
    let mut tool_counter: u64 = 0;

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
                if let Some(arr) = msg.get("content").and_then(Value::as_array) {
                    for b in arr {
                        if b.get("type").and_then(Value::as_str) == Some("tool_result") {
                            let tid = b.get("tool_use_id").and_then(Value::as_str).unwrap_or("");
                            if let Some(&(item_idx, tool_idx)) = tools_by_id.get(tid) {
                                let is_err = b.get("is_error").and_then(Value::as_bool) == Some(true);
                                let out = b.get("content").map(extract_text_parts).unwrap_or_default();
                                if let Some(tool) = items
                                    .get_mut(item_idx)
                                    .and_then(|m| m.tools.as_mut())
                                    .and_then(|ts| ts.get_mut(tool_idx))
                                {
                                    if is_err {
                                        tool.status = ToolRunStatus::Failed;
                                    }
                                    tool.tail_lines = tail_lines_from_text(&out);
                                }
                            }
                        }
                    }
                }
                let text = msg
                    .get("content")
                    .map(extract_text_parts)
                    .unwrap_or_default()
                    .trim()
                    .to_owned();
                if text.is_empty()
                    || text.starts_with("<local-command")
                    || text.starts_with("<command-name>")
                {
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
                    thinking_ms: None,
                    attachments: None,
                    tools: None,
                    steps: None,
                    approval: None,
                    turn_summary: None,
                    created_at: ts,
                });
            }
            Some("assistant") => {
                let msg_id = msg.get("id").and_then(Value::as_str).map(str::to_owned);
                let mut text_chunk = String::new();
                let mut think_chunk = String::new();
                let mut tools: Vec<(ToolActivityCard, Option<String>)> = Vec::new();
                let mut parsed_steps: Option<Vec<TaskStep>> = None;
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
                                if name == "TodoWrite" {
                                    if let Some(steps) = b.get("input").and_then(parse_steps_value) {
                                        parsed_steps = Some(steps);
                                    }
                                    continue;
                                }
                                tool_counter += 1;
                                let tid = b
                                    .get("id")
                                    .and_then(Value::as_str)
                                    .filter(|s| !s.is_empty())
                                    .map(str::to_owned)
                                    .unwrap_or_else(|| format!("claude-tool-{tool_counter}"));
                                let (label, edited_file) =
                                    format_claude_tool_label(name, b.get("input"));
                                tools.push((
                                    ToolActivityCard {
                                        tool_id: tid,
                                        action_label: label,
                                        status: ToolRunStatus::Done,
                                        tail_lines: vec![],
                                        log_file_path: None,
                                    },
                                    edited_file,
                                ));
                            }
                            _ => {}
                        }
                    }
                }
                if text_chunk.trim().is_empty()
                    && think_chunk.trim().is_empty()
                    && tools.is_empty()
                    && parsed_steps.is_none()
                {
                    continue;
                }
                let same_as_prev = msg_id.is_some() && msg_id == last_assistant_msg_id;
                let split = !same_as_prev && (!tools.is_empty() || !think_chunk.trim().is_empty());
                let idx = ensure_assistant_turn(&mut items, "claude", ts, split);
                last_assistant_msg_id = msg_id;
                if let Some(steps) = parsed_steps {
                    items[idx].steps = Some(steps);
                }
                if !think_chunk.trim().is_empty() {
                    push_thinking(&mut items[idx], &think_chunk);
                }
                for (card, edited_file) in tools {
                    let tid = card.tool_id.clone();
                    if let Some(tidx) = push_tool(&mut items[idx], card) {
                        tools_by_id.insert(tid, (idx, tidx));
                    }
                    if let Some(path) = edited_file {
                        record_changed_file(&mut items[idx], &path);
                    }
                }
                if !text_chunk.trim().is_empty() {
                    append_assistant_text(&mut items[idx], &text_chunk);
                }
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

fn is_agy_meta_tool(name: &str) -> bool {
    let bare = name.rsplit(':').next().unwrap_or(name);
    matches!(bare, "update_focus" | "update_steps")
}

fn format_agy_tool_label(tc: &Value) -> (String, Option<String>) {
    let raw_name = tc.get("name").and_then(Value::as_str).unwrap_or("tool");
    let bare = raw_name.rsplit(':').next().unwrap_or(raw_name);
    let args = tc.get("args");
    let arg = |k: &str| args.and_then(|a| a.get(k)).map(unquote_json_string).unwrap_or_default();

    match bare {
        "run_command" => {
            let cmd = first_line_trimmed(&arg("CommandLine"));
            let summary = arg("toolSummary");
            let label = if !cmd.is_empty() {
                format!("$ {}", truncate_chars(&cmd, 96))
            } else if !summary.is_empty() {
                format!("$ {}", truncate_chars(&summary, 96))
            } else {
                "$ command".to_owned()
            };
            (label, None)
        }
        "read_file" | "view_file" | "view_file_outline" | "view_code_item" => {
            let p = arg("Path");
            let p = if p.is_empty() { arg("AbsolutePath") } else { p };
            let label = if p.is_empty() {
                "Read file".to_owned()
            } else {
                format!("Read {}", short_basename(&p))
            };
            (label, None)
        }
        "edit_file" | "replace_file_content" | "multi_replace_file_content" => {
            let p = arg("Path");
            let p = if p.is_empty() { arg("TargetFile") } else { p };
            let label = if p.is_empty() {
                "Edit file".to_owned()
            } else {
                format!("Edit {}", short_basename(&p))
            };
            (label, (!p.is_empty()).then_some(p))
        }
        "write_file" | "write_to_file" => {
            let p = arg("Path");
            let p = if p.is_empty() { arg("TargetFile") } else { p };
            let label = if p.is_empty() {
                "Write file".to_owned()
            } else {
                format!("Write {}", short_basename(&p))
            };
            (label, (!p.is_empty()).then_some(p))
        }
        "search_web" => {
            let q = arg("query");
            let label = if q.is_empty() {
                "Web search".to_owned()
            } else {
                format!("Web search {}", truncate_chars(&first_line_trimmed(&q), 72))
            };
            (label, None)
        }
        "grep_search" | "find_by_name" | "list_dir" => {
            let q = arg("Query");
            let q = if q.is_empty() { arg("Pattern") } else { q };
            let q = if q.is_empty() { short_basename(&arg("DirectoryPath")) } else { q };
            let label = if q.is_empty() {
                format!("Search {bare}")
            } else {
                format!("Search {}", truncate_chars(&q, 72))
            };
            (label, None)
        }
        "invoke_subagent" => {
            let role = arg("Role");
            let kind = arg("TypeName");
            let target = if !role.is_empty() { role } else { kind };
            let label = if target.is_empty() {
                "Subagent".to_owned()
            } else {
                format!("Subagent {}", truncate_chars(&target, 64))
            };
            (label, None)
        }
        _ => {
            let clean_name = bare.strip_prefix("mcp_").unwrap_or(bare);
            let summary = arg("toolSummary");
            let label = if !summary.is_empty() {
                format!("{clean_name} · {}", truncate_chars(&summary, 64))
            } else {
                clean_name.to_owned()
            };
            (label, None)
        }
    }
}

fn agy_output_failed(status: Option<&str>, content: &str) -> bool {
    if matches!(status, Some("ERROR" | "FAILED")) {
        return true;
    }
    for line in content.lines().take(12) {
        let t = line.trim();
        if let Some(rest) = t.strip_prefix("Command exited with code ") {
            if let Ok(code) = rest.trim().parse::<i32>() {
                if code != 0 {
                    return true;
                }
            }
        }
    }
    false
}

pub(crate) fn parse_steps_value(v: &Value) -> Option<Vec<TaskStep>> {
    let raw_list = v
        .get("steps")
        .or_else(|| v.get("todos"))
        .or_else(|| v.get("plan"))
        .or_else(|| v.as_array().map(|_| v))?;
    let parsed_buf;
    let arr = match raw_list {
        Value::Array(a) => a,
        Value::String(s) => {
            parsed_buf = serde_json::from_str::<Value>(s).ok()?;
            parsed_buf.as_array()?
        }
        _ => return None,
    };
    let mut out = Vec::new();
    for entry in arr {
        let title = entry
            .get("title")
            .or_else(|| entry.get("content"))
            .or_else(|| entry.get("step"))
            .or_else(|| entry.get("activeForm"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())?;
        let status = match entry
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or("pending")
            .to_ascii_lowercase()
            .as_str()
        {
            "done" | "completed" => StepStatus::Done,
            "in_progress" | "inprogress" | "active" | "running" => StepStatus::InProgress,
            "failed" | "error" => StepStatus::Failed,
            "skipped" | "cancelled" | "canceled" => StepStatus::Skipped,
            _ => StepStatus::Pending,
        };
        out.push(TaskStep {
            title: title.to_owned(),
            status,
        });
    }
    (!out.is_empty()).then_some(out)
}

fn extract_agy_uploaded_images(raw: &str) -> Option<Vec<String>> {
    let mut images = Vec::new();
    for line in raw.lines() {
        let t = line.trim().trim_start_matches('-').trim();
        if t.starts_with('/') {
            let lower = t.to_ascii_lowercase();
            let is_img = lower.ends_with(".png")
                || lower.ends_with(".jpg")
                || lower.ends_with(".jpeg")
                || lower.ends_with(".webp")
                || lower.ends_with(".gif");
            if is_img && !images.iter().any(|x| x == t) {
                images.push(t.to_owned());
            }
        }
    }
    (!images.is_empty()).then_some(images)
}

fn parse_agy_transcript(path: &Path) -> Vec<ChatItem> {
    let Ok(file) = File::open(path) else {
        return vec![];
    };
    let mut items: Vec<ChatItem> = Vec::new();
    let mut pending_tools: VecDeque<Option<(usize, usize)>> = VecDeque::new();
    let mut tool_counter: u64 = 0;
    let mut prev_ts: u64 = 0;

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
                pending_tools.clear();
                let raw = v.get("content").and_then(Value::as_str).unwrap_or("");
                let clean = unwrap_agy_user_request(raw);
                let attachments = extract_agy_uploaded_images(raw);
                if clean.is_empty() && attachments.is_none() {
                    prev_ts = ts;
                    continue;
                }
                let seq = (items.len() as u64) + 1;
                items.push(ChatItem {
                    id: format!("ext-agy-{seq}"),
                    seq,
                    role: MessageRole::User,
                    text: clean,
                    thinking: None,
                    thinking_ms: None,
                    attachments,
                    tools: None,
                    steps: None,
                    approval: None,
                    turn_summary: None,
                    created_at: ts,
                });
            }
            Some("PLANNER_RESPONSE") => {
                pending_tools.clear();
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
                let raw_calls = v.get("tool_calls").and_then(Value::as_array);
                let mut step_update: Option<Vec<TaskStep>> = None;
                if let Some(calls) = raw_calls {
                    for tc in calls {
                        let name = tc.get("name").and_then(Value::as_str).unwrap_or("");
                        if name == "update_steps" || name.ends_with(":update_steps") {
                            if let Some(steps) = tc.get("args").and_then(parse_steps_value) {
                                step_update = Some(steps);
                            }
                        }
                    }
                }
                let has_visible_tools = raw_calls.is_some_and(|calls| {
                    calls.iter().any(|tc| {
                        let name = tc.get("name").and_then(Value::as_str).unwrap_or("");
                        !is_agy_meta_tool(name)
                    })
                });
                if content.is_empty()
                    && thinking.is_none()
                    && !has_visible_tools
                    && step_update.is_none()
                {
                    if let Some(calls) = raw_calls {
                        for _ in calls {
                            pending_tools.push_back(None);
                        }
                    }
                    if ts > 0 {
                        prev_ts = ts;
                    }
                    continue;
                }
                let split = has_visible_tools || thinking.is_some();
                let idx = ensure_assistant_turn(&mut items, "agy", ts, split);
                if let Some(th) = thinking {
                    push_thinking(&mut items[idx], th);
                    if prev_ts > 0 && ts > prev_ts {
                        let delta = ts - prev_ts;
                        if (1_000..=300_000).contains(&delta) {
                            let acc = items[idx].thinking_ms.unwrap_or(0).saturating_add(delta);
                            items[idx].thinking_ms = Some(acc);
                        }
                    }
                }
                if let Some(steps) = step_update {
                    items[idx].steps = Some(steps);
                }
                if let Some(calls) = raw_calls {
                    for tc in calls {
                        let name = tc.get("name").and_then(Value::as_str).unwrap_or("");
                        if is_agy_meta_tool(name) {
                            pending_tools.push_back(None);
                            continue;
                        }
                        tool_counter += 1;
                        let (label, edited_file) = format_agy_tool_label(tc);
                        let card = ToolActivityCard {
                            tool_id: format!("agy-tool-{tool_counter}"),
                            action_label: label,
                            status: ToolRunStatus::Done,
                            tail_lines: vec![],
                            log_file_path: None,
                        };
                        let slot = push_tool(&mut items[idx], card).map(|tidx| (idx, tidx));
                        pending_tools.push_back(slot);
                        if let Some(path) = edited_file {
                            record_changed_file(&mut items[idx], &path);
                        }
                    }
                }
                if !content.is_empty() {
                    append_assistant_text(&mut items[idx], content);
                }
            }
            Some("GENERIC") => {
                if let Some(Some((item_idx, tool_idx))) = pending_tools.pop_front() {
                    let content = v.get("content").and_then(Value::as_str).unwrap_or("");
                    let status = v.get("status").and_then(Value::as_str);
                    if let Some(tool) = items
                        .get_mut(item_idx)
                        .and_then(|m| m.tools.as_mut())
                        .and_then(|ts| ts.get_mut(tool_idx))
                    {
                        if agy_output_failed(status, content) {
                            tool.status = ToolRunStatus::Failed;
                        }
                        tool.tail_lines = tail_lines_from_text(content);
                    }
                }
            }
            _ => {}
        }
        if ts > 0 {
            prev_ts = ts;
        }
    }
    items
}

fn file_mtime_ms(path: &Path) -> Option<u64> {
    let modified = path.metadata().ok()?.modified().ok()?;
    let dur = modified.duration_since(std::time::UNIX_EPOCH).ok()?;
    Some(dur.as_millis() as u64)
}

fn collect_recent_jsonl_recursive(dir: &Path, cutoff_ms: u64, out: &mut Vec<(u64, PathBuf)>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() {
            collect_recent_jsonl_recursive(&p, cutoff_ms, out);
        } else if p.extension().and_then(|e| e.to_str()) == Some("jsonl") {
            if let Some(mtime) = file_mtime_ms(&p) {
                if mtime >= cutoff_ms {
                    out.push((mtime, p));
                }
            }
        }
    }
}

fn parse_codex_quota_from_rollout(path: &Path) -> Option<QuotaLimit> {
    let file = File::open(path).ok()?;
    let mut latest: Option<QuotaLimit> = None;
    for line in BufReader::new(file).lines().map_while(Result::ok) {
        if !line.contains("\"token_count\"") || !line.contains("\"rate_limits\"") {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let Some(rl) = v.pointer("/payload/rate_limits") else {
            continue;
        };
        let Some(primary) = rl.get("primary").and_then(Value::as_object) else {
            continue;
        };
        let used_percent = primary.get("used_percent").and_then(Value::as_f64)?;
        let window_minutes = primary.get("window_minutes").and_then(Value::as_u64).unwrap_or(10080);
        let resets_at_ms = primary
            .get("resets_at")
            .and_then(Value::as_u64)
            .map(|s| if s < 10_000_000_000 { s * 1000 } else { s });
        let secondary = rl.get("secondary").and_then(Value::as_object);
        let secondary_used_percent = secondary.and_then(|s| s.get("used_percent")).and_then(Value::as_f64);
        let secondary_window_minutes = secondary.and_then(|s| s.get("window_minutes")).and_then(Value::as_u64);
        let plan_type = rl
            .get("plan_type")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        latest = Some(QuotaLimit {
            plan_type,
            used_percent: used_percent.clamp(0.0, 100.0),
            window_minutes,
            resets_at_ms,
            secondary_used_percent: secondary_used_percent.map(|p| p.clamp(0.0, 100.0)),
            secondary_window_minutes,
        });
    }
    latest
}

fn add_codex_rollout_breakdown(path: &Path, today_cutoff: u64, today: &mut UsageWindow, week: &mut UsageWindow) {
    let Ok(file) = File::open(path) else {
        return;
    };
    let mut last_total: Option<(u64, u64, u64, u64)> = None;
    for line in BufReader::new(file).lines().map_while(Result::ok) {
        if !line.contains("\"token_count\"") {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let Some(u) = v.pointer("/payload/info/total_token_usage") else {
            continue;
        };
        let input = u.get("input_tokens").and_then(Value::as_u64).unwrap_or(0);
        let cached = u.get("cached_input_tokens").and_then(Value::as_u64).unwrap_or(0);
        let output = u.get("output_tokens").and_then(Value::as_u64).unwrap_or(0);
        let ts = v
            .get("timestamp")
            .and_then(Value::as_str)
            .and_then(parse_iso_utc_ms)
            .unwrap_or(0);
        last_total = Some((input.saturating_sub(cached), output, cached, ts));
    }
    if let Some((uncached_in, output, cached, ts)) = last_total {
        week.input_tokens = week.input_tokens.saturating_add(uncached_in);
        week.output_tokens = week.output_tokens.saturating_add(output);
        week.cache_tokens = week.cache_tokens.saturating_add(cached);
        if ts >= today_cutoff {
            today.input_tokens = today.input_tokens.saturating_add(uncached_in);
            today.output_tokens = today.output_tokens.saturating_add(output);
            today.cache_tokens = today.cache_tokens.saturating_add(cached);
        }
    }
}

fn collect_codex_usage(home: &Path, today_cutoff: u64, week_cutoff: u64) -> ProviderUsage {
    let mut today = UsageWindow::default();
    let mut week = UsageWindow::default();
    let mut last_active_ms: Option<u64> = None;

    if let Some(db_path) = latest_codex_state_db(home) {
        if let Some(conn) = open_ro_sqlite(&db_path) {
            let query = |cutoff: u64| -> (u64, u64, u64) {
                conn.query_row(
                    "SELECT COALESCE(SUM(tokens_used), 0), COUNT(*), COALESCE(MAX(COALESCE(updated_at_ms, updated_at * 1000)), 0)
                     FROM threads
                     WHERE COALESCE(updated_at_ms, updated_at * 1000) >= ?1",
                    [cutoff as i64],
                    |r| {
                        Ok((
                            r.get::<_, i64>(0)?.max(0) as u64,
                            r.get::<_, i64>(1)?.max(0) as u64,
                            r.get::<_, i64>(2)?.max(0) as u64,
                        ))
                    },
                )
                .unwrap_or((0, 0, 0))
            };
            let (t_tok, t_cnt, t_max) = query(today_cutoff);
            let (w_tok, w_cnt, w_max) = query(week_cutoff);
            today.total_tokens = t_tok;
            today.session_count = t_cnt;
            week.total_tokens = w_tok;
            week.session_count = w_cnt;
            let best_ts = t_max.max(w_max);
            if best_ts > 0 {
                last_active_ms = Some(best_ts);
            }
        }
    }

    let mut rolls = Vec::new();
    collect_recent_jsonl_recursive(&home.join(".codex/sessions"), week_cutoff, &mut rolls);
    rolls.sort_by_key(|a| std::cmp::Reverse(a.0));
    let mut quota = None;
    for (idx, (mtime, path)) in rolls.iter().take(24).enumerate() {
        if last_active_ms.is_none_or(|prev| *mtime > prev) {
            last_active_ms = Some(*mtime);
        }
        if quota.is_none() && idx < 6 {
            quota = parse_codex_quota_from_rollout(path);
        }
        add_codex_rollout_breakdown(path, today_cutoff, &mut today, &mut week);
    }
    today.total_tokens = today
        .total_tokens
        .max(today.input_tokens + today.output_tokens + today.cache_tokens);
    week.total_tokens = week
        .total_tokens
        .max(week.input_tokens + week.output_tokens + week.cache_tokens);

    ProviderUsage {
        cli_type: CliType::Codex,
        today,
        week,
        quota,
        last_active_ms,
    }
}

fn collect_claude_usage(home: &Path, today_cutoff: u64, week_cutoff: u64) -> ProviderUsage {
    let mut today = UsageWindow::default();
    let mut week = UsageWindow::default();
    let mut last_active_ms: Option<u64> = None;

    let mut files = Vec::new();
    collect_recent_jsonl_recursive(&home.join(".claude/projects"), week_cutoff, &mut files);
    files.sort_by_key(|a| std::cmp::Reverse(a.0));

    for (mtime, path) in files.into_iter().take(80) {
        let Ok(file) = File::open(&path) else {
            continue;
        };
        // Deduplicate streaming partial chunks by message.id (keep max usage seen per assistant message).
        let mut per_msg: HashMap<String, (u64, u64, u64, u64)> = HashMap::new();
        let mut anon_seq: u64 = 0;
        for line in BufReader::new(file).lines().map_while(Result::ok) {
            if !line.contains("\"usage\"") {
                continue;
            }
            let Ok(v) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            let Some(msg) = v.get("message") else { continue };
            let Some(u) = msg.get("usage") else { continue };
            let input = u.get("input_tokens").and_then(Value::as_u64).unwrap_or(0);
            let output = u.get("output_tokens").and_then(Value::as_u64).unwrap_or(0);
            let cache = u
                .get("cache_read_input_tokens")
                .and_then(Value::as_u64)
                .unwrap_or(0)
                .saturating_add(
                    u.get("cache_creation_input_tokens")
                        .and_then(Value::as_u64)
                        .unwrap_or(0),
                );
            if input == 0 && output == 0 && cache == 0 {
                continue;
            }
            let ts = v
                .get("timestamp")
                .and_then(Value::as_str)
                .and_then(parse_iso_utc_ms)
                .unwrap_or(mtime);
            if ts < week_cutoff {
                continue;
            }
            let key = msg
                .get("id")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .unwrap_or_else(|| {
                    anon_seq += 1;
                    format!("anon-{anon_seq}")
                });
            let entry = per_msg.entry(key).or_insert((0, 0, 0, ts));
            entry.0 = entry.0.max(input);
            entry.1 = entry.1.max(output);
            entry.2 = entry.2.max(cache);
            entry.3 = entry.3.max(ts);
        }

        let mut had_week = false;
        let mut had_today = false;
        for (input, output, cache, ts) in per_msg.into_values() {
            let total = input.saturating_add(output).saturating_add(cache);
            had_week = true;
            week.input_tokens = week.input_tokens.saturating_add(input);
            week.output_tokens = week.output_tokens.saturating_add(output);
            week.cache_tokens = week.cache_tokens.saturating_add(cache);
            week.total_tokens = week.total_tokens.saturating_add(total);
            if last_active_ms.is_none_or(|prev| ts > prev) {
                last_active_ms = Some(ts);
            }
            if ts >= today_cutoff {
                had_today = true;
                today.input_tokens = today.input_tokens.saturating_add(input);
                today.output_tokens = today.output_tokens.saturating_add(output);
                today.cache_tokens = today.cache_tokens.saturating_add(cache);
                today.total_tokens = today.total_tokens.saturating_add(total);
            }
        }
        if had_week {
            week.session_count += 1;
        }
        if had_today {
            today.session_count += 1;
        }
    }

    ProviderUsage {
        cli_type: CliType::Claude,
        today,
        week,
        quota: None,
        last_active_ms,
    }
}

fn collect_agy_usage(home: &Path, today_cutoff: u64, week_cutoff: u64) -> ProviderUsage {
    let mut today = UsageWindow::default();
    let mut week = UsageWindow::default();
    let mut last_active_ms: Option<u64> = None;

    let mut by_conv: HashMap<String, (u64, PathBuf)> = HashMap::new();
    for rel in AGY_DATA_DIRS {
        let brain_dir = home.join(rel).join("brain");
        let Ok(entries) = fs::read_dir(&brain_dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let conv_name = entry.file_name().to_string_lossy().into_owned();
            let p = entry.path().join(".system_generated/logs/transcript.jsonl");
            if let Some(mtime) = file_mtime_ms(&p) {
                if mtime >= week_cutoff
                    && by_conv.get(&conv_name).is_none_or(|(prev, _)| mtime > *prev)
                {
                    by_conv.insert(conv_name, (mtime, p));
                }
            }
        }
    }
    let mut transcripts: Vec<(u64, PathBuf)> = by_conv.into_values().collect();
    transcripts.sort_by_key(|a| std::cmp::Reverse(a.0));

    for (mtime, path) in transcripts.into_iter().take(80) {
        let Ok(file) = File::open(&path) else {
            continue;
        };
        let mut had_week = false;
        let mut had_today = false;
        for line in BufReader::new(file).lines().map_while(Result::ok) {
            if !line.contains("\"PLANNER_RESPONSE\"") {
                continue;
            }
            let Ok(v) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            let input = v.get("input_tokens").and_then(Value::as_u64).unwrap_or(0);
            let cache = v.get("cache_read_tokens").and_then(Value::as_u64).unwrap_or(0);
            let output = v.get("output_tokens").and_then(Value::as_u64).unwrap_or(0);
            if input == 0 && cache == 0 && output == 0 {
                continue;
            }
            let ts = v
                .get("created_at")
                .and_then(Value::as_str)
                .and_then(parse_iso_utc_ms)
                .unwrap_or(mtime);
            if ts < week_cutoff {
                continue;
            }
            let total = input.saturating_add(cache).saturating_add(output);
            had_week = true;
            week.input_tokens = week.input_tokens.saturating_add(input);
            week.output_tokens = week.output_tokens.saturating_add(output);
            week.cache_tokens = week.cache_tokens.saturating_add(cache);
            week.total_tokens = week.total_tokens.saturating_add(total);
            if last_active_ms.is_none_or(|prev| ts > prev) {
                last_active_ms = Some(ts);
            }
            if ts >= today_cutoff {
                had_today = true;
                today.input_tokens = today.input_tokens.saturating_add(input);
                today.output_tokens = today.output_tokens.saturating_add(output);
                today.cache_tokens = today.cache_tokens.saturating_add(cache);
                today.total_tokens = today.total_tokens.saturating_add(total);
            }
        }
        if had_week {
            week.session_count += 1;
        }
        if had_today {
            today.session_count += 1;
        }
    }

    ProviderUsage {
        cli_type: CliType::Agy,
        today,
        week,
        quota: None,
        last_active_ms,
    }
}

pub fn collect_provider_usage() -> UsageOverview {
    let now = now_ms();
    let today_cutoff = now.saturating_sub(24 * 3600 * 1000);
    let week_cutoff = now.saturating_sub(7 * 24 * 3600 * 1000);
    let Some(home) = home_dir() else {
        return UsageOverview {
            providers: vec![],
            collected_at_ms: now,
        };
    };
    UsageOverview {
        providers: vec![
            collect_codex_usage(&home, today_cutoff, week_cutoff),
            collect_claude_usage(&home, today_cutoff, week_cutoff),
            collect_agy_usage(&home, today_cutoff, week_cutoff),
        ],
        collected_at_ms: now,
    }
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
    fn parses_agy_codex_and_claude_tool_calls_and_outputs() {
        let tmp = tempfile::tempdir().unwrap();

        // 1. Antigravity: skipped update_focus preserves 1:1 GENERIC alignment, edit records changed file, failed command marked Failed.
        let agy_file = tmp.path().join("agy.jsonl");
        fs::write(
            &agy_file,
            concat!(
                r#"{"type":"USER_INPUT","created_at":"2026-12-06T09:00:00Z","content":"<USER_REQUEST>\nFix build\n</USER_REQUEST>"}"#,
                "\n",
                r#"{"type":"PLANNER_RESPONSE","created_at":"2026-12-06T09:00:01Z","thinking":"Check status first","tool_calls":[{"name":"update_focus","args":{"focus":"\"Working\""}},{"name":"run_command","args":{"CommandLine":"\"cargo test\"","toolSummary":"\"Run tests\""}},{"name":"edit_file","args":{"Path":"\"/repo/src/App.svelte\""}}]}"#,
                "\n",
                r#"{"type":"GENERIC","created_at":"2026-12-06T09:00:02Z","status":"DONE","content":"Created At: 2026-12-06\nOK"}"#,
                "\n",
                r#"{"type":"GENERIC","created_at":"2026-12-06T09:00:03Z","status":"DONE","content":"Created At: 2026-12-06\nCommand exited with code 1\nerror[E0425]: missing symbol"}"#,
                "\n",
                r#"{"type":"GENERIC","created_at":"2026-12-06T09:00:04Z","status":"DONE","content":"Made 1 replacement in /repo/src/App.svelte"}"#,
                "\n",
                r#"{"type":"PLANNER_RESPONSE","created_at":"2026-12-06T09:00:05Z","content":"Fixed the build!"}"#,
                "\n"
            ),
        )
        .unwrap();
        let agy_msgs = parse_agy_transcript(&agy_file);
        assert_eq!(agy_msgs.len(), 2);
        assert_eq!(agy_msgs[0].role, MessageRole::User);
        assert_eq!(agy_msgs[0].text, "Fix build");
        assert_eq!(agy_msgs[1].role, MessageRole::Assistant);
        assert_eq!(agy_msgs[1].text, "Fixed the build!");
        assert_eq!(agy_msgs[1].thinking.as_deref(), Some("Check status first"));
        let agy_tools = agy_msgs[1].tools.as_ref().expect("agy tools");
        assert_eq!(agy_tools.len(), 2);
        assert_eq!(agy_tools[0].action_label, "$ cargo test");
        assert_eq!(agy_tools[0].status, ToolRunStatus::Failed);
        assert!(agy_tools[0].tail_lines.iter().any(|l| l.contains("missing symbol")));
        assert_eq!(agy_tools[1].action_label, "Edit App.svelte");
        assert_eq!(agy_tools[1].status, ToolRunStatus::Done);
        assert_eq!(
            agy_msgs[1].turn_summary.as_ref().unwrap().changed_files[0].path,
            "/repo/src/App.svelte"
        );

        // 2. Codex: Reasoning + CommandExecution + FileChange + Extension web.search + AgentMessage.
        let codex_file = tmp.path().join("codex.jsonl");
        fs::write(
            &codex_file,
            concat!(
                r#"{"timestamp":"2026-12-06T09:00:00Z","type":"event_msg","payload":{"type":"item_completed","item":{"type":"UserMessage","content":[{"type":"text","text":"Fix bug"}]}}}"#,
                "\n",
                r#"{"timestamp":"2026-12-06T09:00:01Z","type":"event_msg","payload":{"type":"item_completed","item":{"type":"Reasoning","summary_text":["Inspecting Cargo.toml"]}}}"#,
                "\n",
                r#"{"timestamp":"2026-12-06T09:00:02Z","type":"event_msg","payload":{"type":"item_completed","item":{"type":"CommandExecution","id":"c1","command":["/bin/zsh","-lc","git status"],"status":"completed","exit_code":0,"aggregated_output":"On branch main\nnothing to commit"}}}"#,
                "\n",
                r#"{"timestamp":"2026-12-06T09:00:03Z","type":"event_msg","payload":{"type":"item_completed","item":{"type":"FileChange","id":"f1","changes":{"/repo/src/main.rs":{"type":"update","unified_diff":"@@ -1 +1 @@\n-old\n+new"}}}}}"#,
                "\n",
                r#"{"timestamp":"2026-12-06T09:00:04Z","type":"event_msg","payload":{"type":"item_completed","item":{"type":"Extension","kind":"web.search","id":"w1","query":"rust tauri","results":[{"title":"Tauri Docs","domain":"tauri.app"}]}}}"#,
                "\n",
                r#"{"timestamp":"2026-12-06T09:00:05Z","type":"event_msg","payload":{"type":"item_completed","item":{"type":"AgentMessage","content":[{"type":"Text","text":"Done."}]}}}"#,
                "\n"
            ),
        )
        .unwrap();
        let codex_msgs = parse_codex_transcript(&codex_file);
        assert_eq!(codex_msgs.len(), 2);
        assert_eq!(codex_msgs[0].text, "Fix bug");
        assert_eq!(codex_msgs[1].text, "Done.");
        assert_eq!(codex_msgs[1].thinking.as_deref(), Some("Inspecting Cargo.toml"));
        let codex_tools = codex_msgs[1].tools.as_ref().expect("codex tools");
        assert_eq!(codex_tools.len(), 3);
        assert_eq!(codex_tools[0].action_label, "$ git status");
        assert_eq!(codex_tools[0].tail_lines, vec!["On branch main", "nothing to commit"]);
        assert_eq!(codex_tools[1].action_label, "Edit main.rs");
        assert_eq!(codex_tools[2].action_label, "Web search rust tauri");
        assert_eq!(
            codex_msgs[1].turn_summary.as_ref().unwrap().changed_files[0].path,
            "/repo/src/main.rs"
        );

        // 3. Claude Code: tool_use with input + paired tool_result error & output.
        let claude_file = tmp.path().join("claude.jsonl");
        fs::write(
            &claude_file,
            concat!(
                r#"{"type":"user","timestamp":"2026-12-06T09:00:00Z","message":{"content":"Check files"}}"#,
                "\n",
                r#"{"type":"assistant","timestamp":"2026-12-06T09:00:01Z","message":{"id":"m1","content":[{"type":"thinking","thinking":"Running ls"},{"type":"tool_use","id":"tu1","name":"Bash","input":{"command":"ls -la /missing"}}]}}"#,
                "\n",
                r#"{"type":"user","timestamp":"2026-12-06T09:00:02Z","message":{"content":[{"type":"tool_result","tool_use_id":"tu1","is_error":true,"content":"No such file or directory"}]}}"#,
                "\n",
                r#"{"type":"assistant","timestamp":"2026-12-06T09:00:03Z","message":{"id":"m2","content":[{"type":"text","text":"Directory does not exist."}]}}"#,
                "\n"
            ),
        )
        .unwrap();
        let claude_msgs = parse_claude_transcript(&claude_file);
        assert_eq!(claude_msgs.len(), 2);
        assert_eq!(claude_msgs[1].text, "Directory does not exist.");
        let claude_tools = claude_msgs[1].tools.as_ref().expect("claude tools");
        assert_eq!(claude_tools.len(), 1);
        assert_eq!(claude_tools[0].action_label, "$ ls -la /missing");
        assert_eq!(claude_tools[0].status, ToolRunStatus::Failed);
        assert_eq!(claude_tools[0].tail_lines, vec!["No such file or directory"]);
    }

    #[test]
    fn parses_codex_quota_and_deduplicates_claude_usage() {
        let tmp = tempfile::tempdir().unwrap();
        let now = now_ms();
        let today_cutoff = now.saturating_sub(24 * 3600 * 1000);
        let week_cutoff = now.saturating_sub(7 * 24 * 3600 * 1000);

        let rollout = tmp.path().join("rollout.jsonl");
        fs::write(
            &rollout,
            concat!(
                r#"{"timestamp":"2026-12-06T09:00:00Z","type":"event_msg","payload":{"type":"token_count","rate_limits":{"plan_type":"pro","primary":{"used_percent":14.5,"window_minutes":10080,"resets_at":1797075589}}}}"#,
                "\n"
            ),
        )
        .unwrap();
        let q = parse_codex_quota_from_rollout(&rollout).expect("quota parsed");
        assert_eq!(q.plan_type.as_deref(), Some("pro"));
        assert!((q.used_percent - 14.5).abs() < 0.01);
        assert_eq!(q.window_minutes, 10080);

        // Claude deduplication across repeated streaming chunks with identical message.id
        let claude_proj = tmp.path().join(".claude/projects/-tmp-demo");
        fs::create_dir_all(&claude_proj).unwrap();
        fs::write(
            claude_proj.join("s1.jsonl"),
            concat!(
                r#"{"type":"assistant","message":{"id":"msg_1","usage":{"input_tokens":100,"output_tokens":20,"cache_read_input_tokens":500}}}"#,
                "\n",
                r#"{"type":"assistant","message":{"id":"msg_1","usage":{"input_tokens":100,"output_tokens":80,"cache_read_input_tokens":500}}}"#,
                "\n"
            ),
        )
        .unwrap();
        let cu = collect_claude_usage(tmp.path(), today_cutoff, week_cutoff);
        assert_eq!(cu.week.session_count, 1);
        assert_eq!(cu.week.input_tokens, 100);
        assert_eq!(cu.week.output_tokens, 80);
        assert_eq!(cu.week.cache_tokens, 500);
        assert_eq!(cu.week.total_tokens, 680);
    }

    #[test]
    fn distinguishes_agy_cli_and_desktop_stores_and_reads_both_brains() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path();

        // Desktop-only conversation (.gemini/antigravity/conversations + brain)
        let desk_convs = home.join(".gemini/antigravity/conversations");
        let desk_logs = home.join(".gemini/antigravity/brain/desk-1/.system_generated/logs");
        fs::create_dir_all(&desk_convs).unwrap();
        fs::create_dir_all(&desk_logs).unwrap();
        fs::write(desk_convs.join("desk-1.db"), b"sqlite").unwrap();
        fs::write(
            desk_logs.join("transcript.jsonl"),
            r#"{"type":"PLANNER_RESPONSE","created_at":"2026-12-06T09:00:00Z","input_tokens":10,"output_tokens":5,"cache_read_tokens":20}"#,
        )
        .unwrap();

        // CLI-native conversation (.gemini/antigravity-cli/conversations + brain)
        let cli_convs = home.join(".gemini/antigravity-cli/conversations");
        let cli_logs = home.join(".gemini/antigravity-cli/brain/cli-1/.system_generated/logs");
        fs::create_dir_all(&cli_convs).unwrap();
        fs::create_dir_all(&cli_logs).unwrap();
        fs::write(cli_convs.join("cli-1.db"), b"sqlite").unwrap();
        fs::write(
            cli_logs.join("transcript.jsonl"),
            r#"{"type":"PLANNER_RESPONSE","created_at":"2026-12-06T09:00:00Z","input_tokens":30,"output_tokens":15,"cache_read_tokens":40}"#,
        )
        .unwrap();

        assert!(agy_cli_has_conversation_in(home, "cli-1"));
        assert!(!agy_cli_has_conversation_in(home, "desk-1"));
        assert!(!agy_cli_has_conversation_in(home, "../desk-1"));
        assert!(!agy_cli_has_conversation_in(home, ""));

        assert_eq!(
            agy_transcript_path(home, "cli-1"),
            Some(cli_logs.join("transcript.jsonl"))
        );
        // Desktop-only sessions are intentionally excluded from CLI transcript discovery.
        assert_eq!(agy_transcript_path(home, "desk-1"), None);

        // Usage still aggregates across both CLI and Desktop brains without double-counting.
        let usage = collect_agy_usage(home, 0, 0);
        assert_eq!(usage.week.session_count, 2);
        assert_eq!(usage.week.input_tokens, 40);
        assert_eq!(usage.week.output_tokens, 20);
        assert_eq!(usage.week.cache_tokens, 60);
        assert_eq!(usage.week.total_tokens, 120);
    }

    #[test]
    fn parses_steps_across_agy_claude_and_codex_plus_agy_images_and_thinking_ms() {
        let tmp = tempfile::tempdir().unwrap();
        let agy_file = tmp.path().join("agy-steps.jsonl");
        fs::write(
            &agy_file,
            concat!(
                r#"{"type":"USER_INPUT","created_at":"2026-12-06T09:00:00Z","content":"<USER_REQUEST>\nCheck screenshot\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\n- /tmp/screen.png\n</ADDITIONAL_METADATA>"}"#,
                "\n",
                r#"{"type":"PLANNER_RESPONSE","created_at":"2026-12-06T09:00:12Z","thinking":"Reviewing image layout","tool_calls":[{"name":"update_steps","args":{"steps":"[{\"title\":\"Inspect screenshot\",\"status\":\"done\"},{\"title\":\"Fix spacing\",\"status\":\"in_progress\"}]"}}],"content":"Working on spacing."}"#,
                "\n"
            ),
        )
        .unwrap();
        let msgs = parse_agy_transcript(&agy_file);
        assert_eq!(msgs.len(), 2);
        assert_eq!(
            msgs[0].attachments.as_deref(),
            Some(&["/tmp/screen.png".to_string()][..])
        );
        assert_eq!(msgs[1].thinking_ms, Some(12_000));
        let steps = msgs[1].steps.as_ref().expect("agy steps parsed");
        assert_eq!(steps.len(), 2);
        assert_eq!(steps[0].title, "Inspect screenshot");
        assert_eq!(steps[0].status, StepStatus::Done);
        assert_eq!(steps[1].status, StepStatus::InProgress);

        // Claude TodoWrite & Codex update_plan
        let claude_steps = parse_steps_value(&serde_json::json!({
            "todos": [{"content": "Write tests", "status": "completed"}]
        }))
        .expect("claude todos");
        assert_eq!(claude_steps[0].title, "Write tests");
        assert_eq!(claude_steps[0].status, StepStatus::Done);

        let codex_steps = parse_steps_value(&serde_json::json!({
            "plan": [{"step": "Verify build", "status": "in_progress"}]
        }))
        .expect("codex plan");
        assert_eq!(codex_steps[0].title, "Verify build");
        assert_eq!(codex_steps[0].status, StepStatus::InProgress);
    }

    #[test]
    fn skips_shell_boilerplate_in_codex_command_labels() {
        assert_eq!(
            first_meaningful_cmd_line("\n# preamble\nset -euo pipefail\nshopt -s nullglob\ncargo test --locked\necho done"),
            "cargo test --locked"
        );
        assert_eq!(first_meaningful_cmd_line("set -e\n"), "set -e");
    }
}
