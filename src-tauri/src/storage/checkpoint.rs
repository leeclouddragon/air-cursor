//! Git plumbing for per-task worktree snapshots. All index writes use the shadow index.
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Output, Stdio},
};

type Result<T> = std::result::Result<T, String>;
pub struct ShadowGitCheckpointer;
struct Repo {
    root: PathBuf,
    index: PathBuf,
    empty_tree: String,
    prefix: String,
    _repo_lock: fs::File,
}

fn git(dir: &Path) -> Command {
    let mut cmd = Command::new("git");
    for key in [
        "GIT_DIR",
        "GIT_COMMON_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        "GIT_PREFIX",
    ] {
        cmd.env_remove(key);
    }
    cmd.current_dir(dir).env("LC_ALL", "C").args([
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.splitIndex=false",
        "-c",
        "core.untrackedCache=false",
    ]);
    cmd
}
fn output(cmd: &mut Command) -> Result<Output> {
    cmd.output().map_err(|e| e.to_string())
}
fn checked(out: Output) -> Result<String> {
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_owned());
    }
    String::from_utf8(out.stdout)
        .map(|s| s.trim_end_matches('\n').to_owned())
        .map_err(|e| e.to_string())
}
impl Repo {
    fn discover(dir: &str, task: &str) -> Result<Option<Self>> {
        if task.is_empty()
            || !task
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        {
            return Err("invalid checkpoint task ID".into());
        }
        let cwd = Path::new(dir);
        let location = output(git(cwd).args(["rev-parse", "--show-toplevel"]))?;
        if !location.status.success()
            && String::from_utf8_lossy(&location.stderr).contains("not a git repository")
        {
            return Ok(None);
        }
        let root = PathBuf::from(checked(location)?);
        let git_dir = PathBuf::from(checked(output(
            git(&root).args(["rev-parse", "--absolute-git-dir"]),
        )?)?);
        let repo_lock = fs::File::open(&git_dir).map_err(|e| e.to_string())?;
        repo_lock.lock().map_err(|e| e.to_string())?;
        let empty_tree = checked(output(git(&root).arg("mktree").stdin(Stdio::null()))?)?;
        Ok(Some(Self {
            root,
            empty_tree,
            index: git_dir.join(format!("air-cursor.{task}.index")),
            prefix: format!("refs/air-cursor/checkpoints/{task}/"),
            _repo_lock: repo_lock,
        }))
    }
    fn command(&self) -> Command {
        let mut cmd = git(&self.root);
        cmd.env("GIT_INDEX_FILE", &self.index)
            .env("GIT_ATTR_SOURCE", &self.empty_tree)
            .env("GIT_ATTR_NOSYSTEM", "1")
            .args([
                "-c",
                "core.autocrlf=false",
                "-c",
                "core.attributesFile=/dev/null",
                "-c",
                "commit.gpgSign=false",
            ])
            .env("GIT_AUTHOR_NAME", "AirCursor")
            .env("GIT_AUTHOR_EMAIL", "snapshot@localhost")
            .env("GIT_COMMITTER_NAME", "AirCursor")
            .env("GIT_COMMITTER_EMAIL", "snapshot@localhost");
        cmd
    }
    fn run(&self, args: &[&str]) -> Result<String> {
        checked(output(self.command().args(args))?)
    }
    fn seed(&self) -> Result<()> {
        match fs::remove_file(&self.index) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
            _ => {}
        }
        // Preserve tracked-but-ignored paths, but never inherit the user's cached
        // stat or assume-unchanged bits. They may describe a filtered Git blob
        // that differs from the actual working bytes (e.g. CRLF or a smudge filter).
        let mut entries = git(&self.root)
            .env("GIT_OPTIONAL_LOCKS", "0")
            .args(["ls-files", "--stage", "-z"])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        let seeded = output(
            self.command()
                .args(["update-index", "-z", "--index-info"])
                .stdin(entries.stdout.take().unwrap()),
        );
        checked(entries.wait_with_output().map_err(|e| e.to_string())?)?;
        checked(seeded?)?;
        Ok(())
    }
    fn refs(&self) -> Result<Vec<(u64, String)>> {
        let list = self.run(&[
            "for-each-ref",
            "--format=%(refname) %(objectname)",
            &self.prefix,
        ])?;
        let mut out = vec![];
        for line in list.lines() {
            let (name, id) = line.split_once(' ').ok_or("invalid checkpoint ref")?;
            let seq = name
                .strip_prefix(&self.prefix)
                .ok_or("unexpected checkpoint namespace")?
                .parse::<u64>()
                .map_err(|e| e.to_string())?;
            out.push((seq, id.to_owned()));
        }
        out.sort_unstable_by_key(|r| r.0);
        Ok(out)
    }
}
impl Drop for Repo {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.index);
    }
}
impl ShadowGitCheckpointer {
    pub fn create_checkpoint(dir: &str, task: &str, seq: u64) -> Result<Option<String>> {
        let Some(repo) = Repo::discover(dir, task)? else {
            return Ok(None);
        };
        repo.seed()?;
        repo.run(&["add", "-A", "--", "."])?;
        let tree = repo.run(&["write-tree"])?;
        let commit = repo.run(&["commit-tree", &tree, "-m", "AirCursor worktree checkpoint"])?;
        let name = format!("{}{seq}", repo.prefix);
        // A crash between ref creation and the SQLite commit can leave an
        // unconsumed ref at this sequence. The same task may safely retry it.
        repo.run(&["update-ref", &name, &commit])?;
        Ok(Some(name))
    }
    pub fn rollback_latest(dir: &str, task: &str) -> Result<(u64, bool)> {
        Self::rollback_with(dir, task, |_, _| Ok(()))
    }
    pub(crate) fn rollback_with(
        dir: &str,
        task: &str,
        record: impl FnOnce(u64, bool) -> Result<()>,
    ) -> Result<(u64, bool)> {
        let repo = Repo::discover(dir, task)?.ok_or("project has no Git worktree")?;
        let refs = repo.refs()?;
        let (seq, target) = refs.last().ok_or("no checkpoint to roll back")?;
        // Stage the current worktree in the disposable index. This turns new
        // untracked files into known paths, so read-tree removes only those
        // introduced since the snapshot. Ignored files stay outside the index.
        repo.seed()?;
        repo.run(&["add", "-A", "--", "."])?;
        let current = repo.run(&["write-tree"])?;
        repo.run(&["read-tree", "-m", "-u", &current, target])?;
        // Keep the recovery ref until the associated SQLite update commits.
        record(*seq, refs.len() > 1)?;
        repo.run(&["update-ref", "-d", &format!("{}{seq}", repo.prefix), target])?;
        Ok((*seq, refs.len() > 1))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rollback_restores_dirty_worktree_and_leaves_index_and_head_intact() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let g = |args: &[&str]| checked(output(git(dir).args(args)).unwrap()).unwrap();
        g(&["init", "-q"]);
        fs::write(dir.join("tracked"), "base").unwrap();
        fs::write(dir.join(".gitignore"), "cache\n").unwrap();
        fs::write(dir.join(".gitattributes"), "eol text eol=lf\n").unwrap();
        fs::write(dir.join("eol"), b"crlf\r\n").unwrap();
        g(&["add", "."]);
        g(&[
            "-c",
            "user.name=test",
            "-c",
            "user.email=test@localhost",
            "commit",
            "-qm",
            "base",
        ]);
        let head = g(&["rev-parse", "HEAD"]);
        fs::write(dir.join("tracked"), "staged").unwrap();
        g(&["add", "tracked"]);
        fs::write(dir.join("tracked"), "dirty").unwrap();
        fs::write(dir.join("untracked"), [0, 1, 255]).unwrap();
        let index = fs::read(dir.join(".git/index")).unwrap();
        let path = dir.to_str().unwrap();
        for seq in [2, 10] {
            ShadowGitCheckpointer::create_checkpoint(path, "test", seq).unwrap();
        }
        fs::write(dir.join("tracked"), "agent").unwrap();
        fs::write(dir.join("eol"), b"changed\n").unwrap();
        fs::remove_file(dir.join("untracked")).unwrap();
        fs::create_dir(dir.join("new")).unwrap();
        fs::write(dir.join("new/file"), "added").unwrap();
        fs::write(dir.join("cache"), "ignored").unwrap();
        assert_eq!(
            ShadowGitCheckpointer::rollback_latest(path, "test").unwrap(),
            (10, true)
        );
        assert_eq!(fs::read(dir.join(".git/index")).unwrap(), index);
        assert_eq!(g(&["rev-parse", "HEAD"]), head);
        assert_eq!(g(&["stash", "list"]), "");
        assert_eq!(fs::read(dir.join("tracked")).unwrap(), b"dirty");
        assert_eq!(fs::read(dir.join("untracked")).unwrap(), [0, 1, 255]);
        assert_eq!(fs::read(dir.join("eol")).unwrap(), b"crlf\r\n");
        assert!(!dir.join("new/file").exists());
        assert!(dir.join("cache").exists());
        assert_eq!(
            ShadowGitCheckpointer::rollback_latest(path, "test").unwrap(),
            (2, false)
        );
    }
}
