//! Per-session protocol state. One turn owns its log writers and approval queue.
use super::wire::*;
use crate::protocol::*;
use crate::storage::{now_ms, StorageEngine};
use crate::stream::{coalesce_frame_batch, FixedTailSpiller};
use serde_json::{json, value::RawValue, Value};
use std::collections::{HashMap, VecDeque};
use tokio::{
    io::AsyncWriteExt,
    process::ChildStdin,
    sync::{mpsc, oneshot},
};
type Result<T> = std::result::Result<T, String>;

struct Tool {
    name: String,
    log: FixedTailSpiller,
    written: usize,
}
enum Answer {
    Decision,
    Permissions(Box<RawValue>),
    Claude(Box<RawValue>),
}
struct Pending {
    rpc_id: Box<RawValue>,
    card: ApprovalRequest,
    answer: Answer,
}
pub(super) struct Turn {
    message: String,
    remote: String,
    changed: Vec<String>,
    last_text: String,
    streamed: HashMap<String, usize>,
    // Only counts are held until the CLI sends its final blocks.
    reasoning_parts: HashMap<(String, usize), usize>,
    claude_thinking: usize,
    claude_partial: usize,
    tools: HashMap<String, Tool>,
    approvals: VecDeque<Pending>,
    interrupt_requested: bool,
}

pub(super) struct Driver {
    pub db: StorageEngine,
    pub task: TaskSummary,
    pub kind: CliType,
    pub stdin: ChildStdin,
    pub session: String,
    pub turn: Option<Turn>,
    pub ready: Option<oneshot::Sender<Result<()>>>,
    tx: mpsc::Sender<TaskEventEnvelope>,
    queue: Vec<TaskEventEnvelope>,
    replies: Vec<Value>,
    seq: u64,
    write_buf: Vec<u8>,
    saved_session: Option<String>,
}

impl Driver {
    pub fn new(
        task: TaskSummary,
        db: StorageEngine,
        stdin: ChildStdin,
        session: Option<String>,
        tx: mpsc::Sender<TaskEventEnvelope>,
        ready: oneshot::Sender<Result<()>>,
    ) -> Self {
        Self {
            kind: task.cli_type,
            task,
            db,
            stdin,
            session: session.unwrap_or_default(),
            turn: None,
            ready: Some(ready),
            tx,
            queue: vec![],
            replies: vec![],
            seq: 0,
            write_buf: Vec::with_capacity(1024),
            saved_session: None,
        }
    }
    pub async fn write(&mut self, msg: Value) -> Result<()> {
        self.write_buf.clear();
        serde_json::to_writer(&mut self.write_buf, &msg).map_err(|e| e.to_string())?;
        self.write_buf.push(b'\n');
        self.stdin
            .write_all(&self.write_buf)
            .await
            .map_err(|e| e.to_string())
    }
    pub async fn initialize(&mut self) -> Result<()> {
        match self.kind {
            CliType::Codex=>self.write(json!({"id":1,"method":"initialize","params":{"clientInfo":{"name":"aircursor","version":env!("CARGO_PKG_VERSION")}}})).await,
            _=>{self.initialized();Ok(())}
        }
    }
    fn initialized(&mut self) {
        if let Some(ready) = self.ready.take() {
            let _ = ready.send(Ok(()));
        }
    }
    fn effective_cwd(&self) -> String {
        if self.task.project_dir.trim().is_empty() {
            std::env::var("HOME").unwrap_or_else(|_| "/".into())
        } else {
            self.task.project_dir.clone()
        }
    }
    fn set_session(&mut self, id: String) {
        if self.session != id {
            self.saved_session = Some(id.clone());
            self.session = id;
        }
    }
    fn emit(&mut self, payload: TaskStreamPayload) {
        self.seq += 1;
        self.queue.push(TaskEventEnvelope {
            task_id: self.task.task_id.clone(),
            seq: self.seq,
            timestamp: now_ms(),
            payload,
        });
    }
    pub fn title_changed(&mut self, title: String) {
        self.emit(TaskStreamPayload::TaskTitleChanged { title });
    }
    pub async fn apply_config(&mut self, task: TaskSummary) -> Result<()> {
        self.task = task;
        Ok(())
    }
    fn status(&mut self, status: TaskStatus) {
        self.task.status = status;
        self.emit(TaskStreamPayload::TaskStatusChanged {
            status,
            preview_url: None,
        });
    }
    pub async fn flush(&mut self) -> Result<()> {
        for msg in std::mem::take(&mut self.replies) {
            self.write(msg).await?;
        }
        let events = coalesce_frame_batch(std::mem::take(&mut self.queue));
        let session = self.saved_session.take();
        if let Some(id) = session {
            self.db.set_session(&self.task.task_id, id)?;
        }
        if events.is_empty() {
            return Ok(());
        }
        let events = self.db.apply_events(events).await?;
        for ev in events {
            self.tx.send(ev).await.map_err(|_| "event channel closed")?;
        }
        Ok(())
    }
    pub fn start(&mut self, user: &ChatItem) -> Value {
        let msg = format!("assistant-{}", user.seq + 1);
        self.turn = Some(Turn {
            message: msg.clone(),
            remote: String::new(),
            changed: vec![],
            last_text: String::new(),
            streamed: HashMap::new(),
            reasoning_parts: HashMap::new(),
            claude_thinking: 0,
            claude_partial: 0,
            tools: HashMap::new(),
            approvals: VecDeque::new(),
            interrupt_requested: false,
        });
        self.emit(TaskStreamPayload::TextDelta {
            message_id: msg,
            delta: String::new(),
        });
        self.status(TaskStatus::Running);
        let mut prompt = user.text.clone();
        if let Some(files) = &user.attachments {
            for name in files {
                prompt.push_str("\n@");
                prompt.push_str(name);
            }
        }
        match self.kind {
            CliType::Codex => {
                let mut params = json!({
                    "threadId": self.session,
                    "summary": "auto",
                    "input": [{"type": "text", "text": prompt}]
                });
                if let Some(obj) = params.as_object_mut() {
                    if let Some(m) = self.task.model.as_deref().filter(|s| !s.is_empty()) {
                        obj.insert("model".into(), json!(m));
                    }
                    if let Some(e) = self.task.effort.as_deref().filter(|s| !s.is_empty()) {
                        obj.insert("effort".into(), json!(e));
                    }
                }
                json!({"id": 3, "method": "turn/start", "params": params})
            }
            CliType::Agy => {
                json!({"event":"user","message":{"role":"user","content":prompt}})
            }
            _ => {
                json!({"type":"user","message":{"role":"user","content":prompt},"parent_tool_use_id":null,"session_id":self.session})
            }
        }
    }
    fn thinking(&mut self, delta: &str) {
        if !delta.is_empty() {
            self.emit(TaskStreamPayload::ThinkingDelta {
                message_id: self.turn.as_ref().unwrap().message.clone(),
                delta: delta.to_owned(),
            });
        }
    }
    fn steps(&mut self, steps: Vec<TaskStep>) {
        if !steps.is_empty() {
            self.emit(TaskStreamPayload::StepsUpdated {
                message_id: self.turn.as_ref().unwrap().message.clone(),
                steps,
            });
        }
    }
    fn text(&mut self, text: &str) {
        if text.is_empty() {
            return;
        }
        let turn = self.turn.as_mut().unwrap();
        turn.last_text.push_str(text);
        if turn.last_text.len() > 4096 {
            let mut i = turn.last_text.len() - 2048;
            while !turn.last_text.is_char_boundary(i) {
                i += 1;
            }
            turn.last_text.drain(..i);
        }
        let message_id = turn.message.clone();
        self.emit(TaskStreamPayload::TextDelta {
            message_id,
            delta: text.to_owned(),
        });
    }
    fn tool(
        &mut self,
        id: &str,
        label: Option<&str>,
        status: ToolRunStatus,
        output: Option<&str>,
        full: bool,
    ) -> Result<()> {
        if id.is_empty() {
            return Err("missing tool identifier".into());
        }
        let turn = self.turn.as_mut().unwrap();
        let tool = turn.tools.entry(id.to_owned()).or_insert_with(|| {
            // Percent-encode path separators and special bytes from provider IDs.
            let mut file = String::new();
            use std::fmt::Write;
            for b in id.bytes() {
                if b.is_ascii_alphanumeric() || b == b'-' || b == b'_' {
                    file.push(b as char);
                } else {
                    write!(file, "%{b:02X}").unwrap();
                }
            }
            Tool {
                name: label.unwrap_or(id).to_owned(),
                written: 0,
                log: FixedTailSpiller::new(
                    self.db
                        .logs
                        .join(&self.task.task_id)
                        .join(format!("{file}.log")),
                ),
            }
        });
        if let Some(label) = label {
            tool.name = label.into();
        }
        let suffix = output.and_then(|s| if full { s.get(tool.written..) } else { Some(s) });
        if let Some(s) = suffix.filter(|s| !s.is_empty()) {
            tool.log
                .push_bytes(s.as_bytes())
                .map_err(|e| e.to_string())?;
            tool.written += s.len();
        }
        if status != ToolRunStatus::Running {
            tool.log.finish().map_err(|e| e.to_string())?;
        }
        let card = ToolActivityCard {
            tool_id: id.to_owned(),
            action_label: tool.name.clone(),
            status,
            tail_lines: tool.log.snapshot_tail(),
            log_file_path: (tool.written != 0)
                .then(|| tool.log.log_path().to_string_lossy().into_owned()),
        };
        let message_id = turn.message.clone();
        self.emit(TaskStreamPayload::ToolActivity {
            message_id,
            tool: card,
        });
        Ok(())
    }
    fn complete(&mut self, reason: Option<String>) -> Result<()> {
        let Some(mut turn) = self.turn.take() else {
            return Ok(());
        };
        for tool in turn.tools.values_mut() {
            tool.log.flush().map_err(|e| e.to_string())?;
        }
        if let Some(error) = reason {
            self.emit(TaskStreamPayload::Error {
                message_id: format!("error-{}", turn.message),
                error,
            });
            self.status(TaskStatus::Error);
        } else {
            let preview_url = extract_preview_url(&turn.last_text);
            let summary = TurnSummaryCard {
                changed_files: turn
                    .changed
                    .into_iter()
                    .map(ChangedFile::without_counts)
                    .collect(),
                plain_summary: extract_plain_summary(&turn.last_text),
                preview_url,
            };
            self.emit(TaskStreamPayload::TurnCompleted {
                message_id: turn.message,
                summary,
            });
            self.status(TaskStatus::Idle);
        }
        Ok(())
    }
    pub async fn failed(&mut self, error: String) {
        if let Some(ready) = self.ready.take() {
            let _ = ready.send(Err(error.clone()));
        }
        if self.turn.is_some() {
            let _ = self.complete(Some(error));
            let _ = self.flush().await;
        }
    }
    fn prompt(&mut self, id: &RawValue, command: String, reason: String, answer: Answer) {
        let approval_id = id.get().to_owned();
        let turn = self.turn.as_mut().unwrap();
        if turn
            .approvals
            .iter()
            .any(|p| p.card.approval_id == approval_id)
        {
            return;
        }
        let card = ApprovalRequest {
            approval_id,
            command,
            reason,
            resolved: ApprovalResolution::Pending,
        };
        turn.approvals.push_back(Pending {
            rpc_id: id.to_owned(),
            card: card.clone(),
            answer,
        });
        if turn.approvals.len() == 1 {
            let message_id = turn.message.clone();
            self.emit(TaskStreamPayload::ApprovalRequired {
                message_id,
                approval: card,
            });
            self.status(TaskStatus::WaitingApproval);
        }
    }
    pub async fn answer(&mut self, id: &str, allow: bool) -> Result<()> {
        let turn = self.turn.as_mut().ok_or("no active turn")?;
        let p = turn
            .approvals
            .front()
            .filter(|p| p.card.approval_id == id)
            .ok_or("approval is no longer pending")?;
        let rpc_id = &p.rpc_id;
        let reply = match &p.answer {
            Answer::Decision => {
                json!({"id":rpc_id,"result":{"decision":if allow{"accept"}else{"decline"}}})
            }
            Answer::Permissions(perms) => {
                if allow {
                    json!({"id":rpc_id,"result":{"permissions":perms,"scope":"turn"}})
                } else {
                    json!({"id":rpc_id,"result":{"permissions":{},"scope":"turn"}})
                }
            }
            Answer::Claude(input) => {
                let response = if allow {
                    json!({"behavior":"allow","updatedInput":input})
                } else {
                    json!({"behavior":"deny","message":"User denied permission"})
                };
                json!({"type":"control_response","response":{"subtype":"success","request_id":rpc_id,"response":response}})
            }
        };
        self.write(reply).await?;
        let turn = self.turn.as_mut().unwrap();
        let mut approval = turn.approvals.pop_front().unwrap().card;
        approval.resolved = if allow {
            ApprovalResolution::Allowed
        } else {
            ApprovalResolution::Denied
        };
        self.db
            .resolve_approval(&self.task.task_id, &turn.message, approval)?;
        if let Some(next) = turn.approvals.front() {
            let ev = TaskStreamPayload::ApprovalRequired {
                message_id: turn.message.clone(),
                approval: next.card.clone(),
            };
            self.emit(ev);
        } else {
            self.status(TaskStatus::Running);
        }
        self.flush().await
    }
    pub async fn interrupt(&mut self) -> Result<()> {
        let turn = self.turn.as_mut().ok_or("no active turn")?;
        turn.interrupt_requested = true;
        let msg = match self.kind {
            CliType::Codex if turn.remote.is_empty() => return Ok(()),
            CliType::Codex => {
                json!({"id":4,"method":"turn/interrupt","params":{"threadId":self.session,"turnId":turn.remote}})
            }
            CliType::Agy => {
                self.complete(None)?;
                return self.flush().await;
            }
            _ => {
                json!({"type":"control_request","request_id":"stop","request":{"subtype":"interrupt"}})
            }
        };
        self.write(msg).await
    }

    pub fn line(&mut self, bytes: &[u8]) -> Result<()> {
        if bytes.iter().all(|b| b.is_ascii_whitespace()) {
            return Ok(());
        }
        let f: Frame =
            serde_json::from_slice(bytes).map_err(|e| format!("invalid CLI JSON: {e}"))?;
        if self.kind == CliType::Claude {
            return self.claude(f);
        }
        if self.kind == CliType::Agy {
            return self.agy(f);
        }
        if f.method.is_empty() {
            if let Some(error) = f.error {
                // If resuming an old Codex thread fails, self-heal once with a fresh thread.
                if f.id.map(RawValue::get) == Some("2") && !self.session.is_empty() {
                    self.session.clear();
                    self.replies.push(
                        json!({"id":2,"method":"thread/start","params":{"cwd":self.effective_cwd()}}),
                    );
                    return Ok(());
                }
                return Err(parse::<Failure>(Some(error))?.message.into_owned());
            }
            match f.id.map(RawValue::get) {
                Some("1") => {
                    self.replies
                        .push(json!({"method":"initialized","params":{}}));
                    let cwd = self.effective_cwd();
                    let msg = if self.session.is_empty() {
                        json!({"id":2,"method":"thread/start","params":{"cwd":cwd}})
                    } else {
                        json!({"id":2,"method":"thread/resume","params":{"threadId":self.session,"cwd":cwd,"excludeTurns":true}})
                    };
                    self.replies.push(msg);
                }
                Some("2") => {
                    let r: Rpc = parse(f.result)?;
                    let session = r
                        .thread
                        .map(|x| x.id.into_owned())
                        .unwrap_or_else(|| r.session_id.into_owned());
                    if !session.is_empty() {
                        self.set_session(session);
                    }
                    if self.session.is_empty() {
                        return Err("CLI returned no session identifier".into());
                    }
                    self.initialized();
                }
                Some("4") => {}
                Some("3") if self.turn.is_some() => {
                    let r: Rpc = parse(f.result)?;
                    if let Some(t) = r.turn {
                        self.turn_id(&t.id);
                    }
                }
                _ => {}
            }
            return Ok(());
        }
        if self.turn.is_none() {
            return Ok(());
        }
        match f.method.as_ref() {
            "item/reasoning/summaryTextDelta" => {
                let p: Rpc = parse(f.params)?;
                if p.thread_id == self.session && !p.delta.is_empty() {
                    let parts = &mut self.turn.as_mut().unwrap().reasoning_parts;
                    let had_prior = !parts.is_empty();
                    let count = parts
                        .entry((p.item_id.into_owned(), p.summary_index))
                        .or_default();
                    let new_part = *count == 0 && had_prior;
                    *count += p.delta.len();
                    if new_part {
                        self.thinking("\n\n");
                    }
                    self.thinking(&p.delta);
                }
            }
            "item/agentMessage/delta" => {
                let p: Rpc = parse(f.params)?;
                if p.thread_id != self.session {
                    return Ok(());
                }
                let streamed = &mut self.turn.as_mut().unwrap().streamed;
                if let Some(count) = streamed.get_mut(p.item_id.as_ref()) {
                    *count += p.delta.len();
                } else {
                    streamed.insert(p.item_id.into_owned(), p.delta.len());
                }
                self.text(&p.delta);
            }
            "item/commandExecution/outputDelta" | "item/fileChange/outputDelta" => {
                let p: Rpc = parse(f.params)?;
                if p.thread_id == self.session {
                    self.tool(
                        &p.item_id,
                        None,
                        ToolRunStatus::Running,
                        Some(&p.delta),
                        false,
                    )?;
                }
            }
            "item/started" | "item/completed" => {
                let p: Rpc = parse(f.params)?;
                if p.thread_id != self.session {
                    return Ok(());
                }
                let Some(i) = p.item else { return Ok(()) };
                let done = f.method == "item/completed";
                match i.kind.as_ref() {
                    "reasoning" if done => {
                        if let Some(raw) = i.summary {
                            for (index, part) in
                                parse::<Vec<Text>>(Some(raw))?.into_iter().enumerate()
                            {
                                let sent = self
                                    .turn
                                    .as_mut()
                                    .unwrap()
                                    .reasoning_parts
                                    .remove(&(i.id.to_string(), index))
                                    .unwrap_or(0);
                                if sent == 0 && index > 0 && !part.is_empty() {
                                    self.thinking("\n\n");
                                }
                                if let Some(tail) = part.get(sent..) {
                                    self.thinking(tail);
                                }
                            }
                        }
                    }
                    "agentMessage" if done => {
                        let sent = self
                            .turn
                            .as_mut()
                            .unwrap()
                            .streamed
                            .remove(i.id.as_ref())
                            .unwrap_or(0);
                        if let Some(suffix) = i.text.get(sent..) {
                            self.text(suffix);
                        }
                    }
                    "commandExecution" | "fileChange" | "mcpToolCall" | "dynamicToolCall"
                    | "webSearch" => {
                        let status = if !done {
                            ToolRunStatus::Running
                        } else if matches!(i.status.as_deref(), Some("failed" | "declined")) {
                            ToolRunStatus::Failed
                        } else {
                            ToolRunStatus::Done
                        };
                        let label = format_codex_tool_label(&i, &self.task.project_dir);
                        self.tool(
                            &i.id,
                            Some(&label),
                            status,
                            i.aggregated_output.as_deref(),
                            true,
                        )?;
                        if done {
                            let turn = self.turn.as_mut().unwrap();
                            for c in i.changes {
                                if !turn.changed.contains(&c.path.to_string()) {
                                    turn.changed.push(c.path.into_owned());
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
            "item/commandExecution/requestApproval"
            | "item/fileChange/requestApproval"
            | "item/permissions/requestApproval" => {
                let p: Rpc = parse(f.params)?;
                if p.thread_id == self.session {
                    let answer = if let Some(perms) = p.permissions {
                        Answer::Permissions(perms.to_owned())
                    } else {
                        Answer::Decision
                    };
                    self.prompt(
                        f.id.ok_or("approval missing RPC id")?,
                        p.command.unwrap_or(p.item_id).into_owned(),
                        p.reason.unwrap_or_default().into_owned(),
                        answer,
                    );
                }
            }
            "turn/plan/updated" => {
                if let Some(raw) = f.params {
                    if let Ok(val) = serde_json::from_str::<Value>(raw.get()) {
                        if let Some(steps) = crate::cli_sessions::parse_steps_value(&val) {
                            self.steps(steps);
                        }
                    }
                }
            }
            "turn/started" | "turn/completed" => {
                let p: Rpc = parse(f.params)?;
                if p.thread_id != self.session {
                    return Ok(());
                }
                if let Some(turn) = p.turn {
                    if f.method == "turn/started" {
                        self.turn_id(&turn.id);
                    } else {
                        self.complete(if turn.status == "failed" {
                            Some(
                                turn.error
                                    .map(|e| e.message.into_owned())
                                    .unwrap_or_else(|| "CLI turn failed".into()),
                            )
                        } else {
                            None
                        })?;
                    }
                }
            }
            "error" => {
                let p: Rpc = parse(f.params)?;
                if p.thread_id == self.session && !p.will_retry {
                    if let Some(e) = p.error {
                        self.complete(Some(e.message.into_owned()))?;
                    }
                }
            }
            _ => {
                if let Some(id) = f.id {
                    self.replies.push(json!({"id":id,"error":{"code":-32601,"message":"Unsupported client request"}}));
                }
            }
        }
        Ok(())
    }

    fn turn_id(&mut self, id: &str) {
        let t = self.turn.as_mut().unwrap();
        if t.remote == id {
            return;
        }
        t.remote = id.into();
        if t.interrupt_requested {
            self.replies.push(json!({"id":4,"method":"turn/interrupt","params":{"threadId":self.session,"turnId":id}}));
        }
    }
    fn claude(&mut self, f: Frame<'_>) -> Result<()> {
        if !f.session_id.is_empty() && f.session_id != self.session {
            self.set_session(f.session_id.into_owned());
        }
        if self.turn.is_none() {
            return Ok(());
        }
        match f.kind.as_ref() {
            "stream_event" => {
                let e: StreamEvent = parse(f.event)?;
                if e.kind == "message_start" {
                    self.turn.as_mut().unwrap().claude_partial = 0;
                    self.turn.as_mut().unwrap().claude_thinking = 0;
                }
                if let Some(delta) = e.delta {
                    match delta.kind.as_ref() {
                        "text_delta" => {
                            self.turn.as_mut().unwrap().claude_partial += delta.text.len();
                            self.text(&delta.text);
                        }
                        "thinking_delta" => {
                            self.turn.as_mut().unwrap().claude_thinking += delta.thinking.len();
                            self.thinking(&delta.thinking);
                        }
                        _ => {}
                    }
                }
            }
            "user" | "assistant" => {
                let msg: ClaudeMessage = parse(f.message)?;
                if !msg.content.is_some_and(|c| c.get().starts_with('[')) {
                    return Ok(());
                }
                let blocks: Vec<Block> = parse(msg.content)?;
                for b in blocks {
                    match b.kind.as_ref() {
                        "thinking" if f.kind == "assistant" => {
                            let sent = &mut self.turn.as_mut().unwrap().claude_thinking;
                            let skip = (*sent).min(b.thinking.len());
                            *sent -= skip;
                            if let Some(suffix) = b.thinking.get(skip..) {
                                self.thinking(suffix);
                            }
                        }
                        "text" if f.kind == "assistant" => {
                            let sent = &mut self.turn.as_mut().unwrap().claude_partial;
                            let skip = (*sent).min(b.text.len());
                            *sent -= skip;
                            if let Some(suffix) = b.text.get(skip..) {
                                self.text(suffix);
                            }
                        }
                        "tool_use" => {
                            if b.name == "TodoWrite" {
                                if let Some(steps) = b
                                    .input
                                    .and_then(|r| serde_json::from_str::<Value>(r.get()).ok())
                                    .and_then(|v| crate::cli_sessions::parse_steps_value(&v))
                                {
                                    self.steps(steps);
                                }
                                continue;
                            }
                            let label = format_claude_tool_label(
                                &b.name,
                                b.input,
                                &self.task.project_dir,
                            );
                            self.tool(&b.id, Some(&label), ToolRunStatus::Running, None, false)?
                        }
                        "tool_result" => {
                            let status = if b.is_error {
                                ToolRunStatus::Failed
                            } else {
                                ToolRunStatus::Done
                            };
                            if let Some(v) = b.content.filter(|c| c.get().starts_with('[')) {
                                for child in parse::<Vec<Block>>(Some(v))? {
                                    if child.kind == "text" {
                                        self.tool(
                                            &b.tool_use_id,
                                            None,
                                            status,
                                            Some(&child.text),
                                            false,
                                        )?;
                                    }
                                }
                                self.tool(&b.tool_use_id, None, status, None, false)?;
                            } else {
                                let text: Text = b
                                    .content
                                    .map(|c| parse(Some(c)))
                                    .transpose()?
                                    .unwrap_or_default();
                                self.tool(&b.tool_use_id, None, status, Some(&text), false)?;
                            }
                        }
                        _ => {}
                    }
                }
                if f.kind == "assistant" {
                    self.turn.as_mut().unwrap().claude_partial = 0;
                    self.turn.as_mut().unwrap().claude_thinking = 0;
                }
            }
            "result" => {
                let result: Text = f
                    .result
                    .map(|r| parse(Some(r)))
                    .transpose()?
                    .unwrap_or_default();
                if f.is_error {
                    self.complete(Some(if f.errors.is_empty() {
                        result.into_owned()
                    } else {
                        f.errors.join("\n")
                    }))?;
                } else {
                    if self.turn.as_ref().unwrap().last_text.is_empty() {
                        self.text(&result);
                    }
                    self.complete(None)?;
                }
            }
            "control_request" => {
                let control: Control = parse(f.request)?;
                if control.subtype == "can_use_tool" {
                    let input = control.input.ok_or("missing permission input")?;
                    let id = serde_json::value::to_raw_value(&f.request_id)
                        .map_err(|e| e.to_string())?;
                    self.prompt(
                        &id,
                        format!("{} {}", control.tool_name, input.get()),
                        "工具请求执行权限".into(),
                        Answer::Claude(input.to_owned()),
                    );
                } else {
                    self.replies.push(json!({"type":"control_response","response":{"subtype":"error","request_id":f.request_id,"error":"Unsupported control request"}}));
                }
            }
            _ => {}
        }
        Ok(())
    }
    fn agy(&mut self, f: Frame<'_>) -> Result<()> {
        if !f.conversation_id.is_empty() {
            self.set_session(f.conversation_id.into_owned());
        }
        let event_name: Text = f
            .event
            .and_then(|raw| serde_json::from_str(raw.get()).ok())
            .unwrap_or_default();
        match event_name.as_ref() {
            "init" => Ok(()),
            "step_update" => {
                if self.turn.is_none() {
                    return Ok(());
                }
                let u: AgyStepUpdate = parse(f.step_update)?;
                if !u.conversation_id.is_empty() {
                    self.set_session(u.conversation_id.into_owned());
                }
                match u.step_type.as_ref() {
                    "agent_response" => {
                        if !u.thinking_delta.is_empty() {
                            self.thinking(&u.thinking_delta);
                        }
                        if !u.text_delta.is_empty() {
                            self.text(&u.text_delta);
                        }
                    }
                    "tool" => {
                        let status = match u.state.as_ref() {
                            "DONE" | "COMPLETED" => ToolRunStatus::Done,
                            "ERROR" | "FAILED" => ToolRunStatus::Failed,
                            _ => ToolRunStatus::Running,
                        };
                        let name = if !u.tool_name.is_empty() {
                            u.tool_name.as_ref()
                        } else {
                            u.tool_info
                                .as_ref()
                                .map(|i| i.name.as_ref())
                                .unwrap_or("tool")
                        };
                        let params = u.tool_info.as_ref().and_then(|i| i.parameters);
                        let bare_name = name.rsplit(':').next().unwrap_or(name);
                        if bare_name == "update_steps" {
                            if let Some(steps) = params
                                .and_then(|r| serde_json::from_str::<Value>(r.get()).ok())
                                .and_then(|v| crate::cli_sessions::parse_steps_value(&v))
                            {
                                self.steps(steps);
                            }
                            return Ok(());
                        }
                        if bare_name == "update_focus" {
                            return Ok(());
                        }
                        let label = format_agy_tool_label(name, params, &self.task.project_dir);
                        let output = u.tool_info.as_ref().and_then(|i| i.output.as_deref());
                        let tool_id = format!("agy-step-{}", u.step_index);
                        self.tool(&tool_id, Some(&label), status, output, true)?;
                        if status == ToolRunStatus::Done {
                            if let Some(path) = extract_agy_edited_path(name, params, &self.task.project_dir) {
                                let turn = self.turn.as_mut().unwrap();
                                if !turn.changed.contains(&path) {
                                    turn.changed.push(path);
                                }
                            }
                        }
                    }
                    _ => {}
                }
                Ok(())
            }
            "result" => {
                if self.turn.is_none() {
                    return Ok(());
                }
                let r: AgyResult = parse(f.result)?;
                if !r.conversation_id.is_empty() {
                    self.set_session(r.conversation_id.into_owned());
                }
                if r.status.eq_ignore_ascii_case("ERROR") {
                    let err = if !r.error.is_empty() {
                        r.error.into_owned()
                    } else {
                        "Agy turn failed".into()
                    };
                    self.complete(Some(err))?;
                } else {
                    if self.turn.as_ref().unwrap().last_text.is_empty() && !r.response.is_empty() {
                        self.text(&r.response);
                    }
                    self.complete(None)?;
                }
                Ok(())
            }
            _ => Ok(()),
        }
    }
}

fn format_agy_tool_label(name: &str, raw_params: Raw<'_>, project_dir: &str) -> String {
    let val: Option<Value> = raw_params.and_then(|r| serde_json::from_str(r.get()).ok());
    let field = |keys: &[&str]| -> Option<String> {
        let obj = val.as_ref()?.as_object()?;
        for k in keys {
            if let Some(s) = obj.get(*k).and_then(Value::as_str).map(str::trim) {
                if !s.is_empty() {
                    return Some(s.to_owned());
                }
            }
        }
        None
    };
    match name {
        "run_command" => field(&["CommandLine", "command_line", "command"])
            .map(|c| format!("$ {}", unwrap_shell_command(&c, project_dir)))
            .unwrap_or_else(|| "Run command".into()),
        "read_file" | "view_file" => field(&["Path", "AbsolutePath", "path", "file_path"])
            .map(|p| format!("Read {}", trim_project_prefix(&p, project_dir)))
            .unwrap_or_else(|| "Read file".into()),
        "edit_file" | "write_file" | "write_to_file" | "replace_file_content"
        | "multi_replace_file_content" => {
            field(&["Path", "TargetFile", "path", "file_path"])
                .map(|p| format!("Edit {}", trim_project_prefix(&p, project_dir)))
                .unwrap_or_else(|| "Edit file".into())
        }
        "grep_search" | "find_by_name" | "list_dir" => {
            field(&["Query", "Pattern", "SearchPath", "DirectoryPath", "query", "pattern"])
                .map(|q| format!("Search {}", truncate_chars(&trim_project_prefix(&q, project_dir), 64)))
                .unwrap_or_else(|| "Search codebase".into())
        }
        "search_web" => field(&["query", "Query"])
            .map(|q| format!("Web {}", truncate_chars(&q, 64)))
            .unwrap_or_else(|| "Web search".into()),
        _ => {
            if let Some(arg) = field(&["Path", "TargetFile", "CommandLine", "Query", "path", "query"]) {
                format!("{name} {}", truncate_chars(&trim_project_prefix(&arg, project_dir), 64))
            } else {
                name.to_owned()
            }
        }
    }
}

fn extract_agy_edited_path(name: &str, raw_params: Raw<'_>, project_dir: &str) -> Option<String> {
    if !matches!(
        name,
        "edit_file"
            | "write_file"
            | "write_to_file"
            | "replace_file_content"
            | "multi_replace_file_content"
    ) {
        return None;
    }
    let val: Value = serde_json::from_str(raw_params?.get()).ok()?;
    let obj = val.as_object()?;
    for key in ["Path", "TargetFile", "path", "file_path"] {
        if let Some(s) = obj.get(key).and_then(Value::as_str).map(str::trim) {
            if !s.is_empty() {
                return Some(trim_project_prefix(s, project_dir));
            }
        }
    }
    None
}

fn trim_project_prefix(raw: &str, project_dir: &str) -> String {
    let trimmed = raw.trim();
    if project_dir.is_empty() {
        return trimmed.to_owned();
    }
    let with_slash = if project_dir.ends_with('/') {
        project_dir.to_owned()
    } else {
        format!("{project_dir}/")
    };
    trimmed.replace(&with_slash, "")
}

fn unwrap_shell_command(raw: &str, project_dir: &str) -> String {
    let mut s = raw.trim();
    for prefix in [
        "/bin/zsh -lc ",
        "/bin/bash -lc ",
        "zsh -lc ",
        "bash -lc ",
        "/bin/sh -c ",
        "sh -c ",
    ] {
        if let Some(rest) = s.strip_prefix(prefix) {
            s = rest.trim();
            if (s.starts_with('\'') && s.ends_with('\''))
                || (s.starts_with('"') && s.ends_with('"'))
            {
                s = &s[1..s.len() - 1];
            }
            break;
        }
    }
    let clean = trim_project_prefix(s, project_dir);
    let single_line = clean.lines().next().unwrap_or(&clean).trim();
    truncate_chars(single_line, 88)
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    let mut out = String::new();
    for (i, ch) in s.chars().enumerate() {
        if i >= max_chars {
            out.push('…');
            break;
        }
        out.push(ch);
    }
    out
}

fn format_codex_tool_label(item: &Item<'_>, project_dir: &str) -> String {
    match item.kind.as_ref() {
        "commandExecution" => {
            if let Some(cmd) = item.command.as_deref().filter(|s| !s.trim().is_empty()) {
                format!("$ {}", unwrap_shell_command(cmd, project_dir))
            } else {
                "Run command".into()
            }
        }
        "fileChange" => {
            if !item.changes.is_empty() {
                let names: Vec<String> = item
                    .changes
                    .iter()
                    .take(3)
                    .map(|c| trim_project_prefix(&c.path, project_dir))
                    .collect();
                let suffix = if item.changes.len() > 3 {
                    format!(" +{}", item.changes.len() - 3)
                } else {
                    String::new()
                };
                format!("Edit {}{}", names.join(", "), suffix)
            } else {
                "Edit files".into()
            }
        }
        "webSearch" => {
            if let Some(q) = item.command.as_deref().or(item.tool.as_deref()) {
                format!("Search web {}", truncate_chars(q.trim(), 72))
            } else {
                "Web search".into()
            }
        }
        _ => item
            .command
            .as_deref()
            .or(item.tool.as_deref())
            .map(|s| trim_project_prefix(s, project_dir))
            .unwrap_or_else(|| item.kind.to_string()),
    }
}

fn format_claude_tool_label(name: &str, raw_input: Raw<'_>, project_dir: &str) -> String {
    let val: Option<Value> = raw_input.and_then(|r| serde_json::from_str(r.get()).ok());
    let str_field = |keys: &[&str]| -> Option<String> {
        let obj = val.as_ref()?.as_object()?;
        for k in keys {
            if let Some(s) = obj.get(*k).and_then(Value::as_str).map(str::trim) {
                if !s.is_empty() {
                    return Some(s.to_owned());
                }
            }
        }
        None
    };

    match name {
        "Bash" => str_field(&["command"])
            .map(|c| format!("$ {}", unwrap_shell_command(&c, project_dir)))
            .unwrap_or_else(|| "Run command".into()),
        "Read" | "View" => str_field(&["file_path", "path"])
            .map(|p| format!("Read {}", trim_project_prefix(&p, project_dir)))
            .unwrap_or_else(|| "Read file".into()),
        "Edit" | "MultiEdit" | "Write" | "NotebookEdit" => str_field(&["file_path", "path"])
            .map(|p| format!("Edit {}", trim_project_prefix(&p, project_dir)))
            .unwrap_or_else(|| format!("{name} file")),
        "Grep" | "Glob" => str_field(&["pattern", "query"])
            .map(|p| format!("Search {}", truncate_chars(&p, 64)))
            .unwrap_or_else(|| "Search codebase".into()),
        "WebSearch" | "WebFetch" => str_field(&["query", "url"])
            .map(|q| format!("Web {}", truncate_chars(&q, 64)))
            .unwrap_or_else(|| name.to_owned()),
        _ => {
            if let Some(arg) = str_field(&["file_path", "path", "command", "query", "pattern"]) {
                format!("{name} {}", truncate_chars(&trim_project_prefix(&arg, project_dir), 64))
            } else {
                name.to_owned()
            }
        }
    }
}

fn extract_plain_summary(text: &str) -> String {
    let first = text
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty() && !l.starts_with("```"))
        .unwrap_or("");
    if first.is_empty() {
        return String::new();
    }
    let stripped = crate::storage::strip_markdown_inline(first);
    let clean = stripped
        .trim_start_matches(|c: char| c == '#' || c == '>' || c == '-' || c.is_whitespace())
        .trim();
    truncate_chars(clean, 120)
}

fn extract_preview_url(text: &str) -> Option<String> {
    for token in text.split_whitespace() {
        let cleaned = token
            .trim_matches(|c: char| matches!(c, '(' | ')' | '[' | ']' | '<' | '>' | '`' | '"' | '\'' | ',' | '.' | '。' | ';'));
        if cleaned.starts_with("http://localhost:")
            || cleaned.starts_with("http://127.0.0.1:")
            || cleaned.starts_with("https://localhost:")
        {
            return Some(cleaned.to_owned());
        }
    }
    None
}
