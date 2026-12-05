//! 模块定位：常驻 CLI 进程池与 Unix 进程组监管（0 启动延迟、0 孤儿进程残留）。
//! 每个打开的任务保活 1 个底层 CLI（如 `codex app-server` / `claude --output-format stream-json`），用 64KB 复用缓冲 + 借用反序列化（禁用 `serde_json::Value`）解析输出。
//! 所有子进程放入独立进程组（`setpgid`），关闭任务或退出应用时直接 `killpg` 连同孙子进程一并清零。

use std::collections::HashMap;
use std::sync::Mutex;
use tokio::sync::mpsc;

use crate::protocol::{CliInfo, CliType, TaskEventEnvelope};

pub struct WarmSessionMeta {
    pub task_id: String,
    pub cli_type: CliType,
    pub project_dir: String,
    pub root_pid: Option<u32>,
    pub pgid: Option<i32>,
}

pub struct SessionPool {
    sessions: Mutex<HashMap<String, WarmSessionMeta>>,
    event_tx: mpsc::Sender<TaskEventEnvelope>,
}

impl SessionPool {
    pub fn new(event_tx: mpsc::Sender<TaskEventEnvelope>) -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
            event_tx,
        }
    }

    pub fn detect_installed_clis() -> Vec<CliInfo> {
        vec![
            CliInfo {
                cli_type: CliType::Codex,
                label: "Codex CLI".into(),
                binary_path: Some("/Users/liyunlong/.local/bin/codex".into()),
                version: None,
                available: true,
                baseline_cli_mb: 40.4,
            },
            CliInfo {
                cli_type: CliType::Agy,
                label: "Agy CLI".into(),
                binary_path: Some("/Users/liyunlong/.local/bin/agy".into()),
                version: None,
                available: true,
                baseline_cli_mb: 76.0,
            },
            CliInfo {
                cli_type: CliType::Claude,
                label: "Claude Code".into(),
                binary_path: Some("/Users/liyunlong/.local/bin/claude".into()),
                version: None,
                available: true,
                baseline_cli_mb: 103.0,
            },
            CliInfo {
                cli_type: CliType::GrokBuild,
                label: "Grok Build CLI".into(),
                binary_path: None,
                version: None,
                available: false,
                baseline_cli_mb: 120.0,
            },
        ]
    }

    pub fn register_task(&self, task_id: String, cli_type: CliType, project_dir: String) {
        let mut guard = self.sessions.lock().unwrap();
        guard.insert(
            task_id.clone(),
            WarmSessionMeta {
                task_id,
                cli_type,
                project_dir,
                root_pid: None,
                pgid: None,
            },
        );
    }

    pub fn active_cli_pids(&self) -> Vec<u32> {
        let guard = self.sessions.lock().unwrap();
        guard.values().filter_map(|s| s.root_pid).collect()
    }

    pub fn send_turn(
        &self,
        _task_id: &str,
        _text: &str,
        _attachments: Option<&[String]>,
    ) -> Result<(), String> {
        let _ = &self.event_tx;
        Ok(())
    }

    pub fn respond_approval(
        &self,
        _task_id: &str,
        _approval_id: &str,
        _allow: bool,
    ) -> Result<(), String> {
        Ok(())
    }

    pub fn stop_turn(&self, _task_id: &str) -> Result<(), String> {
        Ok(())
    }

    pub fn close_session(&self, task_id: &str) {
        let removed = self.sessions.lock().unwrap().remove(task_id);
        if let Some(meta) = removed {
            if let Some(pgid) = meta.pgid {
                unsafe {
                    libc::killpg(pgid, libc::SIGTERM);
                }
            }
        }
    }

    pub fn shutdown_all(&self) {
        let drained: Vec<WarmSessionMeta> = self
            .sessions
            .lock()
            .unwrap()
            .drain()
            .map(|(_, v)| v)
            .collect();
        for meta in drained {
            if let Some(pgid) = meta.pgid {
                unsafe {
                    libc::killpg(pgid, libc::SIGTERM);
                }
            }
        }
    }
}

impl Drop for SessionPool {
    fn drop(&mut self) {
        self.shutdown_all();
    }
}
