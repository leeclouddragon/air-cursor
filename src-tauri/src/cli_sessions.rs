//! Read-only bridge to native local CLI session stores (Codex, Claude Code, Antigravity).
//! Never mutates external CLI databases or transcripts; parses transcripts lazily on open.

use crate::protocol::{
    ChangedFile, ChatItem, CliType, ExecutionMode, MessagePage, MessageRole, ProviderUsage, QuotaLimit,
    StepStatus, TaskStatus, TaskStep, TaskSummary, ToolActivityCard, ToolRunStatus, TurnSummaryCard,
    UsageOverview, UsageWindow,
};
use crate::storage::{distill_session_title, now_ms};
use rusqlite::{Connection, OpenFlags};
use serde_json::Value;
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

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
    let conn =
        Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)
            .ok()?;
    let _ = conn.busy_timeout(Duration::from_millis(500));
    Some(conn)
}

fn latest_codex_state_db(home: &Path) -> Option<PathBuf> {
    fs::read_dir(home.join(".codex"))
        .ok()?
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name();
            let version = name.to_str()?.strip_prefix("state_")?.strip_suffix(".sqlite")?;
            Some((version.parse::<u32>().ok()?, entry.path()))
        })
        .max_by_key(|(v, _)| *v)
        .map(|(_, path)| path)
}

fn session_title(row: &rusqlite::Row<'_>, fallback: &str) -> rusqlite::Result<String> {
    let title: String = row.get(1)?;
    let text = if title.trim().is_empty() { row.get(2)? } else { title };
    let title = distill_session_title(&text);
    Ok(if title.is_empty() { fallback.to_owned() } else { title })
}

// Direct lookups must also work for sessions outside the recent list.
fn codex_sessions(home: &Path, cutoff: u64, id: Option<&str>) -> Option<Vec<ExternalSession>> {
    let db = open_ro_sqlite(&latest_codex_state_db(home)?)?;
    let filter = if id.is_some() {
        "WHERE id = ?1"
    } else {
        "WHERE archived = 0 AND (has_user_event = 1 OR preview <> '')
         AND COALESCE(updated_at_ms, updated_at * 1000) >= ?1 ORDER BY ts DESC LIMIT ?2"
    };
    let mut stmt = db
        .prepare(&format!(
            "SELECT id, title, first_user_message, cwd, COALESCE(updated_at_ms, updated_at * 1000) AS ts,
         model, reasoning_effort, rollout_path FROM threads {filter}"
        ))
        .ok()?;
    let mut rows = match id {
        Some(sid) => stmt.query([sid]),
        None => stmt.query([cutoff as i64, MAX_PER_PROVIDER as i64]),
    }
    .ok()?;
    let mut sessions = Vec::new();
    while let Ok(Some(row)) = rows.next() {
        let get = |index| row.get::<_, String>(index);
        let (Ok(sid), Ok(cwd), Ok(path), Ok(ts)) = (get(0), get(3), get(7), row.get::<_, i64>(4)) else {
            continue;
        };
        let dir = classify_project_dir(&cwd, home);
        let Some(project_dir) = dir.or_else(|| id.map(|_| String::new())) else { continue };
        let Ok(title) = session_title(row, if id.is_some() { "Codex" } else { "" }) else { continue };
        if title.is_empty() {
            continue;
        }
        let optional = |index| get(index).ok().filter(|s| !s.trim().is_empty());
        let path = PathBuf::from(path);
        sessions.push(ExternalSession {
            task_id: make_external_id(CliType::Codex, &sid),
            session_id: sid,
            cli_type: CliType::Codex,
            title,
            project_dir,
            updated_at: ts.max(0) as u64,
            model: optional(5),
            effort: optional(6),
            transcript_path: path.is_file().then_some(path),
        });
    }
    Some(sessions)
}

fn percent_decode_path(input: &str) -> String {
    percent_encoding::percent_decode_str(input).decode_utf8_lossy().into_owned()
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
        if let (Ok(oh), Ok(om)) = (s[pos + 1..pos + 3].parse::<i64>(), s[pos + 4..pos + 6].parse::<i64>()) {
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
        let path = uri.strip_prefix("file://").map(percent_decode_path).unwrap_or(uri);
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
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." || trimmed.contains('/') || trimmed.contains('\\') {
        return false;
    }
    home.join(".gemini/antigravity-cli/conversations").join(format!("{trimmed}.db")).is_file()
}

fn agy_transcript_path_in_root(root: &Path, conv_id: &str) -> Option<PathBuf> {
    let logs = root.join("brain").join(conv_id).join(".system_generated/logs");
    let full = logs.join("transcript_full.jsonl");
    if full.metadata().is_ok_and(|m| m.is_file() && m.len() > 0 && m.len() <= MAX_TRANSCRIPT_BYTES) {
        return Some(full);
    }
    let compact = logs.join("transcript.jsonl");
    compact.metadata().is_ok_and(|m| m.is_file() && m.len() > 0).then_some(compact)
}

fn agy_transcript_path(home: &Path, conv_id: &str) -> Option<PathBuf> {
    agy_transcript_path_in_root(&home.join(".gemini/antigravity-cli"), conv_id)
}

fn agy_sessions(home: &Path, cutoff: u64, id: Option<&str>) -> Option<Vec<ExternalSession>> {
    let db = open_ro_sqlite(&home.join(".gemini/antigravity-cli/conversation_summaries.db"))?;
    let filter = if id.is_some() {
        "WHERE conversation_id = ?1"
    } else {
        "WHERE parent_conversation_id = '' AND step_count > 0 ORDER BY last_modified_time DESC LIMIT ?1"
    };
    let mut stmt = db
        .prepare(&format!(
            "SELECT conversation_id, title, preview, workspace_uris, project_id, last_modified_time
         FROM conversation_summaries {filter}"
        ))
        .ok()?;
    let mut rows = match id {
        Some(sid) => stmt.query([sid]),
        None => stmt.query([(MAX_PER_PROVIDER * 3) as i64]),
    }
    .ok()?;
    let mut sessions = Vec::new();
    while let Ok(Some(row)) = rows.next() {
        let get = |index| row.get::<_, String>(index);
        let (Ok(sid), Ok(uris), Ok(project), Ok(time)) = (get(0), get(3), get(4), get(5)) else { continue };
        let Some(updated_at) = parse_iso_utc_ms(&time).or_else(|| id.map(|_| now_ms())) else { continue };
        if updated_at < cutoff || !agy_cli_has_conversation_in(home, &sid) {
            continue;
        }
        let dir = agy_classify_project_dir(&uris, &project, home);
        let Some(project_dir) = dir.or_else(|| id.map(|_| String::new())) else { continue };
        let Ok(title) = session_title(row, if id.is_some() { "Antigravity" } else { "" }) else { continue };
        if title.is_empty() {
            continue;
        }
        sessions.push(ExternalSession {
            task_id: make_external_id(CliType::Agy, &sid),
            transcript_path: agy_transcript_path(home, &sid),
            session_id: sid,
            cli_type: CliType::Agy,
            title,
            project_dir,
            updated_at,
            model: None,
            effort: None,
        });
        if sessions.len() == MAX_PER_PROVIDER {
            break;
        }
    }
    Some(sessions)
}

fn find_claude_transcript(home: &Path, cwd: &str, session_id: &str) -> Option<PathBuf> {
    let encoded = cwd.replace(|c: char| !c.is_ascii_alphanumeric(), "-");
    let path = home.join(".claude/projects").join(encoded).join(format!("{session_id}.jsonl"));
    path.is_file().then_some(path)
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
    all.extend(codex_sessions(&home, cutoff, None).unwrap_or_default());
    all.extend(agy_sessions(&home, cutoff, None).unwrap_or_default());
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
        if known_task_ids.contains(&ext.task_id) || known.contains(&(ext.cli_type, ext.session_id.clone())) {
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
        CliType::Codex => codex_sessions(&home, 0, Some(sid))?.pop(),
        CliType::Agy => agy_sessions(&home, 0, Some(sid))?.pop(),
        CliType::Claude => discover_claude(&home, 0).into_iter().find(|s| s.session_id == sid),
        CliType::GrokBuild => None,
    }
}

// Keep one recent transcript in memory. Re-resolve the provider path on every open,
// but allow a cursor to continue the same file without scanning the provider index.
struct Snapshot {
    task_id: String,
    path: PathBuf,
    stamp: FileStamp,
    items: Vec<ChatItem>,
}

#[derive(PartialEq)]
struct FileStamp {
    len: u64,
    modified: SystemTime,
    #[cfg(unix)]
    identity: (u64, u64, i64, i64),
}

fn stamp(path: &Path) -> Option<FileStamp> {
    #[cfg(unix)]
    use std::os::unix::fs::MetadataExt;
    let m = path.metadata().ok()?;
    Some(FileStamp {
        len: m.len(),
        modified: m.modified().ok()?,
        #[cfg(unix)]
        identity: (m.dev(), m.ino(), m.ctime(), m.ctime_nsec()),
    })
}

// Large input logs often contain megabytes of discarded output. Budget the
// retained vector and its nested buffers, independent of the source file size.
fn fits_history_budget(items: &Vec<ChatItem>) -> bool {
    fn heap<T>(list: &Vec<T>, extra: impl Fn(&T) -> usize) -> usize {
        list.capacity() * std::mem::size_of::<T>() + list.iter().map(extra).sum::<usize>()
    }

    const BUDGET: usize = 16 * 1024 * 1024;
    let mut bytes = items.capacity() * std::mem::size_of::<ChatItem>();
    for item in items {
        bytes += item.id.capacity() + item.text.capacity() + item.thinking.as_ref().map_or(0, String::capacity);
        if let Some(files) = &item.attachments {
            bytes += heap(files, String::capacity);
        }
        if let Some(steps) = &item.steps {
            bytes += heap(steps, |step| step.title.capacity());
        }
        if let Some(summary) = &item.turn_summary {
            bytes += heap(&summary.changed_files, |file| file.path.capacity()) + summary.plain_summary.capacity();
        }
        if let Some(tools) = &item.tools {
            bytes += heap(tools, |t| {
                t.tool_id.capacity() + t.action_label.capacity() + heap(&t.tail_lines, String::capacity)
            });
        }
        if bytes > BUDGET {
            return false;
        }
    }
    true
}

static HISTORY: Mutex<Option<Arc<Snapshot>>> = Mutex::new(None);

pub fn read_external_messages(task_id: &str, cursor: Option<u64>, limit: usize) -> Result<MessagePage, String> {
    read_page(task_id, cursor, limit, || find_external_session(task_id)?.transcript_path)
}

pub(crate) fn read_page(
    task_id: &str,
    cursor: Option<u64>,
    limit: usize,
    resolve: impl FnOnce() -> Option<PathBuf>,
) -> Result<MessagePage, String> {
    let page = |items: &[ChatItem]| paginate_items(items, cursor, limit.clamp(1, 250));
    let lock = || HISTORY.lock().unwrap_or_else(|e| e.into_inner());
    let cached = |path: Option<&Path>| {
        let snapshot = lock().clone()?;
        if snapshot.task_id != task_id || path.is_some_and(|p| p != snapshot.path) {
            return None;
        }
        (stamp(&snapshot.path)? == snapshot.stamp).then(|| page(&snapshot.items))
    };
    if cursor.is_some() {
        if let Some(page) = cached(None) {
            return Ok(page);
        }
    }
    let path = resolve();
    // A reopened session can now point at a different file, including a shorter one.
    let stale = lock().take_if(|s| s.task_id == task_id && Some(&s.path) != path.as_ref());
    drop(stale);
    let Some(path) = path else { return Ok(page(&[])) };
    if cursor.is_none() {
        if let Some(page) = cached(Some(&path)) {
            return Ok(page);
        }
    }
    let Some((cli, _)) = parse_external_id(task_id) else { return Ok(page(&[])) };
    let before = stamp(&path);
    let items = parse_transcript(&path, cli).map_err(|e| e.to_string())?;
    let result = page(&items);
    // Never cache files that changed during parsing or retain unbounded history.
    if let Some(stamp) = before.filter(|s| {
        result.next_cursor.is_some() && fits_history_budget(&items) && stamp(&path).as_ref() == Some(s)
    }) {
        let snapshot = Snapshot { task_id: task_id.to_owned(), path, stamp, items };
        let old = lock().replace(Arc::new(snapshot));
        drop(old);
    }
    Ok(result)
}

fn parse_transcript(path: &Path, cli: CliType) -> std::io::Result<Vec<ChatItem>> {
    let mut reader = BufReader::new(File::open(path)?);
    let mut buf = Vec::new();
    let mut error = None;
    let records = std::iter::from_fn(|| loop {
        buf.clear();
        match reader.read_until(b'\n', &mut buf) {
            Ok(0) => return None,
            Ok(_) => {
                if let Ok(record) = serde_json::from_slice::<Value>(&buf) {
                    return Some(record);
                }
            }
            Err(err) => {
                error = Some(err);
                return None;
            }
        }
    });
    let items = match cli {
        CliType::Codex => parse_codex_transcript(records),
        CliType::Claude => parse_claude_transcript(records),
        CliType::Agy => parse_agy_transcript(records),
        CliType::GrokBuild => vec![],
    };
    error.map_or(Ok(items), Err)
}

fn paginate_items(items: &[ChatItem], cursor: Option<u64>, limit: usize) -> MessagePage {
    let total_count = items.len();
    let end = match cursor {
        Some(c) => items.partition_point(|m| m.seq < c),
        None => items.len(),
    };
    let start = end.saturating_sub(limit);
    let page = items[start..end].to_vec();
    let next_cursor = (start > 0).then(|| page[0].seq);
    MessagePage { items: page, next_cursor, total_count }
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
    s.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("").to_owned()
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
    let clean =
        raw.trim().strip_prefix("file://").map(percent_decode_path).unwrap_or_else(|| raw.trim().to_owned());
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

fn string(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}

fn array(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}

fn timestamp(v: &Value) -> Option<u64> {
    v.as_str().and_then(parse_iso_utc_ms)
}

fn with_hint(label: &str, hint: &str, limit: usize) -> String {
    if hint.is_empty() {
        label.into()
    } else {
        format!("{label} {}", truncate_chars(hint, limit))
    }
}

fn tail_lines_from_text(raw: &str) -> Vec<String> {
    let mut tail: Vec<_> = raw
        .lines()
        .rev()
        .map(|s| s.trim_end_matches('\r'))
        .filter(|line| {
            let check = line.trim();
            !matches!(check, "" | "Command output:" | "Output:")
                && !check.starts_with("Created At:")
                && !check.starts_with("Completed At:")
        })
        .take(MAX_TAIL_LINES)
        .map(|s| truncate_chars(s, MAX_TAIL_LINE_CHARS))
        .collect();
    tail.reverse();
    tail
}

fn tool_card(tool_id: String, action_label: String) -> ToolActivityCard {
    ToolActivityCard {
        tool_id,
        action_label,
        status: ToolRunStatus::Done,
        tail_lines: vec![],
        log_file_path: None,
    }
}

fn finish_tool(items: &mut [ChatItem], slot: Option<&(usize, usize)>, content: &Value, failed: bool) {
    let Some(&(turn, index)) = slot else { return };
    if let Some(tool) = items[turn].tools.as_mut().and_then(|tools| tools.get_mut(index)) {
        if failed {
            tool.status = ToolRunStatus::Failed;
        }
        tool.tail_lines = match content.as_str() {
            Some(raw) => tail_lines_from_text(raw),
            None => tail_lines_from_text(&extract_text_parts(content)),
        };
    }
}

fn push_message(
    items: &mut Vec<ChatItem>,
    provider: &str,
    created_at: u64,
    role: MessageRole,
    text: String,
    attachments: Option<Vec<String>>,
) {
    let seq = items.len() as u64 + 1;
    items.push(ChatItem {
        id: format!("ext-{provider}-{seq}"),
        seq,
        role,
        text,
        attachments,
        created_at,
        thinking: None,
        thinking_ms: None,
        tools: None,
        steps: None,
        approval: None,
        turn_summary: None,
    });
}

fn ensure_assistant_turn(items: &mut Vec<ChatItem>, prefix: &str, ts: u64, split_if_has_text: bool) -> usize {
    let reuse = matches!(items.last(), Some(m) if m.role == MessageRole::Assistant && (!split_if_has_text || m.text.is_empty()));
    if reuse {
        return items.len() - 1;
    }
    push_message(items, prefix, ts, MessageRole::Assistant, String::new(), None);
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
    let clean =
        path.trim().strip_prefix("file://").map(percent_decode_path).unwrap_or_else(|| path.trim().to_owned());
    if clean.is_empty() {
        return;
    }
    let summary = item.turn_summary.get_or_insert_with(|| TurnSummaryCard {
        changed_files: Vec::new(),
        plain_summary: String::new(),
        preview_url: None,
    });
    if !summary.changed_files.iter().any(|f| f.path == clean) {
        summary.changed_files.push(ChangedFile::without_counts(clean));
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
    if let Some(parsed) = item.get("parsed_cmd").and_then(Value::as_array).and_then(|arr| arr.first()) {
        match parsed.get("type").and_then(Value::as_str) {
            Some("read") => {
                let target =
                    parsed.get("path").or_else(|| parsed.get("name")).and_then(Value::as_str).unwrap_or("");
                if !target.is_empty() {
                    return format!("Read {}", short_basename(target));
                }
            }
            Some("search") => {
                let q = parsed.get("query").or_else(|| parsed.get("cmd")).and_then(Value::as_str).unwrap_or("");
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

fn codex_extension(item: &Value) -> (String, Vec<String>) {
    let kind = string(&item["kind"]);
    let query = string(&item["query"]);
    if kind.starts_with("image_gen") {
        return ("Generate image".into(), tail_lines_from_text(string(&item["revisedPrompt"])));
    }
    if kind != "web.search" {
        let label = kind.replace('.', " ");
        return (with_hint(&label, query, 64), vec![]);
    }
    let query = item["query"].as_str().unwrap_or_else(|| string(&item["action"]["queries"][0]));
    let lines = array(&item["results"])
        .iter()
        .take(6)
        .filter_map(|result| {
            let title = string(&result["title"]);
            if title.is_empty() {
                return None;
            }
            let domain = string(&result["domain"]);
            let line = if domain.is_empty() { title.to_owned() } else { format!("{domain} — {title}") };
            Some(truncate_chars(&line, MAX_TAIL_LINE_CHARS))
        })
        .collect();
    (with_hint("Web search", &first_line_trimmed(query), 72), lines)
}

fn codex_completed(items: &mut Vec<ChatItem>, item: &Value, ts: u64, counter: &mut u64) {
    let kind = string(&item["type"]);
    let status = string(&item["status"]);
    let (prefix, label, tail, failed) = match kind {
        "UserMessage" | "AgentMessage" => {
            codex_message(items, kind == "UserMessage", &extract_text_parts(&item["content"]), ts);
            return;
        }
        "Reasoning" => {
            for key in ["summary_text", "raw_content"] {
                let parts: Vec<_> = array(&item[key])
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .collect();
                if !parts.is_empty() {
                    let idx = ensure_assistant_turn(items, "codex", ts, true);
                    push_thinking(&mut items[idx], &parts.join("\n\n"));
                    break;
                }
            }
            return;
        }
        "FileChange" => {
            let Some(changes) = item["changes"].as_object() else { return };
            let idx = ensure_assistant_turn(items, "codex", ts, true);
            for (path, detail) in changes {
                let verb = match string(&detail["type"]) {
                    "add" | "create" => "Write",
                    "delete" | "remove" => "Delete",
                    _ => "Edit",
                };
                *counter += 1;
                let diff = detail.get("unified_diff").unwrap_or(&detail["diff"]);
                let label = format!("{verb} {}", short_basename(path));
                let mut card = tool_card(format!("codex-file-{counter}"), label);
                card.tail_lines = tail_lines_from_text(string(diff));
                push_tool(&mut items[idx], card);
                record_changed_file(&mut items[idx], path);
            }
            return;
        }
        "CommandExecution" => {
            let failed = item["exit_code"].as_i64().is_some_and(|code| code != 0)
                || matches!(status, "failed" | "error" | "declined");
            let output = tail_lines_from_text(string(&item["aggregated_output"]));
            ("cmd", format_codex_command_label(item), output, failed)
        }
        "McpToolCall" => {
            let server = string(&item["server"]);
            let tool = item["tool"].as_str().unwrap_or("tool");
            let label = if server.is_empty() { tool.to_owned() } else { format!("{server} · {tool}") };
            let failed = matches!(status, "failed" | "error") || item["result"].get("Err").is_some();
            ("mcp", label, format_codex_mcp_result(&item["result"]), failed)
        }
        "Extension" if item["kind"] != "clock.sleep" => {
            let (label, lines) = codex_extension(item);
            ("ext", label, lines, false)
        }
        "ImageView" => {
            let Some(path) = item["path"].as_str() else { return };
            ("img", format!("View {}", short_basename(path)), vec![], false)
        }
        "SubAgentActivity" if item["kind"] == "started" => {
            let path = item["agent_path"].as_str().unwrap_or("subagent");
            ("sub", format!("Subagent {}", short_basename(path)), vec![], false)
        }
        _ => return,
    };
    *counter += 1;
    let id = item["id"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| format!("codex-{prefix}-{counter}"));
    let mut card = tool_card(id, label);
    card.tail_lines = tail;
    if failed {
        card.status = ToolRunStatus::Failed;
    }
    let idx = ensure_assistant_turn(items, "codex", ts, true);
    push_tool(&mut items[idx], card);
}

fn codex_message(items: &mut Vec<ChatItem>, user: bool, text: &str, ts: u64) {
    let text = text.trim();
    if text.is_empty() {
        return;
    }
    if user {
        push_message(items, "codex", ts, MessageRole::User, text.to_owned(), None);
    } else {
        let idx = ensure_assistant_turn(items, "codex", ts, false);
        append_assistant_text(&mut items[idx], text);
    }
}

fn parse_codex_transcript(records: impl Iterator<Item = Value>) -> Vec<ChatItem> {
    let mut events = Vec::new();
    let mut responses = Vec::new();
    let mut calls = HashMap::new();
    let mut counter = 0;

    for record in records {
        let p = &record["payload"];
        let kind = string(&p["type"]);
        let ts = timestamp(&record["timestamp"]).unwrap_or(0);
        match (string(&record["type"]), kind) {
            ("event_msg", "item_completed") => codex_completed(&mut events, &p["item"], ts, &mut counter),
            ("event_msg", "user_message" | "agent_message") => {
                codex_message(&mut events, kind == "user_message", string(&p["message"]), ts);
            }
            // Event messages take precedence. Avoid formatting duplicate fallback output.
            ("response_item", "message") if events.is_empty() => {
                let role = string(&p["role"]);
                if !matches!(role, "user" | "assistant") {
                    continue;
                }
                let text = extract_text_parts(&p["content"]);
                if role != "user" || !is_codex_injected_wrapper(&text) {
                    codex_message(&mut responses, role == "user", &text, ts);
                }
            }
            ("response_item", "function_call" | "custom_tool_call") => {
                let name = p["name"].as_str().unwrap_or("tool");
                let input = string(p.get("arguments").unwrap_or(&p["input"]));
                if name == "update_plan" {
                    let plan = serde_json::from_str(input).ok().as_ref().and_then(parse_steps_value);
                    if let Some(steps) = plan {
                        if events.is_empty() {
                            let idx = ensure_assistant_turn(&mut responses, "codex", ts, false);
                            responses[idx].steps = Some(steps);
                        }
                        continue;
                    }
                }
                // Both streams contribute to the generated tool IDs.
                counter += 1;
                if !events.is_empty() {
                    continue;
                }
                let id = string(&p["call_id"]);
                let tid = if id.is_empty() { format!("codex-call-{counter}") } else { id.to_owned() };
                let idx = ensure_assistant_turn(&mut responses, "codex", ts, true);
                let card = tool_card(tid, format_codex_call_label(name, input));
                if let Some(slot) = push_tool(&mut responses[idx], card) {
                    if !id.is_empty() {
                        calls.insert(id.to_owned(), (idx, slot));
                    }
                }
            }
            ("response_item", "function_call_output" | "custom_tool_call_output") if events.is_empty() => {
                finish_tool(&mut responses, calls.get(string(&p["call_id"])), &p["output"], false);
            }
            _ => {}
        }
    }
    if events.is_empty() {
        responses
    } else {
        events
    }
}

fn file_label(verb: &str, path: &str) -> (String, Option<String>) {
    if path.is_empty() {
        return (format!("{verb} file"), None);
    }
    let label = format!("{verb} {}", short_basename(path));
    (label, (verb != "Read").then(|| path.to_owned()))
}

fn described_tool(name: &str, description: &str) -> String {
    if description.is_empty() {
        name.to_owned()
    } else {
        format!("{name} · {}", truncate_chars(description, 64))
    }
}

fn format_claude_tool_label(name: &str, input: &Value) -> (String, Option<String>) {
    let path = string(&input["file_path"]);
    let label = match name {
        "Read" | "Write" => return file_label(name, path),
        "Edit" | "MultiEdit" | "NotebookEdit" => {
            let path = if path.is_empty() { string(&input["notebook_path"]) } else { path };
            return file_label("Edit", path);
        }
        "Bash" => {
            let cmd = first_line_trimmed(string(&input["command"]));
            with_hint("$", if cmd.is_empty() { "bash" } else { &cmd }, 96)
        }
        "Grep" | "Glob" => {
            let q = string(&input["pattern"]);
            if q.is_empty() {
                format!("Search {}", name.to_lowercase())
            } else {
                with_hint("Search", q, 72)
            }
        }
        "WebSearch" => with_hint("Web search", string(&input["query"]), 72),
        "WebFetch" => with_hint("Web fetch", string(&input["url"]), 72),
        _ => described_tool(name, string(&input["description"])),
    };
    (label, None)
}

fn parse_claude_transcript(records: impl Iterator<Item = Value>) -> Vec<ChatItem> {
    let mut items: Vec<ChatItem> = Vec::new();
    let mut last_assistant_msg_id: Option<String> = None;
    let mut tools_by_id: HashMap<String, (usize, usize)> = HashMap::new();
    let mut tool_counter: u64 = 0;

    for v in records {
        if v["isSidechain"] == true || v["isMeta"] == true {
            continue;
        }
        let ts = timestamp(&v["timestamp"]).unwrap_or(0);
        let msg = &v["message"];
        let blocks = array(&msg["content"]);
        match string(&v["type"]) {
            "user" => {
                for b in blocks.iter().filter(|b| b["type"] == "tool_result") {
                    let slot = tools_by_id.get(string(&b["tool_use_id"]));
                    finish_tool(&mut items, slot, &b["content"], b["is_error"] == true);
                }
                let text = extract_text_parts(&msg["content"]).trim().to_owned();
                if text.is_empty() || text.starts_with("<local-command") || text.starts_with("<command-name>") {
                    continue;
                }
                last_assistant_msg_id = None;
                push_message(&mut items, "claude", ts, MessageRole::User, text, None);
            }
            "assistant" => {
                let msg_id = msg.get("id").and_then(Value::as_str).map(str::to_owned);
                let mut text_chunk = String::new();
                let mut think_chunk = String::new();
                let mut tools: Vec<(ToolActivityCard, Option<String>)> = Vec::new();
                let mut parsed_steps: Option<Vec<TaskStep>> = None;
                for b in blocks {
                    match string(&b["type"]) {
                        "text" => text_chunk.push_str(string(&b["text"])),
                        "thinking" => think_chunk.push_str(string(&b["thinking"])),
                        "tool_use" if b["name"] == "TodoWrite" => {
                            parsed_steps = parse_steps_value(&b["input"]).or(parsed_steps);
                        }
                        "tool_use" => {
                            tool_counter += 1;
                            let name = b["name"].as_str().unwrap_or("Tool");
                            let tid = b["id"]
                                .as_str()
                                .filter(|s| !s.is_empty())
                                .map(str::to_owned)
                                .unwrap_or_else(|| format!("claude-tool-{tool_counter}"));
                            let (label, edited_file) = format_claude_tool_label(name, &b["input"]);
                            tools.push((tool_card(tid, label), edited_file));
                        }
                        _ => {}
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
                push_thinking(&mut items[idx], &think_chunk);
                for (card, edited_file) in tools {
                    let tid = card.tool_id.clone();
                    if let Some(tidx) = push_tool(&mut items[idx], card) {
                        tools_by_id.insert(tid, (idx, tidx));
                    }
                    if let Some(path) = edited_file {
                        record_changed_file(&mut items[idx], &path);
                    }
                }
                append_assistant_text(&mut items[idx], &text_chunk);
            }
            _ => {}
        }
    }
    items
}

fn unwrap_agy_user_request(raw: &str) -> String {
    if let Some(start) = raw.find("<USER_REQUEST>") {
        let rest = &raw[start + "<USER_REQUEST>".len()..];
        let body = rest.find("</USER_REQUEST>").map(|end| &rest[..end]).unwrap_or(rest);
        return body.trim().to_owned();
    }
    raw.trim().to_owned()
}

fn is_agy_meta_tool(name: &str) -> bool {
    let bare = name.rsplit(':').next().unwrap_or(name);
    matches!(bare, "update_focus" | "update_steps")
}

fn format_agy_tool_label(tc: &Value) -> (String, Option<String>) {
    let name = tc["name"].as_str().unwrap_or("tool");
    let bare = name.rsplit(':').next().unwrap_or(name);
    let arg = |keys: &[&str]| {
        keys.iter().map(|k| unquote_json_string(&tc["args"][*k])).find(|v| !v.is_empty()).unwrap_or_default()
    };
    let label = match bare {
        "run_command" => {
            let cmd = first_line_trimmed(&arg(&["CommandLine"]));
            let cmd = if cmd.is_empty() { arg(&["toolSummary"]) } else { cmd };
            with_hint("$", if cmd.is_empty() { "command" } else { &cmd }, 96)
        }
        "read_file" | "view_file" | "view_file_outline" | "view_code_item" => {
            return file_label("Read", &arg(&["Path", "AbsolutePath"]))
        }
        "edit_file" | "replace_file_content" | "multi_replace_file_content" => {
            return file_label("Edit", &arg(&["Path", "TargetFile"]))
        }
        "write_file" | "write_to_file" => return file_label("Write", &arg(&["Path", "TargetFile"])),
        "search_web" => with_hint("Web search", &first_line_trimmed(&arg(&["query"])), 72),
        "grep_search" | "find_by_name" | "list_dir" => {
            let q = arg(&["Query", "Pattern"]);
            let q = if q.is_empty() { short_basename(&arg(&["DirectoryPath"])) } else { q };
            with_hint("Search", if q.is_empty() { bare } else { &q }, 72)
        }
        "invoke_subagent" => with_hint("Subagent", &arg(&["Role", "TypeName"]), 64),
        _ => described_tool(bare.strip_prefix("mcp_").unwrap_or(bare), &arg(&["toolSummary"])),
    };
    (label, None)
}

fn agy_output_failed(status: Option<&str>, content: &str) -> bool {
    matches!(status, Some("ERROR" | "FAILED"))
        || content.lines().take(12).any(|line| {
            line.trim()
                .strip_prefix("Command exited with code ")
                .and_then(|s| s.trim().parse::<i32>().ok())
                .is_some_and(|code| code != 0)
        })
}

pub(crate) fn parse_steps_value(v: &Value) -> Option<Vec<TaskStep>> {
    let raw_list =
        v.get("steps").or_else(|| v.get("todos")).or_else(|| v.get("plan")).or_else(|| v.as_array().map(|_| v))?;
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
        let status =
            match entry.get("status").and_then(Value::as_str).unwrap_or("pending").to_ascii_lowercase().as_str() {
                "done" | "completed" => StepStatus::Done,
                "in_progress" | "inprogress" | "active" | "running" => StepStatus::InProgress,
                "failed" | "error" => StepStatus::Failed,
                "skipped" | "cancelled" | "canceled" => StepStatus::Skipped,
                _ => StepStatus::Pending,
            };
        out.push(TaskStep { title: title.to_owned(), status });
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

fn parse_agy_transcript(records: impl Iterator<Item = Value>) -> Vec<ChatItem> {
    let mut items: Vec<ChatItem> = Vec::new();
    let mut pending_tools: VecDeque<Option<(usize, usize)>> = VecDeque::new();
    let mut tool_counter: u64 = 0;
    let mut prev_ts: u64 = 0;

    for v in records {
        let ts = timestamp(&v["created_at"]).unwrap_or(0);
        match string(&v["type"]) {
            "USER_INPUT" => {
                pending_tools.clear();
                let raw = string(&v["content"]);
                let clean = unwrap_agy_user_request(raw);
                let attachments = extract_agy_uploaded_images(raw);
                if clean.is_empty() && attachments.is_none() {
                    prev_ts = ts;
                    continue;
                }
                push_message(&mut items, "agy", ts, MessageRole::User, clean, attachments);
            }
            "PLANNER_RESPONSE" => {
                pending_tools.clear();
                let content = string(&v["content"]).trim();
                let thinking = v["thinking"].as_str().map(str::trim).filter(|s| !s.is_empty());
                let calls = array(&v["tool_calls"]);
                let step_update = calls.iter().rev().find_map(|tc| {
                    let name = string(&tc["name"]).rsplit(':').next()?;
                    (name == "update_steps").then(|| parse_steps_value(&tc["args"]))?
                });
                let split = thinking.is_some() || calls.iter().any(|tc| !is_agy_meta_tool(string(&tc["name"])));
                if content.is_empty() && !split && step_update.is_none() {
                    if ts > 0 {
                        prev_ts = ts;
                    }
                    continue;
                }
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
                for tc in calls {
                    if is_agy_meta_tool(string(&tc["name"])) {
                        pending_tools.push_back(None);
                        continue;
                    }
                    tool_counter += 1;
                    let (label, edited_file) = format_agy_tool_label(tc);
                    let card = tool_card(format!("agy-tool-{tool_counter}"), label);
                    let slot = push_tool(&mut items[idx], card).map(|tidx| (idx, tidx));
                    pending_tools.push_back(slot);
                    if let Some(path) = edited_file {
                        record_changed_file(&mut items[idx], &path);
                    }
                }
                append_assistant_text(&mut items[idx], content);
            }
            "GENERIC" => {
                if let Some(Some(slot)) = pending_tools.pop_front() {
                    let failed = agy_output_failed(v["status"].as_str(), string(&v["content"]));
                    finish_tool(&mut items, Some(&slot), &v["content"], failed);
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

fn parse_quota(rl: &Value) -> Option<QuotaLimit> {
    let primary = &rl["primary"];
    let secondary = &rl["secondary"];
    Some(QuotaLimit {
        plan_type: rl["plan_type"].as_str().filter(|s| !s.is_empty()).map(str::to_owned),
        used_percent: primary["used_percent"].as_f64()?.clamp(0.0, 100.0),
        window_minutes: primary["window_minutes"].as_u64().unwrap_or(10080),
        resets_at_ms: primary["resets_at"].as_u64().map(|s| if s < 10_000_000_000 { s * 1000 } else { s }),
        secondary_used_percent: secondary["used_percent"].as_f64().map(|p| p.clamp(0.0, 100.0)),
        secondary_window_minutes: secondary["window_minutes"].as_u64(),
    })
}

fn count(v: &Value) -> u64 {
    v.as_u64().unwrap_or(0)
}

#[derive(Default)]
struct Usage {
    input: u64,
    output: u64,
    cached: u64,
    ts: u64,
}

impl Usage {
    fn add_to(&self, window: &mut UsageWindow) {
        window.input_tokens = window.input_tokens.saturating_add(self.input);
        window.output_tokens = window.output_tokens.saturating_add(self.output);
        window.cache_tokens = window.cache_tokens.saturating_add(self.cached);
    }
}

fn usage_records(file: impl BufRead, marker: &'static str) -> impl Iterator<Item = Value> {
    file.lines()
        .map_while(Result::ok)
        .filter(move |line| line.contains(marker))
        .filter_map(|line| serde_json::from_str(&line).ok())
}

// Both fields are cumulative. Try the last 64 KiB first and fall back to a full
// scan if either requested field is missing (e.g. after a large tool result).
fn codex_rollout(path: &Path, want_quota: bool) -> (Option<Usage>, Option<QuotaLimit>) {
    let Ok(file) = File::open(path) else { return (None, None) };
    let len = file.metadata().map_or(0, |m| m.len());
    let mut reader = BufReader::new(file);
    let mut start = len.saturating_sub(64 * 1024);
    loop {
        if start > 0 && (reader.seek(SeekFrom::Start(start)).is_err() || reader.skip_until(b'\n').is_err()) {
            start = 0;
            if reader.rewind().is_err() {
                return (None, None);
            }
        }
        let mut quota = None;
        let mut latest = None;
        for v in usage_records(&mut reader, r#""token_count""#) {
            if want_quota {
                quota = parse_quota(&v["payload"]["rate_limits"]).or(quota);
            }
            if let Some(u) = v.pointer("/payload/info/total_token_usage") {
                let cached = count(&u["cached_input_tokens"]);
                latest = Some(Usage {
                    input: count(&u["input_tokens"]).saturating_sub(cached),
                    output: count(&u["output_tokens"]),
                    cached,
                    ts: timestamp(&v["timestamp"]).unwrap_or(0),
                });
            }
        }
        if start == 0 || (latest.is_some() && (!want_quota || quota.is_some())) || reader.rewind().is_err() {
            return (latest, quota);
        }
        start = 0;
    }
}

fn finish_usage(
    cli_type: CliType,
    mut today: UsageWindow,
    mut week: UsageWindow,
    quota: Option<QuotaLimit>,
    last_active_ms: Option<u64>,
) -> ProviderUsage {
    for window in [&mut today, &mut week] {
        let total = window.input_tokens.saturating_add(window.output_tokens).saturating_add(window.cache_tokens);
        window.total_tokens = window.total_tokens.max(total);
    }
    ProviderUsage { cli_type, today, week, quota, last_active_ms }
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
        let (usage, limit) = codex_rollout(path, quota.is_none() && idx < 6);
        quota = quota.or(limit);
        if let Some(u) = usage {
            u.add_to(&mut week);
            if u.ts >= today_cutoff {
                u.add_to(&mut today);
            }
        }
    }
    finish_usage(CliType::Codex, today, week, quota, last_active_ms)
}

// The most recent qualifying record determines whether a session counts in each window.
fn sum_sessions(
    cli: CliType,
    mut files: Vec<(u64, PathBuf)>,
    today_cutoff: u64,
    week_cutoff: u64,
) -> ProviderUsage {
    let mut today = UsageWindow::default();
    let mut week = UsageWindow::default();
    let mut last_active_ms = None;
    files.sort_by_key(|a| std::cmp::Reverse(a.0));
    let claude = cli == CliType::Claude;
    let marker = if claude { r#""usage""# } else { r#""PLANNER_RESPONSE""# };
    for (mtime, path) in files.into_iter().take(MAX_PER_PROVIDER) {
        let Ok(file) = File::open(path) else { continue };
        let mut latest = None;
        let mut add = |u: Usage| {
            latest = Some(u.ts.max(latest.unwrap_or(0)));
            u.add_to(&mut week);
            if u.ts >= today_cutoff {
                u.add_to(&mut today);
            }
        };
        // Claude repeats partial counts for a message. Keep each field's high-water mark.
        let mut per_msg = HashMap::<String, Usage>::new();
        for v in usage_records(BufReader::new(file), marker) {
            let (raw, time) =
                if claude { (&v["message"]["usage"], &v["timestamp"]) } else { (&v, &v["created_at"]) };
            let ts = timestamp(time).unwrap_or(mtime);
            if ts < week_cutoff {
                continue;
            }
            let input = count(&raw["input_tokens"]);
            let output = count(&raw["output_tokens"]);
            let cached = if claude {
                count(&raw["cache_read_input_tokens"]).saturating_add(count(&raw["cache_creation_input_tokens"]))
            } else {
                count(&raw["cache_read_tokens"])
            };
            if input == 0 && output == 0 && cached == 0 {
                continue;
            }
            let id = string(&v["message"]["id"]);
            if claude && !id.is_empty() {
                let u = per_msg.entry(id.to_owned()).or_default();
                u.input = u.input.max(input);
                u.output = u.output.max(output);
                u.cached = u.cached.max(cached);
                u.ts = u.ts.max(ts);
            } else {
                add(Usage { input, output, cached, ts });
            }
        }
        per_msg.into_values().for_each(add);
        if let Some(ts) = latest {
            week.session_count += 1;
            if ts >= today_cutoff {
                today.session_count += 1;
            }
            last_active_ms = Some(ts.max(last_active_ms.unwrap_or(0)));
        }
    }
    finish_usage(cli, today, week, None, last_active_ms)
}

fn collect_claude_usage(home: &Path, today_cutoff: u64, week_cutoff: u64) -> ProviderUsage {
    let mut files = Vec::new();
    collect_recent_jsonl_recursive(&home.join(".claude/projects"), week_cutoff, &mut files);
    sum_sessions(CliType::Claude, files, today_cutoff, week_cutoff)
}

fn collect_agy_usage(home: &Path, today_cutoff: u64, week_cutoff: u64) -> ProviderUsage {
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
                if mtime >= week_cutoff && by_conv.get(&conv_name).is_none_or(|(prev, _)| mtime > *prev) {
                    by_conv.insert(conv_name, (mtime, p));
                }
            }
        }
    }
    sum_sessions(CliType::Agy, by_conv.into_values().collect(), today_cutoff, week_cutoff)
}

pub fn collect_provider_usage() -> UsageOverview {
    let now = now_ms();
    let today_cutoff = now.saturating_sub(24 * 3600 * 1000);
    let week_cutoff = now.saturating_sub(7 * 24 * 3600 * 1000);
    let Some(home) = home_dir() else {
        return UsageOverview { providers: vec![], collected_at_ms: now };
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
    fn pages_are_isolated_and_invalidate_on_append_replacement_and_removal() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("history.jsonl");
        let line = |word: &str| {
            format!(
                "{}\n",
                serde_json::json!({
                    "type": "event_msg", "payload": { "type": "user_message", "message": word }
                })
            )
        };
        let log = line("one") + "malformed\n" + &line("two") + &line("three");
        fs::write(&path, &log).unwrap();
        let id = "ext:codex:paging";
        let load = |cursor| read_page(id, cursor, 1, || path.is_file().then(|| path.clone())).unwrap();
        let first = load(None);
        assert_eq!(first.total_count, 3);
        let mut oversized = first.items.clone();
        oversized[0].text = String::with_capacity(16 * 1024 * 1024);
        assert!(!fits_history_budget(&oversized));
        let next = read_page(id, first.next_cursor, 1, || panic!("cache miss")).unwrap();
        assert_eq!(next.items[0].text, "two");
        assert_eq!(next.next_cursor, Some(2));
        assert!(load(Some(1)).items.is_empty());
        let other = read_page("ext:codex:other", Some(3), 1, || None).unwrap();
        assert!(other.items.is_empty());
        fs::write(&path, format!("{}{}", log, line("four"))).unwrap();
        assert_eq!(load(Some(3)).total_count, 4);
        let replacement = tmp.path().join("replacement");
        fs::write(&replacement, log.replace("two", "new") + &line("four")).unwrap();
        fs::rename(replacement, &path).unwrap();
        assert_eq!(load(Some(3)).items[0].text, "new");
        fs::remove_file(&path).unwrap();
        assert!(load(Some(3)).items.is_empty());
    }

    #[test]
    fn fallback_calls_keep_order_and_only_the_last_meaningful_lines() {
        use serde_json::json;
        let output = (0..20).map(|n| format!("line {n}\nOutput:\n")).collect::<String>() + "Completed At: now\n";
        let records = [
            json!({"type":"response_item","payload":{"type":"function_call","call_id":"a","name":"shell"}}),
            json!({"type":"response_item","payload":{"type":"function_call_output","call_id":"a","output":output}}),
        ];
        let items = parse_codex_transcript(records.clone().into_iter());
        let lines = &items[0].tools.as_ref().unwrap()[0].tail_lines;
        assert_eq!(lines.len(), MAX_TAIL_LINES);
        assert_eq!(lines[0], "line 8");
        assert_eq!(lines[11], "line 19");
        let event = json!({"type":"event_msg","payload":{"type":"user_message","message":"event wins"}});
        let preferred = parse_codex_transcript(records.into_iter().chain([event]));
        assert_eq!(preferred.len(), 1);
        assert_eq!(preferred[0].text, "event wins");
    }

    #[test]
    fn cumulative_usage_and_quota_can_be_on_different_sides_of_the_tail() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("history.jsonl");
        let early = r#"{"payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":7}}}}"#;
        let late = r#"{"payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":9,"cached_input_tokens":2}}}}"#;
        fs::write(&path, format!("{early}\n{}\n{late}\n{{partial", "z".repeat(70_000))).unwrap();
        let (usage, quota) = codex_rollout(&path, true);
        assert_eq!(usage.unwrap().input, 7);
        assert_eq!(quota.unwrap().used_percent, 7.0);
        assert_eq!(codex_rollout(&path, false).0.unwrap().cached, 2);
    }

    #[test]
    fn parses_iso_utc_and_unwraps_agy_user_request() {
        assert_eq!(parse_iso_utc_ms("2026-12-06T09:00:00Z"), parse_iso_utc_ms("2026-12-06 09:00:00.000+00:00"));
        assert_eq!(
            unwrap_agy_user_request(
                "<USER_REQUEST>\n帮我看下这个仓库\n</USER_REQUEST>\n<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>"
            ),
            "帮我看下这个仓库"
        );
        assert_eq!(parse_external_id("ext:codex:019c-abc"), Some((CliType::Codex, "019c-abc")));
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
        let agy_msgs = parse_transcript(&agy_file, CliType::Agy).unwrap();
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
        assert_eq!(agy_msgs[1].turn_summary.as_ref().unwrap().changed_files[0].path, "/repo/src/App.svelte");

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
        let codex_msgs = parse_transcript(&codex_file, CliType::Codex).unwrap();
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
        assert_eq!(codex_msgs[1].turn_summary.as_ref().unwrap().changed_files[0].path, "/repo/src/main.rs");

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
        let claude_msgs = parse_transcript(&claude_file, CliType::Claude).unwrap();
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
        let q = codex_rollout(&rollout, true).1.expect("quota parsed");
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

        assert_eq!(agy_transcript_path(home, "cli-1"), Some(cli_logs.join("transcript.jsonl")));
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
        let msgs = parse_transcript(&agy_file, CliType::Agy).unwrap();
        assert_eq!(msgs.len(), 2);
        assert_eq!(msgs[0].attachments.as_deref(), Some(&["/tmp/screen.png".to_string()][..]));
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
