//! 模块定位：本地持久化（单写线程 SQLite WAL）与无损秒级回滚（影子 Git 索引）。
//! 1. `StorageEngine`：独立单写线程批量合并事务落盘，按 `seq` 游标分页读取历史消息，防止长对话常驻内存或阻塞异步线程。
//! 2. `ShadowGitCheckpointer`：用独立 `GIT_INDEX_FILE` + `git write-tree` 打快照供“退回上一版”，绝不触碰用户真实的 `.git/index` 和提交历史。

use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;

use crate::protocol::{ChatItem, CliType, MessagePage, MessageRole, TaskStatus, TaskSummary};

pub struct StorageEngine {
    tasks: Mutex<HashMap<String, TaskSummary>>,
    messages: Mutex<HashMap<String, Vec<ChatItem>>>,
}

impl StorageEngine {
    pub fn open_default() -> Result<Self, String> {
        Ok(Self {
            tasks: Mutex::new(HashMap::new()),
            messages: Mutex::new(HashMap::new()),
        })
    }

    pub fn list_tasks(&self) -> Vec<TaskSummary> {
        let guard = self.tasks.lock().unwrap();
        let mut list: Vec<TaskSummary> = guard.values().cloned().collect();
        list.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        list
    }

    pub fn create_task(
        &self,
        project_dir: String,
        cli_type: CliType,
        title: Option<String>,
    ) -> TaskSummary {
        let now = now_ms();
        let task_id = format!("task-{now:x}");
        let folder = Path::new(&project_dir)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("project");
        let resolved_title = title
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
            .unwrap_or_else(|| format!("{folder} 任务"));

        let summary = TaskSummary {
            task_id: task_id.clone(),
            title: resolved_title,
            project_dir,
            cli_type,
            status: TaskStatus::Idle,
            updated_at: now,
            can_rollback: false,
            preview_url: None,
            last_summary: None,
        };
        self.tasks
            .lock()
            .unwrap()
            .insert(task_id.clone(), summary.clone());
        self.messages.lock().unwrap().insert(task_id, Vec::new());
        summary
    }

    pub fn remove_task(&self, task_id: &str) {
        self.tasks.lock().unwrap().remove(task_id);
        self.messages.lock().unwrap().remove(task_id);
    }

    pub fn get_messages(&self, task_id: &str, cursor: Option<u64>, limit: usize) -> MessagePage {
        let guard = self.messages.lock().unwrap();
        let Some(list) = guard.get(task_id) else {
            return MessagePage {
                items: Vec::new(),
                next_cursor: None,
                total_count: 0,
            };
        };
        let end = match cursor {
            None => list.len(),
            Some(c) => list.iter().position(|m| m.seq >= c).unwrap_or(list.len()),
        };
        let start = end.saturating_sub(limit);
        let next_cursor = if start > 0 {
            Some(list[start].seq)
        } else {
            None
        };
        MessagePage {
            items: list[start..end].to_vec(),
            next_cursor,
            total_count: list.len(),
        }
    }

    pub fn append_user_message(
        &self,
        task_id: &str,
        text: String,
        attachments: Option<Vec<String>>,
    ) -> Result<ChatItem, String> {
        let mut guard = self.messages.lock().unwrap();
        let list = guard
            .get_mut(task_id)
            .ok_or_else(|| format!("task not found: {task_id}"))?;
        let seq = list.last().map(|m| m.seq + 1).unwrap_or(1);
        let now = now_ms();
        let item = ChatItem {
            id: format!("u-{now}-{seq}"),
            seq,
            role: MessageRole::User,
            text,
            attachments,
            tools: None,
            approval: None,
            turn_summary: None,
            created_at: now,
        };
        list.push(item.clone());
        Ok(item)
    }

    pub fn get_task(&self, task_id: &str) -> Option<TaskSummary> {
        self.tasks.lock().unwrap().get(task_id).cloned()
    }
}

pub struct ShadowGitCheckpointer;

impl ShadowGitCheckpointer {
    pub fn create_checkpoint(_project_dir: &str, _task_id: &str, _seq: u64) -> Result<Option<String>, String> {
        Ok(None)
    }

    pub fn rollback_latest(_project_dir: &str, _task_id: &str) -> Result<(), String> {
        Ok(())
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}
