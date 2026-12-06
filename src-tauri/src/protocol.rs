//! 模块定位：前后端唯一通信协议结构（与前端 `src/lib/types.ts` 严格 1:1 对齐，禁止单方面增删字段）。

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CliType {
    Codex,
    Claude,
    Agy,
    GrokBuild,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskStatus {
    Running,
    WaitingApproval,
    Idle,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelOption {
    pub id: String,
    pub label: String,
    pub efforts: Vec<String>,
    pub default_effort: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CliInfo {
    pub cli_type: CliType,
    pub label: String,
    pub binary_path: Option<String>,
    pub version: Option<String>,
    pub available: bool,
    pub baseline_cli_mb: f64,
    #[serde(default)]
    pub models: Vec<ModelOption>,
    #[serde(default)]
    pub default_model: Option<String>,
    #[serde(default)]
    pub default_effort: Option<String>,
    #[serde(default)]
    pub supports_fast: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskSummary {
    pub task_id: String,
    pub title: String,
    pub project_dir: String,
    pub cli_type: CliType,
    pub status: TaskStatus,
    pub updated_at: u64,
    pub can_rollback: bool,
    pub preview_url: Option<String>,
    pub last_summary: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub effort: Option<String>,
    #[serde(default)]
    pub fast_mode: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolRunStatus {
    Running,
    Done,
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolActivityCard {
    pub tool_id: String,
    pub action_label: String,
    pub status: ToolRunStatus,
    /// Strictly capped at <= 3 lines; full output spills directly to `log_file_path`.
    pub tail_lines: Vec<String>,
    pub log_file_path: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalResolution {
    Pending,
    Allowed,
    Denied,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApprovalRequest {
    pub approval_id: String,
    pub command: String,
    pub reason: String,
    pub resolved: ApprovalResolution,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChangedFile {
    pub path: String,
    // Binary files and older history entries have no line counts.
    pub additions: Option<u64>,
    pub deletions: Option<u64>,
}

impl ChangedFile {
    pub fn without_counts(path: String) -> Self {
        Self {
            path,
            additions: None,
            deletions: None,
        }
    }
}

fn read_changed_files<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Vec<ChangedFile>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Entry {
        File(ChangedFile),
        Legacy(String),
    }
    Ok(Vec::<Entry>::deserialize(d)?
        .into_iter()
        .map(|entry| match entry {
            Entry::File(file) => file,
            Entry::Legacy(path) => ChangedFile::without_counts(path),
        })
        .collect())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TurnSummaryCard {
    #[serde(deserialize_with = "read_changed_files")]
    pub changed_files: Vec<ChangedFile>,
    pub plain_summary: String,
    pub snapshot_id: Option<String>,
    pub preview_url: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MessageRole {
    User,
    Assistant,
    System,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatItem {
    pub id: String,
    pub seq: u64,
    pub role: MessageRole,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thinking: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attachments: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tools: Option<Vec<ToolActivityCard>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub approval: Option<ApprovalRequest>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turn_summary: Option<TurnSummaryCard>,
    pub created_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MessagePage {
    pub items: Vec<ChatItem>,
    pub next_cursor: Option<u64>,
    pub total_count: usize,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct SystemMetrics {
    pub app_mb: f64,
    pub cli_mb: f64,
    pub total_mb: f64,
    pub active_clis: usize,
    pub swap_used_mb: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TaskStreamPayload {
    TaskTitleChanged {
        title: String,
    },
    ThinkingDelta {
        message_id: String,
        delta: String,
    },
    TextDelta {
        message_id: String,
        delta: String,
    },
    ToolActivity {
        message_id: String,
        tool: ToolActivityCard,
    },
    ApprovalRequired {
        message_id: String,
        approval: ApprovalRequest,
    },
    TurnCompleted {
        message_id: String,
        summary: TurnSummaryCard,
    },
    TaskStatusChanged {
        status: TaskStatus,
        #[serde(skip_serializing_if = "Option::is_none")]
        can_rollback: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        preview_url: Option<String>,
    },
    Error {
        message_id: String,
        error: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskEventEnvelope {
    pub task_id: String,
    pub seq: u64,
    pub timestamp: u64,
    pub payload: TaskStreamPayload,
}
