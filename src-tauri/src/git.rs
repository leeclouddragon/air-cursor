//! Native Git workspace inspector (zero external crates; uses `git` CLI with strict path bounds).

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::process::Command;

use crate::protocol::{GitFileChange, GitRepoStatus};

const MAX_DIFF_BYTES: usize = 180 * 1024;
const MAX_FILES: usize = 200;

fn is_safe_rel_path(rel: &str) -> bool {
    let p = Path::new(rel);
    !rel.is_empty()
        && !p.is_absolute()
        && p.components()
            .all(|c| matches!(c, Component::Normal(_) | Component::CurDir))
}

fn resolve_repo_root(project_dir: &str) -> Option<PathBuf> {
    let dir = Path::new(project_dir.trim());
    if !dir.is_dir() {
        return None;
    }
    let out = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(["rev-parse", "--show-toplevel"])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let root = String::from_utf8_lossy(&out.stdout).trim().to_owned();
    (!root.is_empty()).then(|| PathBuf::from(root))
}

fn parse_numstat(raw: &str, out: &mut HashMap<String, (u64, u64)>) {
    for line in raw.lines() {
        let mut cols = line.splitn(3, '\t');
        let (Some(a), Some(d), Some(path)) = (cols.next(), cols.next(), cols.next()) else {
            continue;
        };
        let add = a.trim().parse::<u64>().unwrap_or(0);
        let del = d.trim().parse::<u64>().unwrap_or(0);
        let clean = path.trim().to_owned();
        if clean.is_empty() {
            continue;
        }
        let entry = out.entry(clean).or_insert((0, 0));
        entry.0 = entry.0.saturating_add(add);
        entry.1 = entry.1.saturating_add(del);
    }
}

pub fn inspect_repo(project_dir: &str) -> GitRepoStatus {
    let Some(root) = resolve_repo_root(project_dir) else {
        return GitRepoStatus::default();
    };
    let status_out = match Command::new("git")
        .arg("-C")
        .arg(&root)
        .args(["status", "--porcelain=v2", "--branch", "-uall"])
        .output()
    {
        Ok(o) if o.status.success() => String::from_utf8_lossy(&o.stdout).into_owned(),
        _ => return GitRepoStatus::default(),
    };

    let mut stats = HashMap::new();
    let head_diff = Command::new("git")
        .arg("-C")
        .arg(&root)
        .args(["diff", "--numstat", "HEAD"])
        .output()
        .ok();
    if let Some(o) = head_diff.filter(|o| o.status.success()) {
        parse_numstat(&String::from_utf8_lossy(&o.stdout), &mut stats);
    } else {
        for args in [vec!["diff", "--numstat"], vec!["diff", "--cached", "--numstat"]] {
            if let Ok(o) = Command::new("git").arg("-C").arg(&root).args(args).output() {
                if o.status.success() {
                    parse_numstat(&String::from_utf8_lossy(&o.stdout), &mut stats);
                }
            }
        }
    }

    let mut branch = String::from("HEAD");
    let mut ahead = 0u32;
    let mut behind = 0u32;
    let mut files = Vec::new();

    for line in status_out.lines() {
        if let Some(head) = line.strip_prefix("# branch.head ") {
            branch = head.trim().to_owned();
        } else if let Some(ab) = line.strip_prefix("# branch.ab ") {
            for part in ab.split_whitespace() {
                if let Some(n) = part.strip_prefix('+') {
                    ahead = n.parse().unwrap_or(0);
                } else if let Some(n) = part.strip_prefix('-') {
                    behind = n.parse().unwrap_or(0);
                }
            }
        } else if files.len() >= MAX_FILES {
            continue;
        } else if let Some(rest) = line.strip_prefix("1 ").or_else(|| line.strip_prefix("2 ")) {
            let parts: Vec<&str> = rest.splitn(if line.starts_with("2 ") { 9 } else { 8 }, ' ').collect();
            let xy = parts.first().copied().unwrap_or("..");
            let raw_path = parts.last().copied().unwrap_or("");
            let path = raw_path.split('\t').next().unwrap_or(raw_path).trim().to_owned();
            if path.is_empty() {
                continue;
            }
            let x = xy.as_bytes().first().copied().unwrap_or(b'.');
            let y = xy.as_bytes().get(1).copied().unwrap_or(b'.');
            let staged = x != b'.';
            let code = if y != b'.' { y } else { x } as char;
            let (additions, deletions) = stats
                .get(&path)
                .map(|(a, d)| (Some(*a), Some(*d)))
                .unwrap_or((None, None));
            files.push(GitFileChange {
                path,
                status: code.to_string(),
                staged,
                additions,
                deletions,
            });
        } else if let Some(rest) = line.strip_prefix("? ") {
            let path = rest.trim().to_owned();
            if !path.is_empty() {
                let line_count = std::fs::read_to_string(root.join(&path))
                    .ok()
                    .map(|s| s.lines().count() as u64);
                files.push(GitFileChange {
                    path,
                    status: "?".into(),
                    staged: false,
                    additions: line_count,
                    deletions: Some(0),
                });
            }
        }
    }

    GitRepoStatus {
        is_repo: true,
        branch,
        ahead,
        behind,
        files,
    }
}

pub fn read_file_diff(project_dir: &str, rel_path: &str) -> Result<String, String> {
    if !is_safe_rel_path(rel_path) {
        return Err("invalid relative file path".into());
    }
    let root = resolve_repo_root(project_dir).ok_or_else(|| "not a git repository".to_string())?;
    let diff = Command::new("git")
        .arg("-C")
        .arg(&root)
        .args(["diff", "HEAD", "--", rel_path])
        .output()
        .map_err(|e| e.to_string())?;

    let mut text = if diff.status.success() && !diff.stdout.is_empty() {
        String::from_utf8_lossy(&diff.stdout).into_owned()
    } else {
        // Fallback for staged-before-initial-commit or untracked files
        let cached = Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(["diff", "--cached", "--", rel_path])
            .output()
            .ok();
        if let Some(o) = cached.filter(|o| o.status.success() && !o.stdout.is_empty()) {
            String::from_utf8_lossy(&o.stdout).into_owned()
        } else {
            let full = root.join(rel_path);
            let raw = std::fs::read_to_string(&full)
                .map_err(|_| "binary or unreadable file".to_string())?;
            let mut synth = format!("--- /dev/null\n+++ b/{rel_path}\n@@ -0,0 +1,{} @@\n", raw.lines().count());
            for l in raw.lines().take(320) {
                synth.push('+');
                synth.push_str(l);
                synth.push('\n');
            }
            synth
        }
    };

    if text.len() > MAX_DIFF_BYTES {
        let mut end = MAX_DIFF_BYTES;
        while end > 0 && !text.is_char_boundary(end) {
            end -= 1;
        }
        text.truncate(end);
        text.push_str("\n\n... diff truncated ...");
    }
    Ok(text)
}

pub fn discard_file_change(project_dir: &str, rel_path: &str) -> Result<(), String> {
    if !is_safe_rel_path(rel_path) {
        return Err("invalid relative file path".into());
    }
    let root = resolve_repo_root(project_dir)
        .ok_or_else(|| "not a git repository".to_string())?
        .canonicalize()
        .map_err(|e| e.to_string())?;
    let target = root.join(rel_path);
    if target.exists() {
        let canon = target.canonicalize().map_err(|e| e.to_string())?;
        if !canon.starts_with(&root) {
            return Err("path escapes repository root".into());
        }
    }

    let tracked = Command::new("git")
        .arg("-C")
        .arg(&root)
        .args(["ls-files", "--error-unmatch", "--", rel_path])
        .output()
        .is_ok_and(|o| o.status.success());

    if tracked {
        let _ = Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(["reset", "HEAD", "--", rel_path])
            .output();
        let out = Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(["checkout", "--", rel_path])
            .output()
            .map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_owned());
        }
    } else if target.is_file() {
        std::fs::remove_file(&target).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn git_cmd(dir: &Path, args: &[&str]) {
        let out = Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .env("GIT_AUTHOR_NAME", "Test")
            .env("GIT_AUTHOR_EMAIL", "test@example.com")
            .env("GIT_COMMITTER_NAME", "Test")
            .env("GIT_COMMITTER_EMAIL", "test@example.com")
            .output()
            .expect("git invocation failed");
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
    }

    #[test]
    fn inspects_diff_and_discards_tracked_and_untracked_files() {
        let dir = std::env::temp_dir().join(format!(
            "aircursor-git-test-{}",
            crate::storage::now_ms()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        git_cmd(&dir, &["init", "-b", "main"]);
        std::fs::write(dir.join("hello.txt"), "line1\nline2\n").unwrap();
        git_cmd(&dir, &["add", "hello.txt"]);
        git_cmd(&dir, &["commit", "-m", "init"]);

        std::fs::write(dir.join("hello.txt"), "line1\nline2-edited\nline3\n").unwrap();
        std::fs::write(dir.join("new.md"), "# Plan\n- Step 1\n").unwrap();

        let status = inspect_repo(dir.to_str().unwrap());
        assert!(status.is_repo);
        assert_eq!(status.branch, "main");
        assert_eq!(status.files.len(), 2);

        let diff = read_file_diff(dir.to_str().unwrap(), "hello.txt").unwrap();
        assert!(diff.contains("-line2"));
        assert!(diff.contains("+line2-edited"));

        let new_diff = read_file_diff(dir.to_str().unwrap(), "new.md").unwrap();
        assert!(new_diff.contains("+# Plan"));

        assert!(read_file_diff(dir.to_str().unwrap(), "../escape").is_err());

        discard_file_change(dir.to_str().unwrap(), "hello.txt").unwrap();
        discard_file_change(dir.to_str().unwrap(), "new.md").unwrap();
        let after = inspect_repo(dir.to_str().unwrap());
        assert!(after.files.is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
