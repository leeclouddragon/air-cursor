//! Run with cargo run --manifest-path src-tauri/Cargo.toml --release --example history
use air_cursor_lib::cli_sessions::read_external_messages;
use std::{
    fs::File,
    io::{BufWriter, Write},
    time::Instant,
};

fn main() {
    let home = tempfile::tempdir().unwrap();
    let dir = home.path().join(".codex");
    std::fs::create_dir(&dir).unwrap();
    let log = dir.join("history.jsonl");
    let db = rusqlite::Connection::open(dir.join("state_1.sqlite")).unwrap();
    db.execute_batch("CREATE TABLE threads(id, title, first_user_message, cwd, updated_at_ms, updated_at, model, reasoning_effort, rollout_path);").unwrap();
    db.execute("INSERT INTO threads VALUES ('test','Example','','',1,0,NULL,NULL,?)", [log.to_str().unwrap()])
        .unwrap();
    let mut file = BufWriter::new(File::create(&log).unwrap());
    for i in 1..=2500 {
        for (kind, msg) in [
            ("user_message", "Review the next change."),
            ("agent_message", "The updated implementation passes the tests."),
        ] {
            writeln!(file, r#"{{"timestamp":"2026-12-01T12:00:00Z","type":"event_msg","payload":{{"type":"{kind}","message":"{msg} {i}"}}}}"#).unwrap();
        }
    }
    drop(file);
    std::env::set_var("HOME", home.path());
    let mut cursor = None;
    let mut samples = Vec::new();
    for page in 0..=50 {
        let start = Instant::now();
        let result = read_external_messages("ext:codex:test", cursor, 80).unwrap();
        let us = start.elapsed().as_secs_f64() * 1e6;
        let end = 5000 - page * 80;
        assert_eq!(result.total_count, 5000);
        assert_eq!(result.items.len(), 80);
        assert_eq!(result.next_cursor, Some(end - 79));
        for (index, row) in result.items.iter().enumerate() {
            assert_eq!(row.seq, end - 79 + index as u64);
        }
        cursor = result.next_cursor;
        if page == 0 {
            println!("First page: {us:.1} us");
        } else {
            samples.push(us);
        }
    }
    samples.sort_by(f64::total_cmp);
    println!("Next 50 pages: median {:.1} us, p95 {:.1} us", (samples[24] + samples[25]) / 2.0, samples[47]);
}
