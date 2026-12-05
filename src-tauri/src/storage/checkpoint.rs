//! Git plumbing for per-task worktree snapshots. All index writes use the shadow index.
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Output, Stdio},
};

use crate::protocol::ChangedFile;
const MAX_DIFF_BYTES: usize = 256 * 1024;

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
fn worktree_root(dir: &str) -> Result<Option<PathBuf>> {
    let cwd = Path::new(dir);
    let location = output(git(cwd).args(["rev-parse", "--show-toplevel"]))?;
    if !location.status.success()
        && String::from_utf8_lossy(&location.stderr).contains("not a git repository")
    {
        return Ok(None);
    }
    Ok(Some(PathBuf::from(checked(location)?)))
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
        let Some(root) = worktree_root(dir)? else {
            return Ok(None);
        };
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
    fn capture_tree(&self) -> Result<String> {
        self.seed()?;
        self.run(&["add", "-A", "--", "."])?;
        self.run(&["write-tree"])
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
        let tree = repo.capture_tree()?;
        let commit = repo.run(&["commit-tree", &tree, "-m", "AirCursor worktree checkpoint"])?;
        let name = format!("{}{seq}", repo.prefix);
        // A crash between ref creation and the SQLite commit can leave an
        // unconsumed ref at this sequence. The same task may safely retry it.
        repo.run(&["update-ref", &name, &commit])?;
        Ok(Some(name))
    }
    /// Pin the end tree with the actual pre-turn commit as its parent. Later
    /// workspace edits and index changes cannot affect this pair of trees.
    pub(crate) fn finish_turn(
        dir: &str,
        task: &str,
        before: &str,
    ) -> Result<(String, Vec<ChangedFile>)> {
        let repo = Repo::discover(dir, task)?.ok_or("project is no longer a Git worktree")?;
        let seq = before
            .strip_prefix(&repo.prefix)
            .and_then(|s| s.parse::<u64>().ok())
            .ok_or("invalid checkpoint")?;
        if before != format!("{}{seq}", repo.prefix) {
            return Err("invalid checkpoint".into());
        }
        let tree = repo.capture_tree()?;
        let commit = repo.run(&[
            "commit-tree",
            &tree,
            "-p",
            before,
            "-m",
            "AirCursor turn result",
        ])?;
        let stats = repo.run(&[
            "diff",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--numstat",
            "-z",
            before,
            &commit,
            "--",
        ])?;
        let mut files = Vec::new();
        for line in stats.split_terminator('\0') {
            let mut fields = line.splitn(3, '\t');
            let mut count = || match fields.next() {
                Some("-") => Ok(None),
                Some(s) => s
                    .parse::<u64>()
                    .map(Some)
                    .map_err(|_| "invalid Git line count"),
                None => Err("incomplete Git numstat"),
            };
            let additions = count()?;
            let deletions = count()?;
            let path = fields.next().ok_or("missing Git path")?.to_owned();
            files.push(ChangedFile {
                path,
                additions,
                deletions,
            });
        }
        let snapshot = format!("refs/air-cursor/turns/{task}/{seq}/{commit}");
        repo.run(&["update-ref", &snapshot, &commit])?;
        Ok((snapshot, files))
    }

    pub fn file_diff(dir: &str, task: &str, snapshot: &str, path: &str) -> Result<String> {
        let prefix = format!("refs/air-cursor/turns/{task}/");
        let (seq, oid) = snapshot
            .strip_prefix(&prefix)
            .and_then(|rest| rest.split_once('/'))
            .ok_or("该快照没有此任务的轮末差异")?;
        if seq.parse::<u64>().is_err()
            || !(oid.len() == 40 || oid.len() == 64)
            || !oid.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err("invalid turn snapshot".into());
        }
        if path.contains('\0') || path.split('/').any(|s| matches!(s, "" | "." | "..")) {
            return Err("expected a repository-relative file path".into());
        }
        let root = worktree_root(dir)?.ok_or("project has no Git worktree")?;
        // Resolve the task-owned ref once so concurrent rollback cannot change
        // one side of a read. All following commands use immutable object IDs.
        if checked(output(git(&root).args([
            "rev-parse",
            "--verify",
            snapshot,
        ]))?)?
            != oid
        {
            return Err("turn snapshot no longer exists".into());
        }
        let parent = format!("{oid}^");
        let mut exists = false;
        for rev in [parent.as_str(), oid] {
            let entry = checked(output(git(&root).args([
                "--literal-pathspecs",
                "ls-tree",
                "-z",
                rev,
                "--",
                path,
            ]))?)?;
            exists |= !entry.is_empty() && !entry.starts_with("040000 ");
        }
        if !exists {
            return Err("file does not exist in this turn".into());
        }

        // A file can become a directory in the same turn. Exclude descendants
        // explicitly so clicking its old name cannot return other files' hunks.
        let include = format!(":(top,literal){path}");
        let mut exclude = String::from(":(top,exclude,glob)");
        for c in path.chars() {
            if matches!(c, '*' | '?' | '[' | ']' | '\\') {
                exclude.push('\\');
            }
            exclude.push(c);
        }
        exclude.push_str("/**");
        let mut child = git(&root)
            .args([
                "diff",
                "--no-color",
                "--no-ext-diff",
                "--no-textconv",
                "--no-renames",
                &parent,
                oid,
                "--",
                &include,
                &exclude,
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        let mut bytes = Vec::new();
        let read = child
            .stdout
            .take()
            .unwrap()
            .take(MAX_DIFF_BYTES as u64 + 1)
            .read_to_end(&mut bytes);
        if read.is_err() || bytes.len() > MAX_DIFF_BYTES {
            let _ = child.kill();
        }
        let status = child.wait().map_err(|e| e.to_string())?;
        read.map_err(|e| e.to_string())?;
        if bytes.len() > MAX_DIFF_BYTES {
            return Err("单文件 diff 超过 256 KiB".into());
        }
        if !status.success() {
            return Err("Git could not read the file diff".into());
        }
        String::from_utf8(bytes).map_err(|_| "文件差异无法按 UTF-8 显示".into())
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
        let current = repo.capture_tree()?;
        repo.run(&["read-tree", "-m", "-u", &current, target])?;
        // Keep the recovery ref until the associated SQLite update commits.
        record(*seq, refs.len() > 1)?;
        repo.run(&["update-ref", "-d", &format!("{}{seq}", repo.prefix), target])?;
        let prefix = format!("refs/air-cursor/turns/{task}/{seq}/");
        for result in repo
            .run(&["for-each-ref", "--format=%(refname)", &prefix])?
            .lines()
        {
            repo.run(&["update-ref", "-d", result])?;
        }
        Ok((*seq, refs.len() > 1))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn turn_diffs_remain_immutable_scoped_and_bounded() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let path = dir.to_str().unwrap();
        checked(output(git(dir).arg("init")).unwrap()).unwrap();
        fs::write(dir.join("removed"), "a\nb\n").unwrap();
        fs::create_dir(dir.join("src")).unwrap();
        fs::write(dir.join("src/[*]"), "base\n").unwrap();
        let before = ShadowGitCheckpointer::create_checkpoint(path, "task-a", 1)
            .unwrap()
            .unwrap();
        fs::remove_file(dir.join("removed")).unwrap();
        fs::write(dir.join("src/[*]"), "first\n").unwrap();
        fs::write(dir.join("binary"), [0, 255]).unwrap();
        fs::write(dir.join("new\tfile"), "x\ny\n").unwrap();
        fs::write(dir.join("large"), "x\n".repeat(MAX_DIFF_BYTES)).unwrap();
        let (snapshot, files) =
            ShadowGitCheckpointer::finish_turn(path, "task-a", &before).unwrap();
        let counts = |p: &str| {
            let file = files.iter().find(|f| f.path == p).unwrap();
            (file.additions, file.deletions)
        };
        assert_eq!(counts("removed"), (Some(0), Some(2)));
        assert_eq!(counts("src/[*]"), (Some(1), Some(1)));
        assert_eq!(counts("new\tfile"), (Some(2), Some(0)));
        assert_eq!(counts("binary"), (None, None));
        let read = |p| ShadowGitCheckpointer::file_diff(path, "task-a", &snapshot, p);
        let before2 = ShadowGitCheckpointer::create_checkpoint(path, "task-a", 3)
            .unwrap()
            .unwrap();
        fs::write(dir.join("src/[*]"), "second\n").unwrap();
        let (second, _) = ShadowGitCheckpointer::finish_turn(path, "task-a", &before2).unwrap();
        assert_ne!(second, snapshot);
        let diff = read("src/[*]").unwrap();
        assert!(diff.contains("-base\n+first\n") && !diff.contains("second"));
        assert!(read("removed").unwrap().contains("-a\n-b\n"));
        assert!(read("large").unwrap_err().contains("256 KiB"));
        for denied in [
            "../outside",
            "/absolute",
            "src",
            ".",
            ":(glob)**",
            "missing",
        ] {
            assert!(read(denied).is_err());
        }
        assert!(ShadowGitCheckpointer::file_diff(path, "task-b", &snapshot, "removed").is_err());
        assert!(ShadowGitCheckpointer::file_diff(path, "task-a", "HEAD", "removed").is_err());
        ShadowGitCheckpointer::rollback_latest(path, "task-a").unwrap();
        assert!(ShadowGitCheckpointer::file_diff(path, "task-a", &second, "src/[*]").is_err());
        assert_eq!(read("src/[*]").unwrap(), diff);
    }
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
