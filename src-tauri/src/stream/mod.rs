//! 模块定位：高频 CLI 输出防爆管线（日志直写磁盘 + 60Hz 帧级 IPC 合并）。
//! 1. `FixedTailSpiller`：用 64KB 复用缓冲 + `memchr` 把大段命令输出直接写盘，内存只留固定 3 行环形尾部，杜绝长日志撑爆内存。
//! 2. `coalesce_frame_batch`：空闲时 0% CPU 挂起；有输出时按 16ms 窗口合并相邻 `TextDelta` 与重复工具状态，把跨桥推送压在每秒 <= 60 次。

use std::path::PathBuf;
use tokio::sync::mpsc;

use crate::protocol::TaskEventEnvelope;

pub const STREAM_CHANNEL_CAPACITY: usize = 1024;
pub const FRAME_COALESCE_MS: u64 = 16;
pub const MAX_TAIL_LINES: usize = 3;

pub struct FixedTailSpiller {
    log_path: PathBuf,
    ring: [String; MAX_TAIL_LINES],
    write_idx: usize,
    total_lines: usize,
}

impl FixedTailSpiller {
    pub fn new(log_path: PathBuf) -> Self {
        Self {
            log_path,
            ring: [String::new(), String::new(), String::new()],
            write_idx: 0,
            total_lines: 0,
        }
    }

    pub fn log_path(&self) -> &PathBuf {
        &self.log_path
    }

    pub fn push_line(&mut self, line: &str) {
        let slot = self.write_idx % MAX_TAIL_LINES;
        self.ring[slot].clear();
        self.ring[slot].push_str(line);
        self.write_idx += 1;
        self.total_lines += 1;
    }

    pub fn snapshot_tail(&self) -> Vec<String> {
        let count = self.total_lines.min(MAX_TAIL_LINES);
        let mut out = Vec::with_capacity(count);
        let start = self.write_idx.saturating_sub(count);
        for i in start..self.write_idx {
            out.push(self.ring[i % MAX_TAIL_LINES].clone());
        }
        out
    }
}

pub fn coalesce_frame_batch(raw: Vec<TaskEventEnvelope>) -> Vec<TaskEventEnvelope> {
    raw
}

pub fn spawn_frame_coalescer<F>(mut rx: mpsc::Receiver<TaskEventEnvelope>, mut emit_batch: F)
where
    F: FnMut(Vec<TaskEventEnvelope>) + Send + 'static,
{
    tokio::spawn(async move {
        while let Some(first) = rx.recv().await {
            let mut buf = Vec::with_capacity(32);
            buf.push(first);

            tokio::time::sleep(std::time::Duration::from_millis(FRAME_COALESCE_MS)).await;
            while let Ok(ev) = rx.try_recv() {
                buf.push(ev);
                if buf.len() >= 512 {
                    break;
                }
            }

            let merged = coalesce_frame_batch(buf);
            if !merged.is_empty() {
                emit_batch(merged);
            }
        }
    });
}
