//! 单写线程 SQLite WAL 存储。读者通过只读连接读取一致的游标分页快照。

use crate::protocol::*;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, Row};
use serde::{de::DeserializeOwned, Serialize};
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use unicode_segmentation::UnicodeSegmentation;

pub(crate) fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
type Result<T> = std::result::Result<T, String>;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn json<T: Serialize>(v: &T) -> rusqlite::Result<String> {
    serde_json::to_string(v).map_err(|e| rusqlite::Error::ToSqlConversionFailure(Box::new(e)))
}
fn decode<T: DeserializeOwned>(s: String) -> rusqlite::Result<T> {
    serde_json::from_str(&s).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
    })
}

type Ack = Box<dyn FnOnce(Result<()>) + Send>;
type WriteJob = Box<dyn FnOnce(&Connection) -> Ack + Send>;

fn write_job<T: Send + 'static>(
    op: impl FnOnce(&Connection) -> rusqlite::Result<T> + Send + 'static,
    reply: impl FnOnce(Result<T>) + Send + 'static,
) -> WriteJob {
    Box::new(move |db| {
        let result = (|| {
            db.execute_batch("SAVEPOINT job")?;
            match op(db) {
                Ok(value) => {
                    db.execute_batch("RELEASE job")?;
                    Ok(value)
                }
                Err(error) => {
                    db.execute_batch("ROLLBACK TO job; RELEASE job")?;
                    Err(error)
                }
            }
        })()
        .map_err(err);
        Box::new(move |committed| reply(committed.and(result)))
    })
}

#[derive(Clone)]
pub struct StorageEngine {
    tx: mpsc::SyncSender<WriteJob>,
    reader: Arc<Mutex<Connection>>,
    pub(crate) data_dir: PathBuf,
    pub(crate) logs: PathBuf,
}

const MESSAGE_PAGE_SQL:&str = "SELECT id,seq,role,text,created,attachments,approval,summary,
            CASE WHEN EXISTS(SELECT 1 FROM tools WHERE task=?1) THEN nullif((SELECT json_group_array(json(card) ORDER BY rowid) FROM tools WHERE task=m.task AND msg=m.id),'[]') END, thinking, steps, thinking_ms
            FROM messages m WHERE task=?1 AND seq<?2 ORDER BY seq DESC LIMIT ?3";
const SCHEMA: &str = "
PRAGMA journal_mode=WAL;
PRAGMA synchronous=NORMAL;
PRAGMA temp_store=MEMORY;
PRAGMA mmap_size=67108864;
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS tasks (
 seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, title TEXT NOT NULL,
 dir TEXT NOT NULL, cli TEXT NOT NULL, status TEXT NOT NULL, updated INTEGER NOT NULL,
 rollback INTEGER NOT NULL DEFAULT 0, preview TEXT, summary TEXT, session TEXT);
CREATE TABLE IF NOT EXISTS messages (
 task TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, seq INTEGER NOT NULL, id TEXT NOT NULL,
 role TEXT NOT NULL, text TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL,
 attachments TEXT, approval TEXT, summary TEXT, PRIMARY KEY(task,seq), UNIQUE(task,id));
CREATE TABLE IF NOT EXISTS tools (
 task TEXT NOT NULL, msg TEXT NOT NULL, id TEXT NOT NULL, card TEXT NOT NULL, UNIQUE(task,msg,id),
 FOREIGN KEY(task,msg) REFERENCES messages(task,id) ON DELETE CASCADE);";

pub fn is_dev_channel() -> bool {
    is_dev_channel_with(
        std::env::var("AIRCURSOR_CHANNEL").ok().as_deref(),
        cfg!(debug_assertions),
    )
}

pub fn runtime_channel() -> RuntimeChannel {
    if is_dev_channel() {
        RuntimeChannel::Dev
    } else {
        RuntimeChannel::Release
    }
}

fn is_dev_channel_with(channel_env: Option<&str>, debug_build: bool) -> bool {
    match channel_env.map(str::trim).filter(|s| !s.is_empty()) {
        Some(v) if v.eq_ignore_ascii_case("dev") => true,
        Some(v) if v.eq_ignore_ascii_case("release") => false,
        _ => debug_build,
    }
}

pub fn resolve_data_dir() -> Result<PathBuf> {
    let override_dir = std::env::var("AIRCURSOR_DATA_DIR").ok();
    let channel_env = std::env::var("AIRCURSOR_CHANNEL").ok();
    let home = std::env::var_os("HOME");
    resolve_data_dir_with(
        override_dir.as_deref(),
        channel_env.as_deref(),
        home.as_deref(),
        cfg!(debug_assertions),
    )
}

fn resolve_data_dir_with(
    override_dir: Option<&str>,
    channel_env: Option<&str>,
    home: Option<&std::ffi::OsStr>,
    debug_build: bool,
) -> Result<PathBuf> {
    if let Some(raw) = override_dir.map(str::trim).filter(|s| !s.is_empty()) {
        if raw == "~" {
            return home.map(PathBuf::from).ok_or_else(|| "HOME is unset".to_owned());
        }
        if let Some(rest) = raw.strip_prefix("~/") {
            let base = home.map(PathBuf::from).ok_or("HOME is unset")?;
            return Ok(base.join(rest));
        }
        return Ok(PathBuf::from(raw));
    }
    let home_dir = home.map(PathBuf::from).ok_or("HOME is unset")?;
    let folder = if is_dev_channel_with(channel_env, debug_build) {
        ".air-cursor-dev"
    } else {
        ".air-cursor"
    };
    Ok(home_dir.join(folder))
}

impl StorageEngine {
    pub fn open_default() -> Result<Self> {
        Self::open(&resolve_data_dir()?.join("state.sqlite3"))
    }

    pub(crate) fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    pub(crate) fn attachments_dir(&self) -> PathBuf {
        self.data_dir.join("attachments")
    }

    pub(crate) fn open(path: &Path) -> Result<Self> {
        let dir = path.parent().ok_or("database needs a parent directory")?;
        std::fs::create_dir_all(dir).map_err(err)?;
        let mut db = Connection::open(path).map_err(err)?;
        db.execute_batch(SCHEMA).map_err(err)?;
        let migration = db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(err)?;
        let user_ver: u32 = migration
            .pragma_query_value(None, "user_version", |r| r.get(0))
            .map_err(err)?;
        if user_ver < 1 {
            migration
                .execute_batch(
                    "ALTER TABLE messages ADD COLUMN thinking TEXT;
                ALTER TABLE tasks ADD COLUMN auto_title INTEGER NOT NULL DEFAULT 0;
                PRAGMA user_version=1;",
                )
                .map_err(err)?;
        }
        if user_ver < 2 {
            migration
                .execute_batch(
                    "ALTER TABLE tasks ADD COLUMN model TEXT;
                ALTER TABLE tasks ADD COLUMN effort TEXT;
                ALTER TABLE tasks ADD COLUMN fast_mode INTEGER NOT NULL DEFAULT 0;
                PRAGMA user_version=2;",
                )
                .map_err(err)?;
        }
        if user_ver < 3 {
            backfill_placeholder_titles(&migration).map_err(err)?;
            migration
                .execute_batch("PRAGMA user_version=3;")
                .map_err(err)?;
        }
        if user_ver < 4 {
            migration
                .execute_batch(
                    "ALTER TABLE tasks ADD COLUMN execution_mode TEXT;
                ALTER TABLE messages ADD COLUMN steps TEXT;
                ALTER TABLE messages ADD COLUMN thinking_ms INTEGER;
                PRAGMA user_version=4;",
                )
                .map_err(err)?;
        }
        if user_ver < 5 {
            migration
                .execute_batch(
                    "CREATE TABLE IF NOT EXISTS automations (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    prompt TEXT NOT NULL,
                    dir TEXT NOT NULL,
                    cli TEXT NOT NULL,
                    interval_minutes INTEGER NOT NULL,
                    enabled INTEGER NOT NULL DEFAULT 1,
                    last_run_at INTEGER,
                    last_task_id TEXT,
                    created_at INTEGER NOT NULL
                );
                PRAGMA user_version=5;",
                )
                .map_err(err)?;
        }
        migration.commit().map_err(err)?;
        // A restarted app has no in-flight children.
        db.execute(
            "UPDATE tasks SET status=?1 WHERE status IN (?2,?3)",
            params![
                json(&TaskStatus::Error).map_err(err)?,
                json(&TaskStatus::Running).map_err(err)?,
                json(&TaskStatus::WaitingApproval).map_err(err)?
            ],
        )
        .map_err(err)?;
        let reader = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(err)?;
        reader
            .execute_batch("PRAGMA mmap_size=67108864; PRAGMA temp_store=MEMORY;")
            .map_err(err)?;
        // Warm the WAL -shm read-mark once on open so the user's first page read never pays cold WAL recovery.
        let _: Option<i64> = reader
            .query_row("SELECT seq FROM tasks LIMIT 1", [], |r| r.get(0))
            .optional()
            .map_err(err)?;
        reader.prepare_cached(MESSAGE_PAGE_SQL).map_err(err)?;
        let (tx, rx) = mpsc::sync_channel::<WriteJob>(512);
        thread::Builder::new()
            .name("aircursor-sqlite".into())
            .spawn(move || {
                while let Ok(first) = rx.recv() {
                    // Each job uses a savepoint so one invalid request cannot roll back its neighbors.
                    let mut batch = vec![first];
                    batch.extend(rx.try_iter().take(127));
                    let tx = match db.transaction() {
                        Ok(tx) => tx,
                        Err(e) => {
                            eprintln!("SQLite transaction failed: {e}");
                            break;
                        }
                    };
                    let acks: Vec<_> = batch.into_iter().map(|job| job(&tx)).collect();
                    let committed = tx.commit().map_err(err);
                    for ack in acks {
                        ack(committed.clone());
                    }
                }
            })
            .map_err(err)?;
        Ok(Self {
            tx,
            reader: Arc::new(Mutex::new(reader)),
            data_dir: dir.to_path_buf(),
            logs: dir.join("logs"),
        })
    }

    fn write<T: Send + 'static>(
        &self,
        op: impl FnOnce(&Connection) -> rusqlite::Result<T> + Send + 'static,
    ) -> Result<T> {
        let (send, recv) = mpsc::sync_channel(1);
        self.tx
            .send(write_job(op, move |result| {
                let _ = send.send(result);
            }))
            .map_err(|_| "SQLite writer stopped")?;
        recv.recv()
            .map_err(|_| "SQLite transaction interrupted".to_string())?
    }

    fn lock_reader(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.reader.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn list_tasks(&self, cursor: Option<u64>, limit: usize) -> Result<Vec<TaskSummary>> {
        let db = self.lock_reader();
        let mut sql = db
            .prepare_cached(
                "SELECT id,title,dir,cli,status,updated,preview,summary,model,effort,fast_mode,execution_mode
                 FROM tasks
                 WHERE seq < ? AND EXISTS (SELECT 1 FROM messages WHERE messages.task = tasks.id)
                 ORDER BY seq DESC LIMIT ?",
            )
            .map_err(err)?;
        let rows = sql
            .query_map(params![bound(cursor), sql_u64(limit as u64)], task_row)
            .map_err(err)?;
        rows.collect::<rusqlite::Result<_>>().map_err(err)
    }
    pub fn list_known_sessions(&self) -> Result<Vec<(CliType, String)>> {
        let db = self.lock_reader();
        let mut sql = db
            .prepare_cached(
                "SELECT cli, session FROM tasks WHERE session IS NOT NULL AND session != ''",
            )
            .map_err(err)?;
        let rows = sql
            .query_map([], |r| Ok((decode::<CliType>(r.get(0)?)?, r.get::<_, String>(1)?)))
            .map_err(err)?;
        rows.collect::<rusqlite::Result<_>>().map_err(err)
    }
    pub fn get_task(&self, id: &str) -> Result<TaskSummary> {
        self.lock_reader()
            .query_row(
                "SELECT id,title,dir,cli,status,updated,preview,summary,model,effort,fast_mode,execution_mode FROM tasks WHERE id=?",
                [id],
                task_row,
            )
            .map_err(err)
    }
    #[allow(clippy::too_many_arguments)]
    pub fn adopt_external_task(
        &self,
        task_id: String,
        title: String,
        dir: String,
        cli: CliType,
        session_id: String,
        model: Option<String>,
        effort: Option<String>,
        history: Vec<ChatItem>,
    ) -> Result<TaskSummary> {
        let id = task_id.clone();
        self.write(move |db| {
            let now = now_ms();
            db.execute(
                "INSERT OR IGNORE INTO tasks(id,title,dir,cli,status,updated,auto_title,model,effort,fast_mode,session)
                 VALUES(?,?,?,?,?,?,0,?,?,0,?)",
                params![
                    task_id,
                    title,
                    dir,
                    json(&cli)?,
                    json(&TaskStatus::Idle)?,
                    sql_u64(now),
                    model,
                    effort,
                    session_id
                ],
            )?;
            let existing: u64 = db.query_row(
                "SELECT COUNT(*) FROM messages WHERE task=?",
                [&task_id],
                |r| get_u64(r, 0),
            )?;
            if existing == 0 {
                let mut ins = db.prepare_cached(
                    "INSERT INTO messages(task,seq,id,role,text,created,summary,thinking,steps,thinking_ms) VALUES(?,?,?,?,?,?,?,?,?,?)",
                )?;
                let mut ins_tool = db.prepare_cached(
                    "INSERT OR IGNORE INTO tools(task,msg,id,card) VALUES(?,?,?,?)",
                )?;
                for (idx, item) in history.iter().enumerate() {
                    let seq = (idx as u64) + 1;
                    let msg_id = format!("hist-{seq}");
                    let summary_json = item.turn_summary.as_ref().map(json).transpose()?;
                    let steps_json = item.steps.as_ref().map(json).transpose()?;
                    ins.execute(params![
                        task_id,
                        sql_u64(seq),
                        msg_id,
                        json(&item.role)?,
                        item.text,
                        sql_u64(item.created_at),
                        summary_json,
                        item.thinking,
                        steps_json,
                        item.thinking_ms.map(sql_u64)
                    ])?;
                    if let Some(tools) = &item.tools {
                        for tool in tools {
                            ins_tool.execute(params![
                                task_id,
                                msg_id,
                                tool.tool_id,
                                json(tool)?
                            ])?;
                        }
                    }
                }
            }
            Ok(())
        })?;
        self.get_task(&id)
    }
    pub fn create_task(
        &self,
        dir: String,
        cli: CliType,
        title: Option<String>,
    ) -> Result<TaskSummary> {
        self.create_task_with_config(dir, cli, title, None, None, false, ExecutionMode::Default)
    }
    #[allow(clippy::too_many_arguments)]
    pub fn create_task_with_config(
        &self,
        dir: String,
        cli: CliType,
        title: Option<String>,
        model: Option<String>,
        effort: Option<String>,
        fast_mode: bool,
        execution_mode: ExecutionMode,
    ) -> Result<TaskSummary> {
        let model = model.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
        let effort = effort.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
        let id = self.write(move |db| {
            let folder = if dir.trim().is_empty() {
                "New Conversation"
            } else {
                Path::new(&dir).file_name().and_then(|s| s.to_str()).unwrap_or("project")
            };
            let auto_title = title.as_deref().is_none_or(|s| s.trim().is_empty());
            let title = title.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty())
                .unwrap_or_else(|| folder.to_owned());
            // Preserve the public task-{hex} format. Its numeric suffix is the
            // stable exclusive cursor, including for tasks created in the same ms.
            let now = sql_u64(now_ms());
            db.query_row(
                "WITH next(n) AS (SELECT max(?, coalesce((SELECT seq FROM sqlite_sequence WHERE name='tasks'),0)+1))
                 INSERT INTO tasks(seq,id,title,dir,cli,status,updated,auto_title,model,effort,fast_mode,execution_mode)
                 SELECT n,printf('task-%x',n),?,?,?,?,?,?,?,?,?,? FROM next RETURNING id",
                params![now,title,dir,json(&cli)?,json(&TaskStatus::Idle)?,now,auto_title,model,effort,fast_mode,json(&execution_mode)?],
                |row|row.get::<_,String>(0),
            )
        })?;
        self.get_task(&id)
    }
    pub fn update_task_config(
        &self,
        id: &str,
        model: Option<String>,
        effort: Option<String>,
        fast_mode: bool,
        execution_mode: Option<ExecutionMode>,
    ) -> Result<TaskSummary> {
        let task = id.to_owned();
        let model = model.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
        let effort = effort.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
        self.write(move |db| {
            let mode_json = execution_mode.map(|m| json(&m)).transpose()?;
            db.execute(
                "UPDATE tasks SET model=?,effort=?,fast_mode=?,execution_mode=COALESCE(?,execution_mode) WHERE id=?",
                params![model, effort, fast_mode, mode_json, task],
            )?;
            db.query_row(
                "SELECT id,title,dir,cli,status,updated,preview,summary,model,effort,fast_mode,execution_mode FROM tasks WHERE id=?",
                [&task],
                task_row,
            )
        })
    }
    pub fn rename_task(&self, id: &str, title: String) -> Result<TaskSummary> {
        let title = title.trim().to_owned();
        if title.is_empty() {
            return Err("任务名不能为空".into());
        }
        let task = id.to_owned();
        self.write(move |db|{
            db.execute("UPDATE tasks SET title=?,auto_title=0,updated=? WHERE id=?",params![title,sql_u64(now_ms()),task])?;
            db.query_row("SELECT id,title,dir,cli,status,updated,preview,summary,model,effort,fast_mode,execution_mode FROM tasks WHERE id=?", [&task],task_row)
        })
    }
    pub fn remove_task(&self, id: &str) -> Result<()> {
        let id = id.to_owned();
        self.write(move |db| db.execute("DELETE FROM tasks WHERE id=?", [id]).map(|_| ()))
    }

    pub(crate) fn local_path(&self, path: &Path) -> Result<PathBuf> {
        let expanded;
        let path = if let Ok(rest) = path.strip_prefix("~") {
            expanded = PathBuf::from(std::env::var_os("HOME").ok_or("missing HOME")?).join(rest);
            &expanded
        } else {
            path
        };
        if !path.is_absolute() {
            return Err("需要绝对路径".into());
        }
        let cleaned_buf;
        let path = if !path.exists() {
            if let Some(stripped) = strip_line_col_suffix(path) {
                cleaned_buf = stripped;
                &cleaned_buf
            } else {
                path
            }
        } else {
            path
        };
        let target = path.canonicalize().map_err(err)?;
        let log_root = self
            .logs
            .parent()
            .ok_or("invalid log root")?
            .canonicalize()
            .map_err(err)?
            .join("logs");
        if target.starts_with(log_root) {
            return Ok(target);
        }
        let db = self.lock_reader();
        let mut query = db
            .prepare_cached("SELECT DISTINCT dir FROM tasks")
            .map_err(err)?;
        let mut rows = query.query([]).map_err(err)?;
        while let Some(row) = rows.next().map_err(err)? {
            let dir = row.get_ref(0).map_err(err)?.as_str().map_err(err)?;
            // SessionPool registers the canonical project directory on creation.
            if Path::new(dir).is_absolute() && target.starts_with(dir) {
                return Ok(target);
            }
        }
        Err("路径不在任务项目或 AirCursor 日志目录内".into())
    }
    pub fn get_messages(
        &self,
        task: &str,
        cursor: Option<u64>,
        limit: usize,
    ) -> Result<MessagePage> {
        let mut db = self.lock_reader();
        let tx = db.transaction().map_err(err)?;
        let total_count = tx
            .query_row(
                "SELECT COALESCE(MAX(seq),0) FROM messages WHERE task=?",
                [task],
                |r| Ok(get_u64(r, 0)? as usize),
            )
            .map_err(err)?;
        let limit = limit.clamp(1, 250);
        let mut sql = tx.prepare_cached(MESSAGE_PAGE_SQL).map_err(err)?;
        let mut items = sql
            .query_map(params![task, bound(cursor), sql_u64((limit + 1) as u64)], |r| {
                let tools = r.get::<_, Option<String>>(8)?.map(decode).transpose()?;
                Ok(ChatItem {
                    id: r.get(0)?,
                    seq: get_u64(r, 1)?,
                    role: serde_json::from_slice(r.get_ref(2)?.as_bytes()?).map_err(|e| {
                        rusqlite::Error::FromSqlConversionFailure(
                            2,
                            rusqlite::types::Type::Text,
                            Box::new(e),
                        )
                    })?,
                    text: r.get(3)?,
                    created_at: get_u64(r, 4)?,
                    thinking: r.get(9)?,
                    thinking_ms: r.get::<_, Option<i64>>(11)?.map(|v| v.max(0) as u64),
                    attachments: r.get::<_, Option<String>>(5)?.map(decode).transpose()?,
                    approval: r.get::<_, Option<String>>(6)?.map(decode).transpose()?,
                    turn_summary: r.get::<_, Option<String>>(7)?.map(decode).transpose()?,
                    tools,
                    steps: r.get::<_, Option<String>>(10)?.map(decode).transpose()?,
                })
            })
            .map_err(err)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(err)?;
        let more = items.len() > limit;
        items.truncate(limit);
        items.reverse();
        Ok(MessagePage {
            next_cursor: more.then(|| items[0].seq),
            items,
            total_count,
        })
    }

    pub(crate) fn next_seq(&self, task: &str) -> Result<u64> {
        self.lock_reader()
            .query_row(
                "SELECT COALESCE(MAX(seq),0)+1 FROM messages WHERE task=?",
                [task],
                |r| get_u64(r, 0),
            )
            .map_err(err)
    }

    pub(crate) fn begin_turn(
        &self,
        task: &str,
        seq: u64,
        text: String,
        attachments: Option<Vec<String>>,
    ) -> Result<(ChatItem, Option<String>)> {
        let task = task.to_owned();
        self.write(move |db|{
            let now=now_ms();
            let now_sql=sql_u64(now);
            let id=format!("user-{seq}");
            db.execute("INSERT INTO messages(task,seq,id,role,text,created,attachments) VALUES(?,?,?,?,?,?,?)",
                params![task,sql_u64(seq),id,json(&MessageRole::User)?,text,now_sql,attachments.as_ref().map(json).transpose()?])?;
            db.execute("INSERT INTO messages(task,seq,id,role,created) VALUES(?,?,?,?,?)",params![task,sql_u64(seq+1),format!("assistant-{}",seq+1),json(&MessageRole::Assistant)?,now_sql])?;
            db.execute("UPDATE tasks SET status=?,updated=? WHERE id=?",params![json(&TaskStatus::Running)?,now_sql,task])?;
            let auto_title = if seq==1 && !text.trim().is_empty() {
                let title = distill_session_title(&text);
                if !title.is_empty() {
                    let updated=db.execute("UPDATE tasks SET title=?,auto_title=0 WHERE id=? AND auto_title=1",params![title,task])?;
                    (updated==1).then_some(title)
                } else {
                    None
                }
            }else{None};
            Ok((ChatItem{id,seq,role:MessageRole::User,text,thinking:None,thinking_ms:None,attachments,tools:None,steps:None,approval:None,turn_summary:None,created_at:now},auto_title))
        })
    }

    pub(crate) async fn apply_events(
        &self,
        events: Vec<TaskEventEnvelope>,
    ) -> Result<Vec<TaskEventEnvelope>> {
        let (send, recv) = tokio::sync::oneshot::channel();
        let job = write_job(
            move |db| {
                for ev in &events {
                    let task = &ev.task_id;
                    match &ev.payload {
                        TaskStreamPayload::TextDelta { message_id, delta } => {
                            db.prepare_cached(
                                "UPDATE messages SET text=text || ? WHERE task=? AND id=?",
                            )?
                            .execute(params![delta, task, message_id])?;
                        }
                        TaskStreamPayload::TaskTitleChanged { .. } => {} // Committed by begin_turn or rename_task.
                        TaskStreamPayload::ThinkingDelta { message_id, delta } => {
                            db.prepare_cached("UPDATE messages SET thinking=coalesce(thinking,'') || ? WHERE task=? AND id=?")?
                                .execute(params![delta, task, message_id])?;
                        }
                        TaskStreamPayload::ToolActivity { message_id, tool } => {
                            db.prepare_cached("INSERT INTO tools VALUES(?,?,?,?) ON CONFLICT(task,msg,id) DO UPDATE SET card=excluded.card")?.execute(params![task,message_id,tool.tool_id,json(tool)?])?;
                        }
                        TaskStreamPayload::StepsUpdated { message_id, steps } => {
                            db.prepare_cached("UPDATE messages SET steps=? WHERE task=? AND id=?")?
                                .execute(params![json(steps)?, task, message_id])?;
                        }
                        TaskStreamPayload::ApprovalRequired {
                            message_id,
                            approval,
                        } => {
                            db.execute(
                                "UPDATE messages SET approval=? WHERE task=? AND id=?",
                                params![json(approval)?, task, message_id],
                            )?;
                        }
                        TaskStreamPayload::TurnCompleted {
                            message_id,
                            summary,
                        } => {
                            db.execute(
                                "UPDATE messages SET summary=? WHERE task=? AND id=?",
                                params![json(summary)?, task, message_id],
                            )?;
                            db.execute(
                                "UPDATE tasks SET summary=?,preview=COALESCE(?,preview) WHERE id=?",
                                params![summary.plain_summary, summary.preview_url, task],
                            )?;
                        }
                        TaskStreamPayload::TaskStatusChanged {
                            status,
                            preview_url,
                        } => {
                            db.execute("UPDATE tasks SET status=?,updated=?,preview=COALESCE(?,preview) WHERE id=?", params![json(status)?,sql_u64(ev.timestamp),preview_url,task])?;
                        }
                        TaskStreamPayload::Error { message_id, error } => {
                            db.execute("INSERT INTO messages(task,seq,id,role,text,created) SELECT ?,COALESCE(MAX(seq),0)+1,?,?,?,? FROM messages WHERE task=?",params![task,message_id,json(&MessageRole::System)?,error,sql_u64(ev.timestamp),task])?;
                        }
                    }
                }
                Ok(events)
            },
            move |result| {
                let _ = send.send(result);
            },
        );
        match self.tx.try_send(job) {
            Ok(()) => {}
            Err(mpsc::TrySendError::Full(job)) => {
                let tx = self.tx.clone();
                tokio::task::spawn_blocking(move || {
                    tx.send(job).map_err(|_| "SQLite writer stopped")
                })
                .await
                .map_err(err)??;
            }
            Err(mpsc::TrySendError::Disconnected(_)) => return Err("SQLite writer stopped".into()),
        }
        recv.await.map_err(err)?
    }
    pub(crate) fn resolve_approval(
        &self,
        task: &str,
        msg: &str,
        approval: ApprovalRequest,
    ) -> Result<()> {
        let (task, msg) = (task.to_owned(), msg.to_owned());
        self.write(move |db| {
            db.execute(
                "UPDATE messages SET approval=? WHERE task=? AND id=?",
                params![json(&approval)?, task, msg],
            )
            .map(|_| ())
        })
    }
    pub(crate) fn session_id(&self, task: &str) -> Result<Option<String>> {
        self.lock_reader()
            .query_row("SELECT session FROM tasks WHERE id=?", [task], |r| r.get(0))
            .map_err(err)
    }
    pub(crate) fn set_session(&self, task: &str, id: String) -> Result<()> {
        let task = task.to_owned();
        self.write(move |db| {
            db.execute("UPDATE tasks SET session=? WHERE id=?", params![id, task])
                .map(|_| ())
        })
    }

    pub fn list_automations(&self) -> Result<Vec<AutomationJob>> {
        let db = self.reader.lock().unwrap();
        let mut sql = db
            .prepare_cached(
                "SELECT id,name,prompt,dir,cli,interval_minutes,enabled,last_run_at,last_task_id,created_at
                 FROM automations ORDER BY created_at DESC",
            )
            .map_err(err)?;
        let rows = sql
            .query_map([], |r| {
                Ok(AutomationJob {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    prompt: r.get(2)?,
                    project_dir: r.get(3)?,
                    cli_type: decode(r.get(4)?)?,
                    interval_minutes: r.get::<_, u32>(5)?.max(1),
                    enabled: r.get::<_, i64>(6)? != 0,
                    last_run_at: r.get::<_, Option<i64>>(7)?.map(|v| v as u64),
                    last_task_id: r.get(8)?,
                    created_at: r.get::<_, i64>(9)? as u64,
                })
            })
            .map_err(err)?;
        rows.collect::<rusqlite::Result<_>>().map_err(err)
    }

    pub fn save_automation(&self, mut job: AutomationJob) -> Result<AutomationJob> {
        use std::sync::atomic::{AtomicU64, Ordering};
        static AUTO_SEQ: AtomicU64 = AtomicU64::new(1);
        if job.id.trim().is_empty() {
            job.id = format!("auto-{}-{}", now_ms(), AUTO_SEQ.fetch_add(1, Ordering::Relaxed));
        }
        if job.created_at == 0 {
            job.created_at = now_ms();
        }
        job.interval_minutes = job.interval_minutes.max(1);
        let saved = job.clone();
        self.write(move |db| {
            db.execute(
                "INSERT INTO automations(id,name,prompt,dir,cli,interval_minutes,enabled,last_run_at,last_task_id,created_at)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)
                 ON CONFLICT(id) DO UPDATE SET
                   name=excluded.name,
                   prompt=excluded.prompt,
                   dir=excluded.dir,
                   cli=excluded.cli,
                   interval_minutes=excluded.interval_minutes,
                   enabled=excluded.enabled,
                   last_run_at=COALESCE(excluded.last_run_at, automations.last_run_at),
                   last_task_id=COALESCE(excluded.last_task_id, automations.last_task_id)",
                params![
                    job.id,
                    job.name,
                    job.prompt,
                    job.project_dir,
                    json(&job.cli_type)?,
                    job.interval_minutes,
                    if job.enabled { 1 } else { 0 },
                    job.last_run_at.map(|v| v as i64),
                    job.last_task_id,
                    job.created_at as i64,
                ],
            )
            .map(|_| ())
        })?;
        Ok(saved)
    }

    pub fn delete_automation(&self, id: &str) -> Result<()> {
        let id = id.to_owned();
        self.write(move |db| db.execute("DELETE FROM automations WHERE id=?", [id]).map(|_| ()))
    }

    pub fn mark_automation_ran(&self, id: &str, ran_at: u64, task_id: &str) -> Result<()> {
        let (id, task_id) = (id.to_owned(), task_id.to_owned());
        self.write(move |db| {
            db.execute(
                "UPDATE automations SET last_run_at=?1, last_task_id=?2 WHERE id=?3",
                params![ran_at as i64, task_id, id],
            )
            .map(|_| ())
        })
    }
}

#[inline]
fn sql_u64(v: u64) -> i64 {
    v.min(i64::MAX as u64) as i64
}
#[inline]
fn get_u64(r: &Row<'_>, idx: usize) -> rusqlite::Result<u64> {
    Ok(r.get::<_, i64>(idx)?.max(0) as u64)
}
fn bound(cursor: Option<u64>) -> i64 {
    sql_u64(cursor.unwrap_or(i64::MAX as u64))
}
fn task_row(r: &Row<'_>) -> rusqlite::Result<TaskSummary> {
    let execution_mode = r
        .get::<_, Option<String>>(11)?
        .and_then(|s| decode::<ExecutionMode>(s).ok())
        .unwrap_or_default();
    Ok(TaskSummary {
        task_id: r.get(0)?,
        title: r.get(1)?,
        project_dir: r.get(2)?,
        cli_type: decode(r.get(3)?)?,
        status: decode(r.get(4)?)?,
        updated_at: get_u64(r, 5)?,
        preview_url: r.get(6)?,
        last_summary: r.get(7)?,
        model: r.get(8)?,
        effort: r.get(9)?,
        fast_mode: r.get::<_, Option<bool>>(10)?.unwrap_or(false),
        execution_mode,
        external: false,
    })
}

fn strip_line_col_suffix(path: &Path) -> Option<PathBuf> {
    let raw = path.to_str()?;
    let trimmed = raw.split('#').next().unwrap_or(raw);
    let mut candidate = trimmed;
    for _ in 0..2 {
        let Some((head, tail)) = candidate.rsplit_once(':') else {
            break;
        };
        if !tail.is_empty() && tail.chars().all(|c| c.is_ascii_digit()) {
            candidate = head;
        } else {
            break;
        }
    }
    if candidate != raw {
        Some(PathBuf::from(candidate))
    } else {
        None
    }
}

fn is_placeholder_title(title: &str, dir: &str) -> bool {
    let t = title.trim();
    if t.is_empty() {
        return true;
    }
    if t.eq_ignore_ascii_case("New Conversation") || t.eq_ignore_ascii_case("New Thread") {
        return true;
    }
    let folder = Path::new(dir)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .trim();
    if folder.is_empty() {
        return false;
    }
    t.eq_ignore_ascii_case(folder)
        || t == format!("{folder} 任务")
        || t.eq_ignore_ascii_case(&format!("{folder} Task"))
        || t == "新任务"
        || t.eq_ignore_ascii_case("New Task")
}

/// Strip markdown links `[label](url)` -> `label` and formatting noise for clean titles/summaries.
pub(crate) fn strip_markdown_inline(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let chars: Vec<char> = raw.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '[' {
            if let Some(close_br) = chars[i + 1..].iter().position(|&c| c == ']') {
                let close_idx = i + 1 + close_br;
                if close_idx + 1 < chars.len() && chars[close_idx + 1] == '(' {
                    if let Some(close_par) = chars[close_idx + 2..].iter().position(|&c| c == ')') {
                        for &c in &chars[i + 1..close_idx] {
                            out.push(c);
                        }
                        i = close_idx + 2 + close_par + 1;
                        continue;
                    }
                }
            }
        }
        let c = chars[i];
        if c != '*' && c != '`' && c != '~' {
            out.push(c);
        }
        i += 1;
    }
    out
}

fn grapheme_cols(g: &str) -> usize {
    if g.is_ascii() {
        1
    } else {
        2
    }
}

/// Distill a concise, scannable, human-distinguishable session title from the first user prompt.
/// Display-width bounded to 40 columns (20 CJK/emoji graphemes or ~38 ASCII chars).
pub(crate) fn distill_session_title(raw: &str) -> String {
    let first_line = raw
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty() && !line.starts_with("```") && !line.starts_with('@'))
        .unwrap_or_else(|| raw.trim());

    let stripped = strip_markdown_inline(first_line);
    let clean = stripped
        .trim_start_matches(|c: char| {
            c == '#' || c == '>' || c == '-' || c == '•' || c.is_whitespace()
        })
        .trim();

    let mut collapsed = String::with_capacity(clean.len());
    let mut prev_ws = false;
    for g in clean.graphemes(true) {
        if g.chars().all(char::is_whitespace) {
            if !prev_ws {
                collapsed.push(' ');
                prev_ws = true;
            }
        } else {
            collapsed.push_str(g);
            prev_ws = false;
        }
    }
    let mut text = collapsed.trim();

    const FILLERS: &[&str] = &[
        "请帮我", "请你帮我", "帮我", "请你", "能不能帮我", "能不能", "麻烦帮我", "麻烦",
        "我想让你", "我想", "请问", "可以帮我",
        "Please help me ", "Please ", "Can you please ", "Can you ", "Could you ",
        "Help me ", "I want you to ", "I need you to ", "I'd like you to ",
    ];
    let mut stripped_filler = false;
    for prefix in FILLERS {
        let rest = if prefix.is_ascii() {
            text.get(..prefix.len())
                .filter(|head| head.eq_ignore_ascii_case(prefix))
                .map(|_| &text[prefix.len()..])
        } else {
            text.strip_prefix(prefix)
        };
        if let Some(after) = rest.map(str::trim) {
            if after.graphemes(true).count() >= 5 {
                text = after;
                stripped_filler = true;
                break;
            }
        }
    }

    for sep in ['。', '？', '！', '\n'] {
        if let Some((head, _)) = text.split_once(sep) {
            let h = head.trim();
            if h.graphemes(true).count() >= 6 {
                text = h;
                break;
            }
        }
    }
    for sep in [". ", "? ", "! "] {
        if let Some((head, _)) = text.split_once(sep) {
            let h = head.trim();
            if h.graphemes(true).count() >= 10 {
                text = h;
                break;
            }
        }
    }

    text = text.trim_end_matches(['。', '.', '，', ',', '：', ':', ';', '；']);
    if text.is_empty() {
        return String::new();
    }

    const MAX_COLS: usize = 40;
    let total_cols: usize = text.graphemes(true).map(grapheme_cols).sum();
    if total_cols > MAX_COLS {
        // Prefer breaking cleanly at a clause comma rather than mid-word in Chinese/English
        for sep in ['，', ','] {
            if let Some((head, _)) = text.split_once(sep) {
                let h = head.trim();
                let h_cols: usize = h.graphemes(true).map(grapheme_cols).sum();
                if (12..=MAX_COLS).contains(&h_cols) {
                    text = h;
                    break;
                }
            }
        }
    }

    let mut out = String::new();
    let mut cols = 0usize;
    let mut truncated = false;
    for g in text.graphemes(true) {
        let w = grapheme_cols(g);
        if cols + w > MAX_COLS {
            truncated = true;
            break;
        }
        out.push_str(g);
        cols += w;
    }

    if truncated && out.is_ascii() {
        if let Some((head, _)) = out.rsplit_once(' ') {
            if head.len() >= 18 {
                out = head.trim_end().to_owned();
            }
        }
    }

    let mut final_title = out.trim().to_owned();
    if stripped_filler {
        let mut chars = final_title.chars();
        if let Some(first) = chars.next() {
            if first.is_ascii_lowercase() {
                final_title = format!("{}{}", first.to_ascii_uppercase(), chars.as_str());
            }
        }
    }
    final_title
}

fn backfill_placeholder_titles(db: &Connection) -> rusqlite::Result<()> {
    let mut stmt = db.prepare("SELECT id, title, dir, auto_title, summary FROM tasks")?;
    let rows: Vec<(String, String, String, i64, Option<String>)> = stmt
        .query_map([], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
        })?
        .collect::<rusqlite::Result<_>>()?;
    drop(stmt);

    let mut first_user = db.prepare(
        "SELECT text FROM messages WHERE task=?1 AND role='\"user\"' AND trim(text) != '' ORDER BY seq ASC LIMIT 1",
    )?;
    let mut update = db.prepare("UPDATE tasks SET title=?1, auto_title=0 WHERE id=?2")?;

    for (id, title, dir, auto_title, summary) in rows {
        if auto_title == 0 && !is_placeholder_title(&title, &dir) {
            continue;
        }
        let prompt: Option<String> = first_user.query_row([&id], |r| r.get(0)).optional()?;
        let source = prompt
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .or(summary.as_deref());
        if let Some(src) = source {
            let distilled = distill_session_title(src);
            if !distilled.is_empty() && !is_placeholder_title(&distilled, &dir) {
                update.execute(params![distilled, id])?;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn old_history_and_explicit_titles_survive_migration_and_reopen() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("state.sqlite3");
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(SCHEMA).unwrap();
        conn.execute("INSERT INTO tasks (id,title,dir,cli,status,updated) VALUES ('old','chosen','/tmp',?,?,0)",
            params![json(&CliType::Codex).unwrap(),json(&TaskStatus::Idle).unwrap()]).unwrap();
        conn.execute("INSERT INTO messages (task,seq,id,role,created,summary) VALUES ('old',1,'m',?,0,?)",params![json(&MessageRole::Assistant).unwrap(),
            r#"{"changed_files":["old.rs"],"plain_summary":"legacy","snapshot_id":"old","preview_url":null}"#]).unwrap();
        drop(conn);
        let db = StorageEngine::open(&path).unwrap();
        let mut page = db.get_messages("old", None, 80).unwrap();
        let msg = page.items.pop().unwrap();
        assert!(msg.thinking.is_none());
        let legacy = msg.turn_summary.unwrap().changed_files.pop().unwrap();
        assert_eq!(legacy.path, "old.rs");
        assert!(legacy.additions.is_none());
        let task = db
            .create_task("/tmp".into(), CliType::Codex, Some("   ".into()))
            .unwrap();
        let prefix = "👨‍👩‍👧‍👦".repeat(20);
        let (_, title) = db
            .begin_turn(&task.task_id, 1, format!("  {prefix}额外"), None)
            .unwrap();
        assert_eq!(title.as_deref(), Some(prefix.as_str()));
        assert_eq!(db.get_task(&task.task_id).unwrap().title, prefix);
        let renamed = db.rename_task(&task.task_id, "  manual  ".into()).unwrap();
        assert_eq!(renamed.title, "manual");
        db.begin_turn(&task.task_id, 3, "later".into(), None)
            .unwrap();
        let early = db
            .create_task("/tmp".into(), CliType::Claude, None)
            .unwrap();
        db.rename_task(&early.task_id, "keep this".into()).unwrap();
        db.begin_turn(&early.task_id, 1, "first".into(), None)
            .unwrap();
        let explicit = db
            .create_task("/tmp".into(), CliType::Claude, Some("keep".into()))
            .unwrap();
        db.begin_turn(&explicit.task_id, 1, "first".into(), None)
            .unwrap();
        drop(db);
        let db = StorageEngine::open(&path).unwrap();
        assert_eq!(db.get_task(&task.task_id).unwrap().title, "manual");
        assert_eq!(db.get_task(&early.task_id).unwrap().title, "keep this");
        assert_eq!(db.get_task(&explicit.task_id).unwrap().title, "keep");
        assert!(db.rename_task("old", "  ".into()).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn local_paths_resolve_links_and_expire_when_task_closes() {
        use std::fs;
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let db = StorageEngine::open(&root.join("state.sqlite3")).unwrap();
        let project = root.join("project");
        let outside = root.join("project-other");
        fs::create_dir(&project).unwrap();
        fs::write(&outside, "outside").unwrap();
        let log = db.logs.join("task/tool.log");
        fs::create_dir_all(log.parent().unwrap()).unwrap();
        fs::write(&log, "log").unwrap();
        let task = db
            .create_task(project.to_str().unwrap().into(), CliType::Claude, None)
            .unwrap();
        assert_eq!(db.local_path(&log).unwrap(), log);
        assert_eq!(db.local_path(&project).unwrap(), project);
        let code_file = project.join("checkpoint.rs");
        fs::write(&code_file, "fn main() {}\n").unwrap();
        assert_eq!(
            db.local_path(&PathBuf::from(format!("{}:352", code_file.display())))
                .unwrap(),
            code_file
        );
        assert_eq!(
            db.local_path(&PathBuf::from(format!("{}:352:12", code_file.display())))
                .unwrap(),
            code_file
        );
        assert!(db
            .local_path(&PathBuf::from(format!("{}:352", outside.display())))
            .is_err());
        std::os::unix::fs::symlink(&outside, project.join("link")).unwrap();
        std::os::unix::fs::symlink(&outside, db.logs.join("link")).unwrap();
        for denied in [
            &outside,
            &project.join("link"),
            &db.logs.join("link"),
            &project.join("../project-other"),
        ] {
            assert!(db.local_path(denied).is_err());
        }
        db.remove_task(&task.task_id).unwrap();
        assert!(db.local_path(&project).is_err());
    }
    #[test]
    fn task_cursor_is_stable_across_updates_and_deletes() {
        let tmp = tempfile::tempdir().unwrap();
        let db = StorageEngine::open(&tmp.path().join("state.sqlite3")).unwrap();
        let first = db.create_task("a".into(), CliType::Codex, None).unwrap();
        db.begin_turn(&first.task_id, 1, "first".into(), None)
            .unwrap();
        let second = db.create_task("b".into(), CliType::Agy, None).unwrap();
        db.begin_turn(&second.task_id, 1, "second".into(), None)
            .unwrap();
        let empty = db.create_task("c".into(), CliType::Claude, None).unwrap();
        let latest = db.list_tasks(None, 1).unwrap().pop().unwrap();
        assert_eq!(latest.task_id, second.task_id);
        assert!(db.get_task(&empty.task_id).is_ok());
        let cursor =
            u64::from_str_radix(latest.task_id.strip_prefix("task-").unwrap(), 16).unwrap();
        db.remove_task(&latest.task_id).unwrap();
        assert_eq!(
            db.list_tasks(Some(cursor), 1).unwrap()[0].task_id,
            first.task_id
        );
    }
    #[test]
    fn page_five_thousand_persisted_messages() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("state.sqlite3");
        let db = StorageEngine::open(&path).unwrap();
        let task = db
            .create_task("project".into(), CliType::Codex, None)
            .unwrap();
        for seq in (1..5001).step_by(2) {
            db.begin_turn(&task.task_id, seq, format!("message {seq}"), None)
                .unwrap();
        }
        drop(db);
        let db = StorageEngine::open(&path).unwrap();
        let start = std::time::Instant::now();
        let page = db.get_messages(&task.task_id, None, 80).unwrap();
        let elapsed = start.elapsed();
        eprintln!("80 of 5000 messages {elapsed:?}");
        assert!(
            elapsed < std::time::Duration::from_micros(1500),
            "{elapsed:?}"
        );
        assert_eq!(
            (page.total_count, page.items.len(), page.next_cursor),
            (5000, 80, Some(4921))
        );
        let older = db
            .get_messages(&task.task_id, page.next_cursor, 80)
            .unwrap();
        assert_eq!(older.items.last().unwrap().seq, 4920);
    }

    #[test]
    fn distill_title_and_v3_backfill_upgrade_placeholder_sessions() {
        assert_eq!(
            distill_session_title("请帮我把「退回这轮」改成只撤销本轮改动，顺便检查一下边界。"),
            "把「退回这轮」改成只撤销本轮改动"
        );
        assert_eq!(
            distill_session_title("Please fix the [CSV export](/tmp/export.ts:42) encoding bug. Thanks!"),
            "Fix the CSV export encoding bug"
        );
        assert_eq!(
            distill_session_title("## Add keyboard shortcut for sidebar toggle"),
            "Add keyboard shortcut for sidebar toggle"
        );

        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("v2.sqlite3");
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(SCHEMA).unwrap();
        conn.execute_batch(
            "ALTER TABLE messages ADD COLUMN thinking TEXT;
            ALTER TABLE tasks ADD COLUMN auto_title INTEGER NOT NULL DEFAULT 0;
            ALTER TABLE tasks ADD COLUMN model TEXT;
            ALTER TABLE tasks ADD COLUMN effort TEXT;
            ALTER TABLE tasks ADD COLUMN fast_mode INTEGER NOT NULL DEFAULT 0;
            PRAGMA user_version=2;",
        )
        .unwrap();
        // Legacy placeholder tasks: folder name, `{folder} 任务`, and a manual custom title
        conn.execute(
            "INSERT INTO tasks (id,title,dir,cli,status,updated,auto_title) VALUES ('t1','air-cursor','/tmp/air-cursor',?,?,1,0)",
            params![json(&CliType::Codex).unwrap(), json(&TaskStatus::Idle).unwrap()],
        ).unwrap();
        conn.execute(
            "INSERT INTO tasks (id,title,dir,cli,status,updated,auto_title) VALUES ('t2','codebase 任务','/tmp/codebase',?,?,2,0)",
            params![json(&CliType::Claude).unwrap(), json(&TaskStatus::Idle).unwrap()],
        ).unwrap();
        conn.execute(
            "INSERT INTO tasks (id,title,dir,cli,status,updated,auto_title) VALUES ('t3','Custom Manual Name','/tmp/air-cursor',?,?,3,0)",
            params![json(&CliType::Agy).unwrap(), json(&TaskStatus::Idle).unwrap()],
        ).unwrap();
        conn.execute(
            "INSERT INTO tasks (id,title,dir,cli,status,updated,auto_title) VALUES ('t4','orca','/tmp/orca',?,?,4,0)",
            params![json(&CliType::Claude).unwrap(), json(&TaskStatus::Idle).unwrap()],
        ).unwrap();
        conn.execute(
            "INSERT INTO messages (task,seq,id,role,text,created) VALUES ('t1',1,'m1',?,'帮我优化侧栏字号对齐并清理报错',1)",
            params![json(&MessageRole::User).unwrap()],
        ).unwrap();
        conn.execute(
            "INSERT INTO messages (task,seq,id,role,text,created) VALUES ('t2',1,'m2',?,'Can you audit memory leaks in the worker pool?',2)",
            params![json(&MessageRole::User).unwrap()],
        ).unwrap();
        conn.execute(
            "INSERT INTO messages (task,seq,id,role,text,created) VALUES ('t3',1,'m3',?,'This prompt must not overwrite manual title',3)",
            params![json(&MessageRole::User).unwrap()],
        ).unwrap();
        drop(conn);

        let db = StorageEngine::open(&path).unwrap();
        assert_eq!(db.get_task("t1").unwrap().title, "优化侧栏字号对齐并清理报错");
        assert_eq!(db.get_task("t2").unwrap().title, "Audit memory leaks in the worker pool?");
        assert_eq!(db.get_task("t3").unwrap().title, "Custom Manual Name");
        assert!(db.get_task("t4").is_ok(), "0-message row must not be deleted on open");
        assert!(
            !db.list_tasks(None, 50).unwrap().iter().any(|t| t.task_id == "t4"),
            "0-message tasks must not be shown in task list"
        );
    }

    #[test]
    fn automations_persist_and_update_across_reopen() {
        let dir = std::env::temp_dir().join(format!("aircursor-auto-test-{}", now_ms()));
        let path = dir.join("state.sqlite3");
        let _ = std::fs::remove_dir_all(&dir);
        let db = StorageEngine::open(&path).unwrap();
        let saved = db
            .save_automation(AutomationJob {
                id: String::new(),
                name: "Morning lint check".into(),
                prompt: "Run bun run check and summarize any errors.".into(),
                project_dir: "/tmp/demo".into(),
                cli_type: CliType::Codex,
                interval_minutes: 60,
                enabled: true,
                last_run_at: None,
                last_task_id: None,
                created_at: 0,
            })
            .unwrap();
        assert!(!saved.id.is_empty());
        db.mark_automation_ran(&saved.id, 123456, "task-99").unwrap();
        drop(db);

        let reopened = StorageEngine::open(&path).unwrap();
        let all = reopened.list_automations().unwrap();
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].name, "Morning lint check");
        assert_eq!(all[0].last_run_at, Some(123456));
        assert_eq!(all[0].last_task_id.as_deref(), Some("task-99"));
        reopened.delete_automation(&saved.id).unwrap();
        assert!(reopened.list_automations().unwrap().is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn resolves_isolated_data_dirs_for_release_dev_and_explicit_override() {
        let home = std::ffi::OsStr::new("/Users/tester");

        assert_eq!(
            resolve_data_dir_with(None, None, Some(home), false).unwrap(),
            PathBuf::from("/Users/tester/.air-cursor")
        );
        assert_eq!(
            resolve_data_dir_with(None, None, Some(home), true).unwrap(),
            PathBuf::from("/Users/tester/.air-cursor-dev")
        );
        assert_eq!(
            resolve_data_dir_with(None, Some("dev"), Some(home), false).unwrap(),
            PathBuf::from("/Users/tester/.air-cursor-dev")
        );
        assert_eq!(
            resolve_data_dir_with(None, Some("release"), Some(home), true).unwrap(),
            PathBuf::from("/Users/tester/.air-cursor")
        );
        assert_eq!(
            resolve_data_dir_with(Some("~/custom-air"), None, Some(home), false).unwrap(),
            PathBuf::from("/Users/tester/custom-air")
        );
        assert_eq!(
            resolve_data_dir_with(Some("  /tmp/air-sandbox  "), None, None, false).unwrap(),
            PathBuf::from("/tmp/air-sandbox")
        );
        assert_eq!(
            resolve_data_dir_with(Some("   "), None, Some(home), true).unwrap(),
            PathBuf::from("/Users/tester/.air-cursor-dev")
        );
        assert!(resolve_data_dir_with(None, None, None, false).is_err());
    }
}
