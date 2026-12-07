//! 高频 CLI 输出管线。原始日志分块写盘，只将最近三行和每帧合并后的事件送往 UI。
use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

use memchr::{memchr_iter, memrchr_iter};
use tokio::sync::mpsc;

use crate::protocol::{TaskEventEnvelope, TaskStreamPayload as Payload};

pub const STREAM_CHANNEL_CAPACITY: usize = 1024;
pub const MAX_TAIL_LINES: usize = 3;
/// 120Hz ProMotion frame pacing interval (~8.33ms).
pub const PROMOTION_FRAME_INTERVAL: Duration = Duration::from_nanos(8_333_333);
/// Standard 60Hz fallback frame pacing interval (~16.67ms).
pub const STANDARD_FRAME_INTERVAL: Duration = Duration::from_nanos(16_666_667);

pub struct FixedTailSpiller {
    log_path: PathBuf,
    writer: Option<BufWriter<File>>,
    ring: [String; MAX_TAIL_LINES],
    slot: usize,
    count: usize,
    new_line: bool,
    // A UTF-8 scalar can straddle two reads.
    pending: [u8; 4],
    pending_len: usize,
}

impl FixedTailSpiller {
    pub fn new(log_path: PathBuf) -> Self {
        Self {
            log_path,
            writer: None,
            ring: Default::default(),
            slot: 2,
            count: 0,
            new_line: true,
            pending: [0; 4],
            pending_len: 0,
        }
    }

    pub fn log_path(&self) -> &Path {
        &self.log_path
    }

    pub fn push_line(&mut self, line: &str) -> io::Result<()> {
        self.push_bytes(line.as_bytes())?;
        self.push_bytes(b"\n")
    }

    pub fn push_bytes(&mut self, mut bytes: &[u8]) -> io::Result<()> {
        if bytes.is_empty() {
            return Ok(());
        }
        let writer = match self.writer.as_mut() {
            Some(w) => w,
            None => {
                if let Some(parent) = self.log_path.parent() {
                    fs::create_dir_all(parent)?;
                }
                let file = OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(&self.log_path)?;
                self.writer.insert(BufWriter::with_capacity(65536, file))
            }
        };
        writer.write_all(bytes)?;

        // Earlier lines in the same write can never appear in a snapshot.
        let end = bytes.len() - usize::from(bytes.ends_with(b"\n"));
        if let Some(i) = memrchr_iter(b'\n', &bytes[..end]).nth(MAX_TAIL_LINES - 1) {
            bytes = &bytes[i + 1..];
            self.pending_len = 0;
            self.count = 0;
            self.new_line = true;
        }
        let mut start = 0;
        for end in memchr_iter(b'\n', bytes) {
            self.append_fragment(&bytes[start..end], true);
            start = end + 1;
        }
        if start < bytes.len() {
            self.append_fragment(&bytes[start..], false);
        }
        Ok(())
    }

    fn append_fragment(&mut self, mut bytes: &[u8], terminated: bool) {
        if self.new_line {
            self.slot = (self.slot + 1) % MAX_TAIL_LINES;
            self.ring[self.slot].clear();
            self.count = (self.count + 1).min(MAX_TAIL_LINES);
        }
        let line = &mut self.ring[self.slot];
        if self.pending_len > 0 {
            let width = match self.pending[0] {
                0xc2..=0xdf => 2,
                0xe0..=0xef => 3,
                _ => 4,
            };
            let continuation = bytes
                .iter()
                .take(width - self.pending_len)
                .take_while(|b| **b & 0xc0 == 0x80)
                .count();
            self.pending[self.pending_len..self.pending_len + continuation]
                .copy_from_slice(&bytes[..continuation]);
            self.pending_len += continuation;
            bytes = &bytes[continuation..];
            if self.pending_len == width || terminated || !bytes.is_empty() {
                line.push_str(&String::from_utf8_lossy(&self.pending[..self.pending_len]));
                self.pending_len = 0;
            }
        }
        while !bytes.is_empty() {
            match std::str::from_utf8(bytes) {
                Ok(text) => {
                    line.push_str(text);
                    break;
                }
                Err(error) => {
                    let (valid, rest) = bytes.split_at(error.valid_up_to());
                    line.push_str(unsafe { std::str::from_utf8_unchecked(valid) });
                    if let Some(n) = error.error_len() {
                        line.push('\u{fffd}');
                        bytes = &rest[n..];
                    } else {
                        if terminated {
                            line.push('\u{fffd}');
                        } else {
                            self.pending[..rest.len()].copy_from_slice(rest);
                            self.pending_len = rest.len();
                        }
                        break;
                    }
                }
            }
        }
        if terminated && line.ends_with('\r') {
            line.pop();
        }
        self.new_line = terminated;
    }

    pub fn flush(&mut self) -> io::Result<()> {
        self.writer.as_mut().map_or(Ok(()), Write::flush)
    }

    pub fn finish(&mut self) -> io::Result<()> {
        self.flush()?;
        self.writer.take();
        Ok(())
    }

    pub fn snapshot_tail(&self) -> Vec<String> {
        (0..self.count)
            .rev()
            .map(|age| {
                let mut s = self.ring[(self.slot + MAX_TAIL_LINES - age) % MAX_TAIL_LINES].clone();
                if age == 0 && self.pending_len > 0 {
                    s.push('\u{fffd}');
                }
                s
            })
            .collect()
    }
}

pub fn coalesce_frame_batch(mut raw: Vec<TaskEventEnvelope>) -> Vec<TaskEventEnvelope> {
    if raw.len() < 2 {
        return raw;
    }
    // Walk backwards so each surviving tool snapshot retains its true position.
    let mut seen = HashSet::new();
    let mut seen_steps = HashSet::new();
    let mut keep = vec![true; raw.len()];
    for (i, ev) in raw.iter().enumerate().rev() {
        match &ev.payload {
            Payload::ToolActivity { message_id, tool } => {
                keep[i] = seen.insert((&ev.task_id, message_id, &tool.tool_id));
            }
            Payload::StepsUpdated { message_id, .. } => {
                keep[i] = seen_steps.insert((&ev.task_id, message_id));
            }
            Payload::TextDelta { .. } | Payload::ThinkingDelta { .. } => {}
            _ => {
                seen.clear();
                seen_steps.clear();
            }
        }
    }
    let mut merged: Vec<TaskEventEnvelope> = Vec::with_capacity(raw.len());
    for (event, keep) in raw.drain(..).zip(keep) {
        if !keep {
            continue;
        }
        if let Some(last) = merged
            .last_mut()
            .filter(|last| last.task_id == event.task_id)
        {
            match (&mut last.payload, &event.payload) {
                (
                    Payload::TextDelta {
                        message_id: a,
                        delta: text,
                    },
                    Payload::TextDelta {
                        message_id: b,
                        delta,
                    },
                )
                | (
                    Payload::ThinkingDelta {
                        message_id: a,
                        delta: text,
                    },
                    Payload::ThinkingDelta {
                        message_id: b,
                        delta,
                    },
                ) if a == b => {
                    text.push_str(delta);
                    last.seq = event.seq;
                    last.timestamp = event.timestamp;
                    continue;
                }
                _ => {}
            }
        }
        merged.push(event);
    }
    merged
}

pub fn frame_interval_for_hz(hz: u32) -> Duration {
    let clamped = hz.clamp(60, 240) as u64;
    Duration::from_nanos(1_000_000_000 / clamped)
}

pub fn spawn_frame_coalescer<F>(rx: mpsc::Receiver<TaskEventEnvelope>, emit_batch: F)
where
    F: FnMut(Vec<TaskEventEnvelope>) + Send + 'static,
{
    spawn_frame_coalescer_with_interval(rx, PROMOTION_FRAME_INTERVAL, emit_batch);
}

pub fn spawn_frame_coalescer_with_interval<F>(
    mut rx: mpsc::Receiver<TaskEventEnvelope>,
    frame_interval: Duration,
    mut emit_batch: F,
)
where
    F: FnMut(Vec<TaskEventEnvelope>) + Send + 'static,
{
    tauri::async_runtime::spawn(async move {
        let mut last_emit: Option<tokio::time::Instant> = None;
        while let Some(first) = rx.recv().await {
            let mut events = Vec::with_capacity(32);
            events.push(first);

            // Leading-edge delivery: emit immediately when waking from idle (0ms first-token
            // delay), then pace continuous high-frequency bursts at the display's native refresh
            // cadence (8.33ms on 120Hz ProMotion).
            let now = tokio::time::Instant::now();
            if let Some(prev) = last_emit {
                let elapsed = now.saturating_duration_since(prev);
                if elapsed < frame_interval {
                    tokio::time::sleep(frame_interval - elapsed).await;
                }
            }

            while events.len() < STREAM_CHANNEL_CAPACITY {
                match rx.try_recv() {
                    Ok(event) => events.push(event),
                    Err(_) => break,
                }
            }
            last_emit = Some(tokio::time::Instant::now());
            emit_batch(coalesce_frame_batch(events));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::*;
    #[test]
    fn spill_fifty_thousand_lines() {
        use std::fmt::Write;
        let dir = tempfile::tempdir().unwrap();
        let mut log = FixedTailSpiller::new(dir.path().join("task/tool.log"));
        let mut input = String::new();
        for i in 0..50000 {
            writeln!(input, "line {i}").unwrap();
        }
        let start = std::time::Instant::now();
        for bytes in input.as_bytes().chunks(65536) {
            log.push_bytes(bytes).unwrap();
        }
        log.flush().unwrap();
        let elapsed = start.elapsed();
        eprintln!("50000 log lines {elapsed:?}");
        assert!(elapsed < Duration::from_millis(15), "{elapsed:?}");
        assert_eq!(
            log.snapshot_tail(),
            ["line 49997", "line 49998", "line 49999"]
        );
        assert_eq!(fs::read(log.log_path()).unwrap(), input.as_bytes());
    }
    #[test]
    fn split_unicode_partial_and_empty_lines() {
        let dir = tempfile::tempdir().unwrap();
        let mut log = FixedTailSpiller::new(dir.path().join("tool"));
        for &b in "first\r\n\n文🙂\r\n尾".as_bytes() {
            log.push_bytes(&[b]).unwrap();
        }
        assert_eq!(log.snapshot_tail(), ["", "文🙂", "尾"]);
    }
    fn event(n: u64, payload: Payload) -> TaskEventEnvelope {
        TaskEventEnvelope {
            task_id: "a".into(),
            seq: n,
            timestamp: n,
            payload,
        }
    }
    fn tool(n: u64) -> TaskEventEnvelope {
        event(
            n,
            Payload::ToolActivity {
                message_id: "m".into(),
                tool: ToolActivityCard {
                    tool_id: "t".into(),
                    action_label: n.to_string(),
                    status: ToolRunStatus::Running,
                    tail_lines: vec![],
                    log_file_path: None,
                },
            },
        )
    }
    #[test]
    fn combine_frame_without_losing_text_or_crossing_boundaries() {
        let mut raw: Vec<_> = (0..500)
            .map(|i| {
                event(
                    i,
                    Payload::TextDelta {
                        message_id: "m".into(),
                        delta: format!("{i}文"),
                    },
                )
            })
            .collect();
        raw.extend((500..700).map(tool));
        let merged = coalesce_frame_batch(raw);
        assert_eq!(merged.len(), 2);
        assert!(
            matches!(&merged[0].payload, Payload::TextDelta{delta,..} if delta == &(0..500).map(|i|format!("{i}文")).collect::<String>())
        );
        assert_eq!(merged[1].seq, 699);
        let raw = vec![
            tool(0),
            event(
                1,
                Payload::TaskStatusChanged {
                    status: TaskStatus::Idle,
                    preview_url: None,
                },
            ),
            tool(2),
            tool(3),
        ];
        assert_eq!(
            coalesce_frame_batch(raw)
                .iter()
                .map(|e| e.seq)
                .collect::<Vec<_>>(),
            [0, 1, 3]
        );
    }

    #[test]
    fn frame_interval_clamps_to_promotion_bounds() {
        assert_eq!(frame_interval_for_hz(120), Duration::from_nanos(8_333_333));
        assert_eq!(frame_interval_for_hz(60), Duration::from_nanos(16_666_666));
        assert_eq!(frame_interval_for_hz(30), Duration::from_nanos(16_666_666));
        assert_eq!(frame_interval_for_hz(480), Duration::from_nanos(4_166_666));
    }
}
