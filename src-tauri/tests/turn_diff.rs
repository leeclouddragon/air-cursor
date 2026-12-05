use air_cursor_lib::storage::ShadowGitCheckpointer;
use std::{fs, process::Command};

#[test]
fn turn_diffs_remain_immutable_scoped_and_bounded() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    let path = dir.to_str().unwrap();
    assert!(Command::new("git")
        .current_dir(dir)
        .args(["init", "-q"])
        .status()
        .unwrap()
        .success());
    fs::write(dir.join("removed"), "a\nb\n").unwrap();
    fs::create_dir(dir.join("src")).unwrap();
    fs::write(dir.join("src/[*]"), "base\n").unwrap();
    fs::write(dir.join("swap"), "old file\n").unwrap();
    let before = ShadowGitCheckpointer::create_checkpoint(path, "task-a", 1)
        .unwrap()
        .unwrap();
    fs::remove_file(dir.join("removed")).unwrap();
    fs::remove_file(dir.join("swap")).unwrap();
    fs::create_dir(dir.join("swap")).unwrap();
    fs::write(dir.join("swap/child"), "separate patch\n").unwrap();
    fs::write(dir.join("src/[*]"), "first\n").unwrap();
    fs::write(dir.join("binary"), [0, 255]).unwrap();
    fs::write(dir.join("new\tfile"), "x\ny\n").unwrap();
    fs::write(dir.join("large"), "x\n".repeat(256 * 1024)).unwrap();
    let (snapshot, files) = ShadowGitCheckpointer::finish_turn(path, "task-a", &before).unwrap();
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
    let old_file = read("swap").unwrap();
    assert!(old_file.contains("-old file") && !old_file.contains("separate patch"));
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
