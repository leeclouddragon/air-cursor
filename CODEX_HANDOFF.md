# AirCursor — Rust Layer (`src-tauri`) Handoff Spec for Codex

> **Independent open-source project** (not affiliated with Grok Build / Anysphere).
> Target hardware: **MacBook Air (8GB / 16GB Apple Silicon, fanless)**.
> Core rule: **Performance, zero spawn latency, and minimal memory footprint come first.**

## 1. Real-World Measured Baselines (Apple Silicon macOS `phys_footprint`)

Measured directly on M4 Pro macOS (`top` `MEM` = Activity Monitor `phys_footprint`):
- **Antigravity Desktop**: `1,726 MB` (19 processes) vs **`agy` CLI**: `76 MB`
- **Codex / ChatGPT Desktop**: `1,503 MB` (21 processes, of which `.codex` core is only `177 MB`) vs **`codex app-server`**: `40.4 MB` / **`codex` CLI**: `10.0 MB`
- **Claude Code CLI**: `103 MB` idle (`~250–400 MB` active)
- **Cursor orphan workers**: left `1,571 MB` across 10 orphan processes after window close!

Therefore, AirCursor's target formula is simply:
**`Total Footprint = Thin Tauri Shell (~80–130 MB) + Warm Open CLI Sessions (0 orphan leaks)`**.
**Do NOT implement auto-kill / hibernation timers in v1** — keep open tasks warm so follow-up messages have **0 ms cold-start overhead**. Only kill a CLI subprocess when the user explicitly closes that task (`close_task`) or exits the app.

---

## 2. Architecture & Rust Responsibilities (`src-tauri/`)

The Svelte 5 frontend is implemented in `src/` and talks exclusively via [`src/lib/ipc.ts`](./src/lib/ipc.ts) matching [`src/lib/types.ts`](./src/lib/types.ts).

1. **Warm Keep-Alive CLI Pool (`codex`, `claude`, `agy`, `grok_build`)**
   - Keep a warm persistent subprocess/connection per open task (e.g., `codex app-server` JSON-RPC over stdio, persistent `claude` stream-json session, etc.) inside `project_dir`.
   - Normalize streaming events into `TaskEventEnvelope` emitted on Tauri event channel `"task:event"`.
   - Write verbose tool stdout/stderr directly to `~/.air-cursor/logs/<task_id>/<tool_id>.log` on disk; send **at most the last 3 lines** (`tail_lines`) to the frontend.
2. **SQLite Local Persistence (`rusqlite`, WAL mode)**
   - Store tasks, `ChatItem` history, CLI `session_id`s, and git checkpoint refs in `~/.air-cursor/state.sqlite3`.
   - `get_messages` paginates (`cursor` = `seq`, `limit` default 50) so the frontend never loads full history into memory.
3. **Silent Git Checkpoints (`rollback_last_turn`)**
   - Before each user turn, snapshot the working tree via `git write-tree` + `git commit-tree` stored under `refs/air-cursor/checkpoints/<task_id>/<seq>` without polluting the user's `HEAD` commit log or `git stash`.
   - `rollback_last_turn(task_id)` restores the working tree in `≤ 200 ms`.
4. **Strict Process Group Cleanup (Zero Orphans) & Real macOS Metrics**
   - Put every CLI subprocess in its own process group / `kill_on_drop` guard; hook `RunEvent::Exit` so closing a task or quitting the app leaves **0 orphan processes**.
   - Implement `get_metrics()` on macOS via `proc_pid_rusage(pid, RUSAGE_INFO_V4, ...)` (`ri_phys_footprint`) summed across:
     - `app_mb`: Tauri main + WKWebView processes
     - `cli_mb`: All currently open CLI child processes
     - `swap_used_mb`: via `sysctlbyname("vm.swapusage", ...)`

---

## 3. Exact Tauri v2 Commands (`#[tauri::command]`)

All field names use **`snake_case`** matching [`src/lib/types.ts`](./src/lib/types.ts):

| Command | Arguments | Return Type |
| :--- | :--- | :--- |
| `detect_clis` | *(none)* | `Result<Vec<CliInfo>, String>` |
| `list_tasks` | *(none)* | `Result<Vec<TaskSummary>, String>` |
| `create_task` | `project_dir: String, cli_type: CliType, title: Option<String>` | `Result<TaskSummary, String>` |
| `close_task` | `task_id: String` | `Result<(), String>` *(kills that task's CLI process group immediately)* |
| `get_messages` | `task_id: String, cursor: Option<u64>, limit: usize` | `Result<MessagePage, String>` |
| `send_message` | `task_id: String, text: String, attachments: Option<Vec<String>>` | `Result<ChatItem, String>` |
| `respond_approval` | `task_id: String, approval_id: String, allow: bool` | `Result<(), String>` |
| `stop_task` | `task_id: String` | `Result<(), String>` |
| `rollback_last_turn` | `task_id: String` | `Result<TaskSummary, String>` |
| `open_external_url` | `url: String` | `Result<(), String>` *(opens system browser via `/usr/bin/open`)* |
| `get_metrics` | *(none)* | `Result<SystemMetrics, String>` |

### Event Stream Channel: `"task:event"`

Emit `TaskEventEnvelope` JSON via `app_handle.emit("task:event", envelope)`:

```rust
#[derive(Serialize, Clone)]
pub struct TaskEventEnvelope {
    pub task_id: String,
    pub seq: u64,
    pub timestamp: u64,
    pub payload: TaskStreamPayload,
}

#[derive(Serialize, Clone)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TaskStreamPayload {
    TextDelta { message_id: String, delta: String },
    ToolActivity { message_id: String, tool: ToolActivityCard },
    ApprovalRequired { message_id: String, approval: ApprovalRequest },
    TurnCompleted { message_id: String, summary: TurnSummaryCard },
    TaskStatusChanged {
        status: TaskStatus,
        can_rollback: Option<bool>,
        preview_url: Option<String>,
    },
    Error { message_id: String, error: String },
}
```

---

## 4. Hard Performance Red Lines

- **Cold start to interactive**: `≤ 300 ms`
- **Follow-up message dispatch overhead**: `< 10 ms` (CLI stays warm)
- **Idle CPU usage**: `≤ 0.2%`
- **Shell `phys_footprint` (`app_mb`)**: `≤ 130 MB`
- **Orphan child processes after task close or app exit**: `0`
- **Frontend integration**: Vite dev server `http://localhost:1420`, production build `dist/`.
