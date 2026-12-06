//! 常驻 CLI 进程池。每任务一个进程组、单个 stdout 读缓冲，关闭时回收整个组。
mod driver;
mod wire;
use crate::protocol::*;
use crate::storage::StorageEngine;
use driver::Driver;
use std::{
    collections::HashMap,
    fs, io,
    path::PathBuf,
    process::Stdio,
    sync::{
        atomic::{AtomicU32, Ordering},
        Arc, Mutex, OnceLock,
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

const STD_EFFORTS: &[&str] = &["low", "medium", "high", "xhigh"];
const FULL_EFFORTS: &[&str] = &["low", "medium", "high", "xhigh", "max"];

fn model_opt(id: &str, label: &str, efforts: &[&str], def: &str) -> ModelOption {
    ModelOption {
        id: id.into(),
        label: label.into(),
        efforts: efforts.iter().map(|s| (*s).into()).collect(),
        default_effort: def.into(),
    }
}

fn ensure_model(models: &mut Vec<ModelOption>, cfg: Option<&String>, efforts: &[&str], def: &str) {
    if let Some(m) = cfg {
        if !models.iter().any(|x| &x.id == m) {
            models.insert(0, model_opt(m, m, efforts, def));
        }
    }
}

fn binary(name: &str) -> Option<PathBuf> {
    std::env::split_paths(&enriched_path())
        .filter_map(|p| std::path::absolute(p.join(name)).ok())
        .find(|p| {
            p.metadata().is_ok_and(|meta| {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    meta.is_file() && meta.permissions().mode() & 0o111 != 0
                }
                #[cfg(not(unix))]
                meta.is_file()
            })
        })
}

fn codex_config_defaults() -> (Option<String>, Option<String>) {
    let Some(home) = std::env::var_os("HOME") else { return (None, None) };
    let Ok(text) = fs::read_to_string(PathBuf::from(home).join(".codex/config.toml")) else { return (None, None) };
    let (mut model, mut effort) = (None, None);
    for line in text.lines().map(str::trim) {
        if line.starts_with('[') { break; }
        if line.starts_with('#') { continue; }
        if let Some((k, v)) = line.split_once('=') {
            let val = v.trim().trim_matches(['"', '\'']).to_owned();
            if val.is_empty() { continue; }
            match k.trim() {
                "model" => model = Some(val),
                "model_reasoning_effort" => effort = Some(val),
                _ => {}
            }
        }
    }
    (model, effort)
}

fn codex_models_and_defaults() -> (Vec<ModelOption>, Option<String>, Option<String>) {
    let (cfg_model, cfg_effort) = codex_config_defaults();
    let mut models = Vec::new();
    if let Some(home) = std::env::var_os("HOME") {
        if let Ok(val) = fs::read_to_string(PathBuf::from(home).join(".codex/models_cache.json"))
            .ok()
            .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
            .ok_or(())
        {
            if let Some(list) = val.as_array().or_else(|| val.get("models").and_then(|v| v.as_array())) {
                for item in list {
                    if item.get("visibility").and_then(|v| v.as_str()).unwrap_or("list") != "list" { continue; }
                    let Some(slug) = item.get("slug").or_else(|| item.get("id")).and_then(|v| v.as_str()) else { continue };
                    let label = item.get("display_name").and_then(|v| v.as_str()).unwrap_or(slug).to_owned();
                    let mut efforts: Vec<String> = item
                        .get("supported_reasoning_levels")
                        .and_then(|v| v.as_array())
                        .map(|a| a.iter().filter_map(|e| e.as_str().or_else(|| e.get("effort").and_then(|x| x.as_str())).map(str::to_owned)).collect())
                        .unwrap_or_default();
                    if efforts.is_empty() { efforts = STD_EFFORTS.iter().map(|s| (*s).into()).collect(); }
                    let default_effort = item.get("default_reasoning_level").and_then(|v| v.as_str()).unwrap_or("high").into();
                    models.push(ModelOption { id: slug.into(), label, efforts, default_effort });
                }
            }
        }
    }
    if models.is_empty() {
        models = vec![
            model_opt("gpt-5.3-codex", "GPT-5.3 Codex", STD_EFFORTS, "high"),
            model_opt("gpt-5.2-codex", "GPT-5.2 Codex", STD_EFFORTS, "high"),
        ];
    }
    ensure_model(&mut models, cfg_model.as_ref(), STD_EFFORTS, cfg_effort.as_deref().unwrap_or("high"));
    let default_model = cfg_model.or_else(|| models.first().map(|m| m.id.clone()));
    let default_effort = cfg_effort.or_else(|| default_model.as_deref().and_then(|dm| models.iter().find(|m| m.id == dm)).map(|m| m.default_effort.clone()));
    (models, default_model, default_effort)
}

fn claude_models_and_defaults() -> (Vec<ModelOption>, Option<String>, Option<String>) {
    let cfg_model = std::env::var_os("HOME")
        .and_then(|h| fs::read_to_string(PathBuf::from(h).join(".claude/settings.json")).ok())
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|v| v.get("model")?.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned));
    let mut models = vec![
        model_opt("opus", "Claude Opus", FULL_EFFORTS, "high"),
        model_opt("sonnet", "Claude Sonnet", FULL_EFFORTS, "high"),
        model_opt("haiku", "Claude Haiku", &["low", "medium", "high"], "medium"),
    ];
    ensure_model(&mut models, cfg_model.as_ref(), FULL_EFFORTS, "high");
    (models, cfg_model.or_else(|| Some("opus".into())), Some("high".into()))
}

fn split_agy_effort(id: &str) -> (&str, Option<&str>) {
    for suffix in ["xhigh", "high", "medium", "low", "max"] {
        if let Some(base) = id.strip_suffix(&format!("-{suffix}")) {
            return (base, Some(suffix));
        }
    }
    (id, None)
}

fn strip_effort_paren(label: &str) -> String {
    let t = label.trim();
    t.rfind(" (").filter(|_| t.ends_with(')')).map(|i| t[..i].trim()).unwrap_or(t).to_owned()
}

fn agy_models_and_defaults() -> (Vec<ModelOption>, Option<String>, Option<String>) {
    static AGY_CACHE: OnceLock<Vec<ModelOption>> = OnceLock::new();
    let models = AGY_CACHE
        .get_or_init(|| {
            type AgyModelGroups = HashMap<String, (String, Vec<String>)>;
            let (mut order, mut by_base): (Vec<String>, AgyModelGroups) = (vec![], HashMap::new());
            if let Some(out) = binary("agy").and_then(|bin| std::process::Command::new(bin).arg("models").env("PATH", enriched_path()).output().ok()).filter(|o| o.status.success()) {
                for line in String::from_utf8_lossy(&out.stdout).lines() {
                    let Some((id, label)) = line.split_once('\t').map(|(a, b)| (a.trim(), b)) else { continue };
                    if id.is_empty() || id.starts_with("Fetching") { continue; }
                    let (base, eff) = split_agy_effort(id);
                    let entry = by_base.entry(base.into()).or_insert_with(|| { order.push(base.into()); (strip_effort_paren(label), vec![]) });
                    if let Some(e) = eff.filter(|e| !entry.1.iter().any(|x| x == e)) { entry.1.push(e.into()); }
                }
            }
            let rank = |e: &str| ["low", "medium", "high", "xhigh", "max"].iter().position(|&x| x == e).unwrap_or(5);
            let mut list: Vec<ModelOption> = order
                .into_iter()
                .filter_map(|base| {
                    let (label, mut efforts) = by_base.remove(&base)?;
                    efforts.sort_by_key(|e| rank(e));
                    let default_effort = if efforts.iter().any(|e| e == "high") { "high".into() } else { efforts.first().cloned().unwrap_or_default() };
                    Some(ModelOption { id: base, label, efforts, default_effort })
                })
                .collect();
            if list.is_empty() {
                list = vec![
                    model_opt("gemini-4-neon", "Gemini 4 Neon", STD_EFFORTS, "high"),
                    model_opt("gemini-4-carbon", "Gemini 4 Carbon", &["low", "medium", "high"], "high"),
                    model_opt("claude-opus-5-5", "Claude Opus 5.5", &["low", "medium", "high"], "high"),
                ];
            }
            list
        })
        .clone();
    let dm = models.first().map(|m| m.id.clone());
    let de = models.first().map(|m| m.default_effort.clone());
    (models, dm, de)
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
                let available = path.is_some() && cli_type != CliType::GrokBuild;
                let (models, default_model, default_effort, supports_fast) = match cli_type {
                    CliType::Codex => {
                        let (m, dm, de) = codex_models_and_defaults();
                        (m, dm, de, true)
                    }
                    CliType::Claude => {
                        let (m, dm, de) = claude_models_and_defaults();
                        (m, dm, de, false)
                    }
                    CliType::Agy => {
                        let (m, dm, de) = agy_models_and_defaults();
                        (m, dm, de, false)
                    }
                    CliType::GrokBuild => (vec![], None, None, false),
                };
                CliInfo {
                    cli_type,
                    label: label.into(),
                    available,
                    binary_path: path.map(|p| p.to_string_lossy().into_owned()),
                    version: None,
                    baseline_cli_mb,
                    models,
                    default_model,
                    default_effort,
                    supports_fast,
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
        self.create_task_with_config(dir, cli, title, None, None, false, ExecutionMode::Default)
            .await
    }
    #[allow(clippy::too_many_arguments)]
    pub async fn create_task_with_config(
        &self,
        dir: String,
        cli: CliType,
        title: Option<String>,
        model: Option<String>,
        effort: Option<String>,
        fast_mode: bool,
        execution_mode: ExecutionMode,
    ) -> Result<TaskSummary> {
        let stored_dir = if dir.trim().is_empty() {
            String::new()
        } else {
            let path = if let Some(rest) = dir.strip_prefix("~/") {
                PathBuf::from(std::env::var_os("HOME").ok_or("HOME is unset")?).join(rest)
            } else {
                PathBuf::from(&dir)
            };
            let canonical = path.canonicalize().map_err(|e| e.to_string())?;
            if !canonical.is_dir() {
                return Err("project must be a directory".into());
            }
            canonical.to_string_lossy().into_owned()
        };
        let task = self.db.create_task_with_config(
            stored_dir,
            cli,
            title,
            model,
            effort,
            fast_mode,
            execution_mode,
        )?;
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
    fn ensure_adopted(&self, id: &str) -> Result<TaskSummary> {
        if let Ok(task) = self.db.get_task(id) {
            return Ok(task);
        }
        let Some(ext) = crate::cli_sessions::find_external_session(id) else {
            return Err("task not found".into());
        };
        let history = crate::cli_sessions::read_external_messages(id, None, 250)
            .map(|p| p.items)
            .unwrap_or_default();
        self.db.adopt_external_task(
            ext.task_id,
            ext.title,
            ext.project_dir,
            ext.cli_type,
            ext.session_id,
            ext.model,
            ext.effort,
            history,
        )
    }
    pub async fn update_task_config(
        &self,
        id: &str,
        model: Option<String>,
        effort: Option<String>,
        fast_mode: bool,
        execution_mode: Option<ExecutionMode>,
    ) -> Result<TaskSummary> {
        let _ = self.ensure_adopted(id)?;
        let updated =
            self.db
                .update_task_config(id, model, effort, fast_mode, execution_mode)?;
        let slot = self.slots.lock().unwrap().get(id).cloned();
        if let Some(slot) = slot {
            let mut live = slot.live.lock().await;
            if let Some(worker) = live.as_ref() {
                let mut driver = worker.driver.lock().await;
                let prev_fast = driver.task.fast_mode;
                let prev_model = driver.task.model.clone();
                let prev_effort = driver.task.effort.clone();
                let prev_mode = driver.task.execution_mode;
                let is_idle = driver.turn.is_none();
                driver.apply_config(updated.clone()).await?;
                let needs_respawn = is_idle
                    && (prev_mode != updated.execution_mode
                        || match updated.cli_type {
                            CliType::Claude | CliType::Agy => {
                                prev_model != updated.model || prev_effort != updated.effort
                            }
                            CliType::Codex => prev_fast != updated.fast_mode,
                            _ => false,
                        });
                drop(driver);
                if needs_respawn {
                    if let Some(old) = live.take() {
                        old.close().await?;
                    }
                }
            }
        }
        Ok(updated)
    }
    async fn launch(&self, task: TaskSummary, slot: &Slot) -> Result<Live> {
        let name = CLIS.iter().find(|c| c.0 == task.cli_type).unwrap().1;
        let mut cmd =
            Command::new(binary(name).ok_or_else(|| format!("{name} executable not found"))?);
        let has_messages = self
            .db
            .get_messages(&task.task_id, None, 1)
            .map(|p| !p.items.is_empty())
            .unwrap_or(false);
        let previous = if has_messages {
            self.db.session_id(&task.task_id)?
        } else {
            None
        };
        match task.cli_type {
            CliType::Codex => {
                cmd.arg("app-server");
                if let Some(m) = task.model.as_deref().filter(|s| !s.is_empty()) {
                    cmd.args(["-c", &format!("model=\"{m}\"")]);
                }
                if let Some(e) = task.effort.as_deref().filter(|s| !s.is_empty()) {
                    cmd.args(["-c", &format!("model_reasoning_effort=\"{e}\"")]);
                }
                if task.fast_mode {
                    cmd.args(["-c", "service_tier=\"fast\""]);
                }
                match task.execution_mode {
                    ExecutionMode::Plan => {
                        cmd.args([
                            "-c",
                            "sandbox_mode=\"read-only\"",
                            "-c",
                            "approval_policy=\"on-request\"",
                        ]);
                    }
                    ExecutionMode::Auto => {
                        cmd.args(["-c", "approval_policy=\"never\""]);
                    }
                    ExecutionMode::Default => {}
                }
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
                if let Some(m) = task.model.as_deref().filter(|s| !s.is_empty()) {
                    cmd.args(["--model", m]);
                }
                if let Some(e) = task.effort.as_deref().filter(|s| !s.is_empty()) {
                    cmd.args(["--effort", e]);
                }
                match task.execution_mode {
                    ExecutionMode::Plan => {
                        cmd.args(["--permission-mode", "plan"]);
                    }
                    ExecutionMode::Auto => {
                        cmd.args(["--permission-mode", "auto"]);
                    }
                    ExecutionMode::Default => {}
                }
                if let Some(id) = &previous {
                    cmd.args(["--resume", id]);
                }
            }
            CliType::Agy => {
                cmd.args([
                    "--print=",
                    "--input-format",
                    "stream-json",
                    "--output-format",
                    "stream-json",
                ]);
                if let Some(m) = task.model.as_deref().filter(|s| !s.is_empty()) {
                    cmd.args(["--model", m]);
                }
                if let Some(e) = task.effort.as_deref().filter(|s| !s.is_empty()) {
                    cmd.args(["--effort", e]);
                }
                match task.execution_mode {
                    ExecutionMode::Plan => {
                        cmd.args(["--mode", "plan"]);
                    }
                    ExecutionMode::Auto => {
                        cmd.args(["--mode", "auto"]);
                    }
                    ExecutionMode::Default => {}
                }
                if let Some(id) = &previous {
                    cmd.args(["--conversation", id]);
                }
                cmd.env("AGY_CLI_DISABLE_AUTO_UPDATE", "true");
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
        let work_dir = if task.project_dir.trim().is_empty() {
            std::env::var_os("HOME")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("/"))
        } else {
            PathBuf::from(&task.project_dir)
        };
        cmd.current_dir(&work_dir)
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
        let task = self.ensure_adopted(id)?;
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
        let (user, title) = self.db.begin_turn(&task.task_id, seq, text, attachments)?;
        if let Some(title) = title {
            driver.title_changed(title);
        }
        let request = driver.start(&user);
        driver.flush().await?;
        if let Err(e) = driver.write(request).await {
            driver.failed(e.clone()).await;
            return Err(e);
        }
        Ok(user)
    }
    pub async fn rename_task(&self, id: &str, title: String) -> Result<TaskSummary> {
        let _ = self.ensure_adopted(id)?;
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
        let mut live = slot.live.lock().await;
        let is_agy = {
            let worker = live.as_ref().ok_or("session is closed")?;
            let mut driver = worker.driver.lock().await;
            let is_agy = driver.kind == CliType::Agy;
            driver.interrupt().await?;
            is_agy
        };
        if is_agy {
            if let Some(worker) = live.take() {
                worker.close().await?;
            }
        }
        Ok(())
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
