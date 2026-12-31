//! 模块定位：应用总入口与运行时预算控制。
//! 锁死 Tokio 仅开 2 个工作线程（省掉默认十几个空闲线程栈开销），组装存储、进程池与 60Hz 流合并器，并在退出时统一清理所有 CLI 进程组。

pub mod cli_sessions;
pub mod commands;
pub mod git;
pub mod macos_motion;
pub mod process;
pub mod protocol;
pub mod storage;
pub mod stream;
pub mod telemetry;

use tauri::{Emitter, Manager, RunEvent};
use tokio::sync::mpsc;

use crate::commands::AppState;
use crate::process::SessionPool;
use crate::storage::StorageEngine;
use crate::stream::{
    frame_interval_for_hz, spawn_frame_coalescer_with_interval, STREAM_CHANNEL_CAPACITY,
};

pub fn run() {
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .thread_name("aircursor-io")
        .enable_all()
        .build()
        .expect("failed to build capped Tokio runtime");
    tauri::async_runtime::set(runtime.handle().clone());

    let app = tauri::Builder::default()
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                macos_motion::configure_native_window(&window);
                if storage::is_dev_channel() {
                    let _ = window.set_title("AirCursor Dev");
                }
            }

            let refresh_hz = macos_motion::display_max_fps();
            let frame_interval = frame_interval_for_hz(refresh_hz);

            let (tx, rx) = mpsc::channel(STREAM_CHANNEL_CAPACITY);
            let handle = app.handle().clone();

            spawn_frame_coalescer_with_interval(rx, frame_interval, move |batch| {
                let _ = handle.emit("task:events_batch", batch);
            });

            let storage = StorageEngine::open_default()?;
            let sessions = SessionPool::new(tx, storage.clone());
            app.manage(AppState { storage, sessions });
            // Lightweight recurring automation scheduler (30s poll, zero busy loops).
            {
                let sched_handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let mut tick = tokio::time::interval(std::time::Duration::from_secs(30));
                    tick.tick().await;
                    loop {
                        tick.tick().await;
                        let state = sched_handle.state::<AppState>();
                        let Ok(jobs) = state.storage.list_automations() else { continue };
                        let now = crate::storage::now_ms();
                        for job in jobs {
                            if !job.enabled || job.prompt.trim().is_empty() {
                                continue;
                            }
                            let due_ms = (job.interval_minutes.max(1) as u64).saturating_mul(60_000);
                            let last = job.last_run_at.unwrap_or(job.created_at);
                            if now.saturating_sub(last) >= due_ms {
                                if let Ok(task) = commands::execute_automation_job(
                                    &state.storage,
                                    &state.sessions,
                                    &job,
                                )
                                .await
                                {
                                    let _ = sched_handle.emit("automation:ran", task);
                                }
                            }
                        }
                    }
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::detect_clis,
            commands::list_tasks,
            commands::create_task,
            commands::update_task_config,
            commands::close_task,
            commands::rename_task,
            commands::open_local_path,
            commands::get_messages,
            commands::send_message,
            commands::respond_approval,
            commands::stop_task,
            commands::open_external_url,
            commands::get_runtime_info,
            commands::save_clipboard_attachment,
            commands::get_metrics,
            commands::get_provider_usage,
            commands::pick_directory,
            commands::get_display_refresh_rate,
            commands::set_window_theme,
            commands::list_workspace_repos,
            commands::list_project_files,
            commands::list_local_skills,
            commands::read_local_image_data_url,
            commands::read_local_text_file,
            commands::get_git_status,
            commands::get_git_diff,
            commands::git_discard_file,
            commands::list_customizations,
            commands::list_automations,
            commands::save_automation,
            commands::delete_automation,
            commands::run_automation_now,
            commands::send_desktop_notification,
        ])
        .build(tauri::generate_context!())
        .expect("error while building AirCursor Tauri application");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            let state = app_handle.state::<AppState>();
            if let Err(e) = tauri::async_runtime::block_on(state.sessions.shutdown_all()) {
                eprintln!("CLI shutdown failed: {e}");
            }
        }
    });
}
