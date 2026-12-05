//! 常驻 CLI 进程池。每任务一个进程组、单个 stdout 读缓冲，关闭时回收整个组。
mod driver;
mod wire;
use crate::protocol::*;
use crate::storage::{ShadowGitCheckpointer, StorageEngine};
use driver::Driver;
use std::{
    collections::HashMap,
    fs, io,
    path::PathBuf,
    process::Stdio,
    sync::{
        atomic::{AtomicU32, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncRead, AsyncReadExt},
    process::{Child, Command},
    sync::{mpsc, oneshot, Mutex as AsyncMutex},
    task::JoinHandle,
};

type Result<T> = std::result::Result<T, String>;
struct Group {
    child: Child,
    pid: i32,
}
impl Group {
    fn spawn(cmd: &mut Command) -> Result<Self> {
        #[cfg(unix)]
        unsafe {
            cmd.pre_exec(|| {
                if libc::setpgid(0, 0) == 0 {
                    Ok(())
                } else {
                    Err(io::Error::last_os_error())
                }
            });
        }
        let child = cmd.kill_on_drop(true).spawn().map_err(|e| e.to_string())?;
        let pid = child.id().ok_or("missing CLI pid")? as i32;
        Ok(Self { child, pid })
    }
    fn terminate(&mut self) -> Result<()> {
        if self.pid == 0 {
            return Ok(());
        }
        #[cfg(unix)]
        {
            self.child.try_wait().map_err(|e| e.to_string())?;
            let signal = |sig| {
                if unsafe { libc::killpg(self.pid, sig) } == 0 {
                    return Ok(true);
                }
                let e = io::Error::last_os_error();
                if e.raw_os_error() == Some(libc::ESRCH) {
                    return Ok(false);
                }
                #[cfg(target_os = "macos")]
                if e.raw_os_error() == Some(libc::EPERM) {
                    // Darwin may reject signals while the last zombies are being
                    // reaped. Query this group before treating EPERM as a live failure.
                    let mut members = [0i32; 128];
                    let n = unsafe {
                        libc::proc_listpgrppids(
                            self.pid,
                            members.as_mut_ptr().cast(),
                            size_of_val(&members) as i32,
                        )
                    };
                    if n == 0 {
                        return Ok(false);
                    }
                    if n > 0
                        && (n as usize) < members.len()
                        && members[..n as usize].iter().all(|&pid| {
                            let mut bsd = std::mem::MaybeUninit::<libc::proc_bsdinfo>::uninit();
                            let size = size_of_val(&bsd) as i32;
                            unsafe {
                                libc::proc_pidinfo(
                                    pid,
                                    libc::PROC_PIDTBSDINFO,
                                    0,
                                    bsd.as_mut_ptr().cast(),
                                    size,
                                ) != size
                                    || bsd.assume_init().pbi_status == libc::SZOMB
                            }
                        })
                    {
                        return Ok(true);
                    }
                }
                Err(format!("cannot signal group {} with {sig}: {e}", self.pid))
            };
            signal(libc::SIGTERM)?;
            // Leave time for the kernel to reap killed grandchildren within the close budget.
            let deadline = Instant::now() + Duration::from_millis(50);
            loop {
                self.child.try_wait().map_err(|e| e.to_string())?;
                if !signal(0)? {
                    break;
                }
                if Instant::now() >= deadline {
                    signal(libc::SIGKILL)?;
                    break;
                }
                std::thread::sleep(Duration::from_millis(1));
            }
        }
        #[cfg(not(unix))]
        self.child.start_kill().map_err(|e| e.to_string())?;
        while self.child.try_wait().map_err(|e| e.to_string())?.is_none() {
            std::thread::sleep(Duration::from_millis(1));
        }
        #[cfg(unix)]
        while unsafe { libc::killpg(self.pid, 0) } == 0 {
            std::thread::sleep(Duration::from_millis(1));
        }
        self.pid = 0;
        Ok(())
    }
}
impl Drop for Group {
    fn drop(&mut self) {
        let _ = self.terminate();
    }
}

#[derive(Default)]
struct Slot {
    live: AsyncMutex<Option<Live>>,
    pid: Arc<AtomicU32>,
}
struct Live {
    driver: Arc<AsyncMutex<Driver>>,
    group: Arc<Mutex<Group>>,
    reader: JoinHandle<()>,
    pid: Arc<AtomicU32>,
}
impl Live {
    async fn close(mut self) -> Result<()> {
        self.reader.abort();
        let group = self.group.clone();
        tokio::task::spawn_blocking(move || group.lock().unwrap().terminate())
            .await
            .map_err(|e| e.to_string())??;
        let _ = (&mut self.reader).await;
        self.pid.store(0, Ordering::Release);
        Ok(())
    }
}
impl Drop for Live {
    fn drop(&mut self) {
        self.reader.abort();
        self.pid.store(0, Ordering::Release);
    }
}

pub struct SessionPool {
    slots: Mutex<HashMap<String, Arc<Slot>>>,
    db: StorageEngine,
    tx: mpsc::Sender<TaskEventEnvelope>,
}
const CLIS: &[(CliType, &str, &str, f64)] = &[
    (CliType::Codex, "codex", "Codex CLI", 40.4),
    (CliType::Claude, "claude", "Claude Code", 103.0),
    (CliType::Agy, "agy", "Agy CLI", 76.0),
    (CliType::GrokBuild, "grok", "Grok Build CLI", 120.0),
];
fn enriched_path() -> std::ffi::OsString {
    let current = std::env::var_os("PATH").unwrap_or_default();
    let mut entries: Vec<PathBuf> = Vec::new();
    if let Some(home) = std::env::var_os("HOME") {
        let h = PathBuf::from(home);
        entries.push(h.join(".local/bin"));
        entries.push(h.join(".bun/bin"));
        entries.push(h.join(".cargo/bin"));
    }
    entries.push(PathBuf::from("/opt/homebrew/bin"));
    entries.push(PathBuf::from("/usr/local/bin"));
    for p in std::env::split_paths(&current) {
        if !entries.contains(&p) {
            entries.push(p);
        }
    }
    std::env::join_paths(entries).unwrap_or(current)
}

fn binary(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    let local = std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/bin"));
    std::env::split_paths(&path)
        .chain(local)
        .chain([
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/local/bin"),
        ])
        .filter_map(|p| std::path::absolute(p.join(name)).ok())
        .find(|p| {
            let Ok(meta) = p.metadata() else {
                return false;
            };
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                meta.is_file() && meta.permissions().mode() & 0o111 != 0
            }
            #[cfg(not(unix))]
            {
                meta.is_file()
            }
        })
}

impl SessionPool {
    pub fn new(tx: mpsc::Sender<TaskEventEnvelope>, db: StorageEngine) -> Self {
        Self {
            slots: Default::default(),
            db,
            tx,
        }
    }
    pub fn detect_installed_clis() -> Vec<CliInfo> {
        CLIS.iter()
            .map(|&(cli_type, name, label, baseline_cli_mb)| {
                let path = binary(name);
                CliInfo {
                    cli_type,
                    label: label.into(),
                    available: path.is_some() && cli_type != CliType::GrokBuild,
                    binary_path: path.map(|p| p.to_string_lossy().into_owned()),
                    version: None,
                    baseline_cli_mb,
                }
            })
            .collect()
    }
    fn slot(&self, id: &str) -> Arc<Slot> {
        self.slots
            .lock()
            .unwrap()
            .entry(id.into())
            .or_default()
            .clone()
    }
    pub fn active_cli_pids(&self) -> Vec<u32> {
        self.slots
            .lock()
            .unwrap()
            .values()
            .map(|s| s.pid.load(Ordering::Acquire))
            .filter(|p| *p != 0)
            .collect()
    }
    pub async fn create_task(
        &self,
        dir: String,
        cli: CliType,
        title: Option<String>,
    ) -> Result<TaskSummary> {
        let dir = if let Some(rest) = dir.strip_prefix("~/") {
            PathBuf::from(std::env::var_os("HOME").ok_or("HOME is unset")?).join(rest)
        } else {
            PathBuf::from(dir)
        };
        let dir = dir.canonicalize().map_err(|e| e.to_string())?;
        if !dir.is_dir() {
            return Err("project must be a directory".into());
        }
        let task = self
            .db
            .create_task(dir.to_string_lossy().into_owned(), cli, title)?;
        let slot = self.slot(&task.task_id);
        let mut live = slot.live.lock().await;
        match self.launch(task.clone(), &slot).await {
            Ok(worker) => {
                *live = Some(worker);
                Ok(task)
            }
            Err(e) => {
                self.slots.lock().unwrap().remove(&task.task_id);
                self.db.remove_task(&task.task_id)?;
                Err(e)
            }
        }
    }
    async fn launch(&self, task: TaskSummary, slot: &Slot) -> Result<Live> {
        let name = CLIS.iter().find(|c| c.0 == task.cli_type).unwrap().1;
        let mut cmd =
            Command::new(binary(name).ok_or_else(|| format!("{name} executable not found"))?);
        let previous = self.db.session_id(&task.task_id)?;
        match task.cli_type {
            CliType::Codex => {
                cmd.arg("app-server");
            }
            CliType::Claude => {
                cmd.args([
                    "--print",
                    "--input-format",
                    "stream-json",
                    "--output-format",
                    "stream-json",
                    "--verbose",
                    "--include-partial-messages",
                    "--permission-prompt-tool",
                    "stdio",
                ]);
                let has_messages = self
                    .db
                    .get_messages(&task.task_id, None, 1)
                    .map(|p| !p.items.is_empty())
                    .unwrap_or(false);
                if has_messages {
                    if let Some(id) = &previous {
                        cmd.args(["--resume", id]);
                    }
                }
            }
            CliType::Agy => {
                cmd.arg("acp");
            }
            CliType::GrokBuild => {
                return Err("Grok Build has no supported streaming transport".into())
            }
        }
        self.spawn(task, slot, cmd, previous).await
    }
    async fn spawn(
        &self,
        task: TaskSummary,
        slot: &Slot,
        mut cmd: Command,
        previous: Option<String>,
    ) -> Result<Live> {
        let dir = self.db.logs.join(&task.task_id);
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let stderr = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(dir.join(".stderr.log"))
            .map_err(|e| e.to_string())?;
        cmd.current_dir(&task.project_dir)
            .env("PATH", enriched_path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(stderr);
        let mut group = Group::spawn(&mut cmd)?;
        let stdin = group.child.stdin.take().unwrap();
        let stdout = group.child.stdout.take().unwrap();
        let (signal, ready) = oneshot::channel();
        let mut driver = Driver::new(
            task,
            self.db.clone(),
            stdin,
            previous,
            self.tx.clone(),
            signal,
        );
        driver.initialize().await?;
        let driver = Arc::new(AsyncMutex::new(driver));
        let read_driver = driver.clone();
        let pid = slot.pid.clone();
        pid.store(group.pid as u32, Ordering::Release);
        let group = Arc::new(Mutex::new(group));
        let cleanup = group.clone();
        let read_pid = pid.clone();
        let reader = tokio::spawn(async move {
            let error = read_frames(stdout, &read_driver)
                .await
                .err()
                .unwrap_or_else(|| "CLI closed its output".into());
            read_driver.lock().await.failed(error).await;
            let _ = tokio::task::spawn_blocking(move || cleanup.lock().unwrap().terminate()).await;
            read_pid.store(0, Ordering::Release);
        });
        let live = Live {
            driver,
            group,
            reader,
            pid,
        };
        let started = tokio::time::timeout(Duration::from_secs(20), ready)
            .await
            .map_err(|_| "CLI initialization timed out".to_string())
            .and_then(|v| v.map_err(|e| e.to_string()))
            .and_then(|v| v);
        if let Err(e) = started {
            live.close().await?;
            return Err(e);
        }
        Ok(live)
    }
    pub async fn send_turn(
        &self,
        id: &str,
        text: String,
        attachments: Option<Vec<String>>,
    ) -> Result<ChatItem> {
        let slot = self.slot(id);
        let mut live = slot.live.lock().await;
        let task = self.db.get_task(id)?;
        if live.as_ref().is_some_and(|v| v.reader.is_finished()) {
            live.take().unwrap().close().await?;
        }
        if live.is_none() {
            *live = Some(self.launch(task.clone(), &slot).await?);
        }
        let mut driver = live.as_ref().unwrap().driver.lock().await;
        if driver.turn.is_some() {
            return Err("a turn is already running".into());
        }
        let seq = self.db.next_seq(id)?;
        let db = self.db.clone();
        let ((user, title), snapshot) = tokio::task::spawn_blocking(move || {
            let snapshot = match ShadowGitCheckpointer::create_checkpoint(
                &task.project_dir,
                &task.task_id,
                seq,
            ) {
                Ok(snap) => snap,
                Err(err) => {
                    eprintln!(
                        "checkpoint skipped for {} ({}): {err}",
                        task.task_id, task.project_dir
                    );
                    None
                }
            };
            let user = db.begin_turn(&task.task_id, seq, text, attachments, snapshot.is_some())?;
            Ok::<_, String>((user, snapshot))
        })
        .await
        .map_err(|e| e.to_string())??;
        if let Some(title) = title {
            driver.title_changed(title);
        }
        let request = driver.start(&user, snapshot);
        driver.flush().await?;
        if let Err(e) = driver.write(request).await {
            driver.failed(e.clone()).await;
            return Err(e);
        }
        Ok(user)
    }
    pub async fn rename_task(&self, id: &str, title: String) -> Result<TaskSummary> {
        let slot = self.slots.lock().unwrap().get(id).cloned();
        let Some(slot) = slot else {
            return self.db.rename_task(id, title);
        };
        let live = slot.live.lock().await;
        let task = self.db.rename_task(id, title)?;
        if let Some(worker) = live.as_ref() {
            let mut driver = worker.driver.lock().await;
            driver.title_changed(task.title.clone());
            driver.flush().await?;
        }
        Ok(task)
    }
    pub async fn respond_approval(&self, id: &str, approval: &str, allow: bool) -> Result<()> {
        let slot = self.slot(id);
        let live = slot.live.lock().await;
        let worker = live.as_ref().ok_or("session is closed")?;
        let result = worker.driver.lock().await.answer(approval, allow).await;
        result
    }
    pub async fn stop_turn(&self, id: &str) -> Result<()> {
        let slot = self.slot(id);
        let live = slot.live.lock().await;
        let worker = live.as_ref().ok_or("session is closed")?;
        let result = worker.driver.lock().await.interrupt().await;
        result
    }
    pub async fn rollback(&self, id: &str) -> Result<TaskSummary> {
        let slot = self.slot(id);
        let mut live = slot.live.lock().await;
        let task = self.db.get_task(id)?;
        if let Some(worker) = live.as_ref() {
            if worker.driver.lock().await.turn.is_some() {
                return Err("stop the active turn before rollback".into());
            }
        }
        if let Some(worker) = live.take() {
            worker.close().await?;
        }
        let db = self.db.clone();
        tokio::task::spawn_blocking(move || {
            ShadowGitCheckpointer::rollback_with(&task.project_dir, &task.task_id, |seq, more| {
                db.finish_rollback(&task.task_id, seq, more)
            })?;
            db.get_task(&task.task_id)
        })
        .await
        .map_err(|e| e.to_string())?
    }
    pub async fn close_session(&self, id: &str) -> Result<()> {
        let slot = self.slot(id);
        let mut live = slot.live.lock().await;
        if let Some(worker) = live.take() {
            worker.close().await?;
        }
        self.db.remove_task(id)?;
        self.slots.lock().unwrap().remove(id);
        Ok(())
    }
    pub async fn shutdown_all(&self) -> Result<()> {
        let slots = std::mem::take(&mut *self.slots.lock().unwrap());
        let mut jobs = tokio::task::JoinSet::new();
        for (_, slot) in slots {
            jobs.spawn(async move {
                if let Some(worker) = slot.live.lock().await.take() {
                    worker.close().await?;
                }
                Ok::<(), String>(())
            });
        }
        let mut errors = Vec::new();
        while let Some(result) = jobs.join_next().await {
            if let Err(e) = result.map_err(|e| e.to_string()).and_then(|r| r) {
                errors.push(e);
            }
        }
        if errors.is_empty() {
            Ok(())
        } else {
            Err(errors.join("\n"))
        }
    }
}

// A single read buffer per pipe. Only records spanning reads use the reusable
// overflow allocation. A corrupt unbounded record must not exhaust app memory.
async fn read_frames(
    mut stdout: impl AsyncRead + Unpin,
    driver: &AsyncMutex<Driver>,
) -> Result<()> {
    const MAX_RECORD: usize = 64 * 1024 * 1024;
    let mut buf = Box::new([0u8; 65536]);
    let mut partial = Vec::new();
    loop {
        let n = stdout.read(buf.as_mut()).await.map_err(|e| e.to_string())?;
        let mut d = driver.lock().await;
        if n == 0 {
            if !partial.is_empty() {
                d.line(&partial)?;
                d.flush().await?;
            }
            return Ok(());
        }
        let mut start = 0;
        for end in memchr::memchr_iter(b'\n', &buf[..n]) {
            let part = &buf[start..end];
            if partial.len() + part.len() > MAX_RECORD {
                return Err("CLI record exceeds 64 MiB".into());
            }
            if partial.is_empty() {
                d.line(part)?;
            } else {
                partial.extend_from_slice(part);
                d.line(&partial)?;
                partial.clear();
            }
            start = end + 1;
        }
        if partial.len() + n - start > MAX_RECORD {
            return Err("CLI record exceeds 64 MiB".into());
        }
        partial.extend_from_slice(&buf[start..n]);
        d.flush().await?;
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    #[tokio::test]
    async fn close_session_reaps_whole_process_group() {
        let tmp = tempfile::tempdir().unwrap();
        let db = StorageEngine::open(&tmp.path().join("state.sqlite3")).unwrap();
        let (tx, _rx) = mpsc::channel(16);
        let pool = SessionPool::new(tx, db.clone());
        for ignore_term in [false, true] {
            let task = db
                .create_task(
                    tmp.path().to_string_lossy().into_owned(),
                    CliType::Claude,
                    None,
                )
                .unwrap();
            let slot = pool.slot(&task.task_id);
            let mut cmd = Command::new("/bin/sh");
            let trap = if ignore_term { "trap '' TERM; " } else { "" };
            cmd.arg("-c").arg(format!(
                "{trap}sleep 60 & a=$!; sleep 60 & b=$!; echo \"$a $b\" > children; wait"
            ));
            *slot.live.lock().await =
                Some(pool.spawn(task.clone(), &slot, cmd, None).await.unwrap());
            let group = slot.pid.load(Ordering::Acquire) as i32;
            let children = tmp.path().join("children");
            let pids = tokio::time::timeout(Duration::from_secs(2), async {
                loop {
                    if let Ok(s) = fs::read_to_string(&children) {
                        let p: Vec<i32> =
                            s.split_whitespace().map(|v| v.parse().unwrap()).collect();
                        if p.len() == 2 {
                            break p;
                        }
                    }
                    tokio::time::sleep(Duration::from_millis(1)).await;
                }
            })
            .await
            .unwrap();
            for pid in &pids {
                assert_eq!(unsafe { libc::getpgid(*pid) }, group);
            }
            let start = Instant::now();
            pool.close_session(&task.task_id).await.unwrap();
            for pid in pids {
                assert_eq!(unsafe { libc::kill(pid, 0) }, -1);
                assert_eq!(io::Error::last_os_error().raw_os_error(), Some(libc::ESRCH));
            }
            assert_eq!(unsafe { libc::killpg(group, 0) }, -1);
            let elapsed = start.elapsed();
            eprintln!("close group (TERM ignored={ignore_term}) {elapsed:?}");
            assert!(elapsed < Duration::from_millis(150), "{elapsed:?}");
            fs::remove_file(children).unwrap();
        }
    }
}

#[cfg(test)]
mod integration_tests;
