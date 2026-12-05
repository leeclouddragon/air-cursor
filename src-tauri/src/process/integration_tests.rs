use super::*;

#[tokio::test]
async fn two_codex_turns_reuse_pid_and_persist_approval_text_and_exact_log() {
    let tmp = tempfile::tempdir().unwrap();
    let db = StorageEngine::open(&tmp.path().join("state.sqlite3")).unwrap();
    let (tx, mut events) = mpsc::channel(128);
    let pool = SessionPool::new(tx, db.clone());
    let project = tmp.path().join("project");
    fs::create_dir(&project).unwrap();
    assert!(std::process::Command::new("git")
        .current_dir(&project)
        .args(["init", "-q"])
        .status()
        .unwrap()
        .success());
    let task = db
        .create_task(project.to_string_lossy().into_owned(), CliType::Codex, None)
        .unwrap();
    let mut cmd = Command::new("/bin/sh");
    cmd.args(["-c", r#"
set -eu
read -r init
echo '{"id":1,"result":{}}'
read -r initialized
read -r start
echo '{"id":2,"result":{"thread":{"id":"thread"}}}'
for turn in 1 2; do
    read -r prompt
    case "$prompt" in *turn/start*) ;; *) exit 1 ;; esac
    echo '{"id":3,"result":{"turn":{"id":"turn","status":"inProgress"}}}'
    echo '{"method":"item/reasoning/summaryTextDelta","params":{"threadId":"thread","itemId":"r","summaryIndex":0,"delta":"检查"}}'
    echo '{"method":"item/reasoning/textDelta","params":{"threadId":"thread","itemId":"r","delta":"not a public summary"}}'
    echo '{"method":"item/completed","params":{"threadId":"thread","item":{"type":"reasoning","id":"r","summary":["检查项目","核对结果"]}}}'
    echo '{"method":"item/agentMessage/delta","params":{"threadId":"thread","itemId":"m","delta":"中文"}}'
    echo '{"method":"item/commandExecution/requestApproval","id":71,"params":{"threadId":"thread","itemId":"t","command":"echo hi","reason":"test"}}'
    read -r approval
    echo "$turn" >> edited.txt
    case "$approval" in *accept*) ;; *) exit 2 ;; esac
    printf '%s\n' '{"method":"item/commandExecution/outputDelta","params":{"threadId":"thread","itemId":"t","delta":"one\ntwo\nthree\nfour\n"}}'
    printf '%s\n' '{"method":"item/completed","params":{"threadId":"thread","item":{"type":"commandExecution","id":"t","command":"echo hi","status":"completed","aggregatedOutput":"one\ntwo\nthree\nfour\n"}}}'
    echo '{"method":"item/completed","params":{"threadId":"thread","item":{"type":"agentMessage","id":"m","text":"中文"}}}'
    echo '{"method":"turn/completed","params":{"threadId":"thread","turn":{"id":"turn","status":"completed"}}}'
done
read -r _
"#]);
    let slot = pool.slot(&task.task_id);
    *slot.live.lock().await = Some(pool.spawn(task.clone(), &slot, cmd, None).await.unwrap());
    let pid = pool.active_cli_pids();
    for n in 1..=2 {
        pool.send_turn(&task.task_id, "test".into(), None)
            .await
            .unwrap();
        let mut thinking = String::new();
        let mut new_title = None;
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                match events.recv().await.unwrap().payload {
                    TaskStreamPayload::ThinkingDelta { delta, .. } => thinking.push_str(&delta),
                    TaskStreamPayload::TaskTitleChanged { title } => new_title = Some(title),
                    TaskStreamPayload::ApprovalRequired { approval, .. } => pool
                        .respond_approval(&task.task_id, &approval.approval_id, true)
                        .await
                        .unwrap(),
                    TaskStreamPayload::TaskStatusChanged {
                        status: TaskStatus::Idle,
                        ..
                    } => break,
                    TaskStreamPayload::Error { error, .. } => panic!("{error}"),
                    _ => {}
                }
            }
        })
        .await
        .unwrap();
        assert_eq!(pool.active_cli_pids(), pid);
        let page = db.get_messages(&task.task_id, None, 80).unwrap();
        assert_eq!(page.total_count, n * 2);
        let msg = page.items.last().unwrap();
        assert_eq!(msg.text, "中文");
        assert_eq!(thinking, "检查项目\n\n核对结果");
        assert_eq!(msg.thinking.as_deref(), Some(thinking.as_str()));
        assert_eq!(new_title.as_deref(), (n == 1).then_some("test"));
        assert_eq!(
            msg.approval.as_ref().unwrap().resolved,
            ApprovalResolution::Allowed
        );
        let summary = msg.turn_summary.as_ref().unwrap();
        let [file] = summary.changed_files.as_slice() else {
            panic!("unexpected diff")
        };
        assert_eq!(file.path, "edited.txt");
        assert_eq!((file.additions, file.deletions), (Some(1), Some(0)));
        let diff = ShadowGitCheckpointer::file_diff(
            &task.project_dir,
            &task.task_id,
            summary.snapshot_id.as_ref().unwrap(),
            &file.path,
        )
        .unwrap();
        assert!(diff.contains(&format!("+{n}\n")));
        let tool = &msg.tools.as_ref().unwrap()[0];
        assert_eq!(tool.status, ToolRunStatus::Done);
        assert_eq!(tool.tail_lines, ["two", "three", "four"]);
        assert_eq!(
            fs::read_to_string(tool.log_file_path.as_ref().unwrap()).unwrap(),
            "one\ntwo\nthree\nfour\n".repeat(n)
        );
    }
    pool.shutdown_all().await.unwrap();
}

#[tokio::test]
async fn claude_fragmented_ndjson_crosses_buffer_and_resolves_permission() {
    let tmp = tempfile::tempdir().unwrap();
    let db = StorageEngine::open(&tmp.path().join("state.sqlite3")).unwrap();
    let (tx, mut events) = mpsc::channel(32);
    let pool = SessionPool::new(tx, db.clone());
    let task = db
        .create_task(
            tmp.path().to_string_lossy().into_owned(),
            CliType::Claude,
            None,
        )
        .unwrap();
    let mut cmd = Command::new("/bin/sh");
    cmd.args(["-c",r#"
set -eu
read -r prompt
echo '{"type":"system","subtype":"init","session_id":"abc"}'
echo '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"ok"}}}'
echo '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"first"}}}'
echo '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"signature_delta","signature":"private"}}}'
echo '{"type":"assistant","message":{"content":[{"type":"redacted_thinking","data":"hidden"},{"type":"thinking","thinking":"first check"},{"type":"text","text":"ok"},{"type":"tool_use","id":"tool","name":"Bash"}]}}'
echo '{"type":"control_request","request_id":"p","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"echo hi"}}}'
read -r approval
case "$approval" in *deny*) ;; *) exit 1 ;; esac
printf '%s' '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"tool","is_error":true,"content":"'
head -c 70000 /dev/zero | tr '\000' x
printf '%s\n' '\nlast\nthree\nlines\n"}]}}'
echo '{"type":"result","is_error":false,"result":"ok"}'
read -r _
"#]);
    let slot = pool.slot(&task.task_id);
    *slot.live.lock().await = Some(pool.spawn(task.clone(), &slot, cmd, None).await.unwrap());
    pool.send_turn(&task.task_id, "test".into(), None)
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            match events.recv().await.unwrap().payload {
                TaskStreamPayload::ApprovalRequired { approval, .. } => pool
                    .respond_approval(&task.task_id, &approval.approval_id, false)
                    .await
                    .unwrap(),
                TaskStreamPayload::TurnCompleted { .. } => break,
                TaskStreamPayload::Error { error, .. } => panic!("{error}"),
                _ => {}
            }
        }
    })
    .await
    .unwrap();
    let mut page = db.get_messages(&task.task_id, None, 80).unwrap();
    let msg = page.items.pop().unwrap();
    assert_eq!(msg.text, "ok");
    assert_eq!(msg.thinking.as_deref(), Some("first check"));
    assert_eq!(msg.approval.unwrap().resolved, ApprovalResolution::Denied);
    let tool = msg.tools.unwrap().pop().unwrap();
    assert_eq!(tool.status, ToolRunStatus::Failed);
    assert_eq!(tool.tail_lines, ["last", "three", "lines"]);
    assert_eq!(
        fs::metadata(tool.log_file_path.unwrap()).unwrap().len(),
        70018
    );
    assert_eq!(
        db.session_id(&task.task_id).unwrap().as_deref(),
        Some("abc")
    );
    pool.shutdown_all().await.unwrap();
}

#[tokio::test]
async fn agy_permission_and_interrupt_reach_the_same_session() {
    let tmp = tempfile::tempdir().unwrap();
    let db = StorageEngine::open(&tmp.path().join("state.sqlite3")).unwrap();
    let (tx, mut events) = mpsc::channel(32);
    let pool = SessionPool::new(tx, db.clone());
    let task = db
        .create_task(
            tmp.path().to_string_lossy().into_owned(),
            CliType::Agy,
            None,
        )
        .unwrap();
    let slot = pool.slot(&task.task_id);
    let mut cmd = Command::new("/bin/sh");
    cmd.args(["-c",r#"
set -eu
read -r init
echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}'
read -r session
echo '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"a"}}'
read -r prompt
echo '{"jsonrpc":"2.0","method":"session/request_permission","id":"p","params":{"sessionId":"a","toolCall":{"toolCallId":"t","title":"test"},"options":[{"optionId":"once","kind":"allow_once"},{"optionId":"never","kind":"reject_once"}]}}'
read -r reply
case "$reply" in *once*) ;; *) exit 1 ;; esac
echo '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"a","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"started"}}}}'
read -r cancel
case "$cancel" in *session/cancel*) ;; *) exit 2 ;; esac
echo '{"jsonrpc":"2.0","id":3,"result":{"stopReason":"cancelled"}}'
read -r _
"#]);
    *slot.live.lock().await = Some(pool.spawn(task.clone(), &slot, cmd, None).await.unwrap());
    pool.send_turn(&task.task_id, "test".into(), None)
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            match events.recv().await.unwrap().payload {
                TaskStreamPayload::ApprovalRequired { approval, .. } => pool
                    .respond_approval(&task.task_id, &approval.approval_id, true)
                    .await
                    .unwrap(),
                TaskStreamPayload::TextDelta { delta, .. } if delta == "started" => {
                    pool.stop_turn(&task.task_id).await.unwrap()
                }
                TaskStreamPayload::TurnCompleted { .. } => break,
                TaskStreamPayload::Error { error, .. } => panic!("{error}"),
                _ => {}
            }
        }
    })
    .await
    .unwrap();
    let page = db.get_messages(&task.task_id, None, 80).unwrap();
    assert_eq!(page.items.last().unwrap().text, "started");
    assert_eq!(db.get_task(&task.task_id).unwrap().status, TaskStatus::Idle);
    pool.shutdown_all().await.unwrap();
}
