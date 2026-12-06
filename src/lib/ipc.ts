// Thin frontend <-> Tauri IPC bridge (falls back to mockEngine in browser dev mode).
import type {
  ChatItem,
  CliInfo,
  CliType,
  MessagePage,
  SystemMetrics,
  TaskEventEnvelope,
  TaskSummary,
} from './types';
import { mockEngine } from './mockEngine';

export const isTauriRuntime = () =>
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke: tauriInvoke } = await import('@tauri-apps/api/core');
  return tauriInvoke<T>(cmd, args);
}

const call = <T>(cmd: string, args: Record<string, unknown> | undefined, mock: () => T | Promise<T>): Promise<T> =>
  isTauriRuntime() ? invoke<T>(cmd, args) : Promise.resolve(mock());

export const ipc = {
  isTauri: isTauriRuntime(),

  detectClis: () => call<CliInfo[]>('detect_clis', undefined, () => mockEngine.detectClis()),
  listTasks: () => call<TaskSummary[]>('list_tasks', undefined, () => mockEngine.listTasks()),
  closeTask: (task_id: string) => call<void>('close_task', { task_id }, () => mockEngine.closeTask(task_id)),
  stopTask: (task_id: string) => call<void>('stop_task', { task_id }, () => mockEngine.stopTask(task_id)),
  getMetrics: () => call<SystemMetrics>('get_metrics', undefined, () => mockEngine.getMetrics()),
  pickDirectory: () => call<string | null>('pick_directory', undefined, () => '~/Projects/demo-app'),
  renameTask: (task_id: string, title: string) =>
    call<TaskSummary>('rename_task', { task_id, title }, () => mockEngine.renameTask(task_id, title)),
  rollbackLastTurn: (task_id: string) =>
    call<TaskSummary>('rollback_last_turn', { task_id }, () => mockEngine.rollbackLastTurn(task_id)),
  getMessages: (task_id: string, cursor: number | null = null, limit = 80) =>
    call<MessagePage>('get_messages', { task_id, cursor, limit }, () =>
      mockEngine.getMessages(task_id, cursor, limit)
    ),
  sendMessage: (task_id: string, text: string, attachments?: string[]) =>
    call<ChatItem>(
      'send_message',
      { task_id, text, attachments: attachments ?? null },
      () => mockEngine.sendMessage(task_id, text, attachments)
    ),
  respondApproval: (task_id: string, approval_id: string, allow: boolean) =>
    call<void>('respond_approval', { task_id, approval_id, allow }, () =>
      mockEngine.respondApproval(task_id, approval_id, allow)
    ),
  createTask: (
    project_dir: string,
    cli_type: CliType,
    title?: string,
    config?: { model?: string | null; effort?: string | null; fast_mode?: boolean }
  ) =>
    call<TaskSummary>(
      'create_task',
      {
        project_dir,
        cli_type,
        title: title ?? null,
        model: config?.model ?? null,
        effort: config?.effort ?? null,
        fast_mode: config?.fast_mode ?? false,
      },
      () => mockEngine.createTask(project_dir, cli_type, title, config)
    ),
  updateTaskConfig: (
    task_id: string,
    config: { model?: string | null; effort?: string | null; fast_mode?: boolean }
  ) =>
    call<TaskSummary>(
      'update_task_config',
      {
        task_id,
        model: config.model ?? null,
        effort: config.effort ?? null,
        fast_mode: config.fast_mode ?? false,
      },
      () => mockEngine.updateTaskConfig(task_id, config)
    ),
  getFileDiff: (task_id: string, snapshot_id: string, file_path: string) =>
    call<string>('get_file_diff', { task_id, snapshot_id, file_path }, () => {
      throw new Error('Viewing local Git diffs requires the desktop app');
    }),
  openLocalPath: (path: string) =>
    call<void>('open_local_path', { path }, () => {
      throw new Error('Opening local paths requires the desktop app');
    }),
  openExternalUrl: (url: string) =>
    call<void>('open_external_url', { url }, () => {
      window.open(url, '_blank', 'noopener,noreferrer');
    }),
  saveClipboardAttachment: (file_name: string, bytes: Uint8Array) =>
    call<string>(
      'save_clipboard_attachment',
      { file_name, bytes: Array.from(bytes) },
      () => `~/.air-cursor/attachments/${Date.now()}-${file_name || 'paste.png'}`
    ),
  listWorkspaceRepos: () =>
    call<string[]>('list_workspace_repos', undefined, () => [
      '~/Projects/landing-v2',
      '~/Projects/billing-tool',
      '~/Projects/air-cursor',
      '~/Projects/nemo-skills',
      '~/Projects/opencode',
    ]),
  async getDisplayRefreshRate(): Promise<number> {
    if (!isTauriRuntime()) return 120;
    return invoke<number>('get_display_refresh_rate').catch(() => 60);
  },
  async setWindowTheme(theme: 'light' | 'dark'): Promise<void> {
    if (isTauriRuntime()) await invoke<void>('set_window_theme', { theme }).catch(() => {});
  },
  async onFileDrop(handler: (paths: string[]) => void): Promise<() => void> {
    if (!isTauriRuntime()) return () => {};
    const { listen } = await import('@tauri-apps/api/event');
    return listen<{ paths?: string[] }>('tauri://drag-drop', (e) => {
      if (e.payload?.paths?.length) handler(e.payload.paths);
    });
  },
  async onTaskEventsBatch(handler: (batch: TaskEventEnvelope[]) => void): Promise<() => void> {
    if (!isTauriRuntime()) return mockEngine.subscribe((ev) => handler([ev]));
    const { listen } = await import('@tauri-apps/api/event');
    const a = await listen<TaskEventEnvelope[]>('task:events_batch', (e) => {
      if (e.payload.length) handler(e.payload);
    });
    const b = await listen<TaskEventEnvelope>('task:event', (e) => handler([e.payload]));
    return () => {
      a();
      b();
    };
  },
};
