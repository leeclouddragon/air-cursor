/// <reference types="vite/client" />
// Thin frontend <-> Tauri IPC bridge (falls back to mockEngine in browser dev mode).
import type {
  ChatItem,
  CliInfo,
  CliType,
  ExecutionMode,
  LocalSkill,
  MessagePage,
  SystemMetrics,
  TaskEventEnvelope,
  TaskSummary,
  UsageOverview,
} from './types';

type MockEngine = typeof import('./mockEngine').mockEngine;

export const isTauriRuntime = () =>
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export const isImagePath = (path: string): boolean =>
  /\.(?:png|jpe?g|webp|gif)(?:[?#].*)?$/i.test(path.trim());

const imageCache = new Map<string, string>();
const imagePending = new Map<string, Promise<string | null>>();

export function loadImageDataUrl(path: string): Promise<string | null> {
  const key = path.trim();
  if (!key) return Promise.resolve(null);
  if (key.startsWith('data:image/')) return Promise.resolve(key);
  const cached = imageCache.get(key);
  if (cached) return Promise.resolve(cached);
  const inflight = imagePending.get(key);
  if (inflight) return inflight;
  const req = ipc
    .readLocalImageDataUrl(key)
    .then((url) => {
      if (url) {
        if (imageCache.size > 80) {
          const first = imageCache.keys().next().value;
          if (first) imageCache.delete(first);
        }
        imageCache.set(key, url);
      }
      return url || null;
    })
    .catch(() => null)
    .finally(() => imagePending.delete(key));
  imagePending.set(key, req);
  return req;
}

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke: tauriInvoke } = await import('@tauri-apps/api/core');
  return tauriInvoke<T>(cmd, args);
}

async function loadMock(): Promise<MockEngine | null> {
  if (!import.meta.env.DEV) return null;
  const mod = await import('./mockEngine');
  return mod.mockEngine;
}

async function call<T>(
  cmd: string,
  args: Record<string, unknown> | undefined,
  mock: (m: MockEngine) => T | Promise<T>
): Promise<T> {
  if (isTauriRuntime()) return invoke<T>(cmd, args);
  const m = await loadMock();
  if (m) return mock(m);
  throw new Error('Desktop runtime required');
}

export const ipc = {
  isTauri: isTauriRuntime(),

  detectClis: () => call<CliInfo[]>('detect_clis', undefined, (m) => m.detectClis()),
  listTasks: () => call<TaskSummary[]>('list_tasks', undefined, (m) => m.listTasks()),
  closeTask: (task_id: string) => call<void>('close_task', { task_id }, (m) => m.closeTask(task_id)),
  stopTask: (task_id: string) => call<void>('stop_task', { task_id }, (m) => m.stopTask(task_id)),
  getMetrics: () => call<SystemMetrics>('get_metrics', undefined, (m) => m.getMetrics()),
  getProviderUsage: (force = false) =>
    call<UsageOverview>('get_provider_usage', { force }, (m) => m.getProviderUsage()),
  pickDirectory: () => call<string | null>('pick_directory', undefined, () => '~/Projects/demo-app'),
  renameTask: (task_id: string, title: string) =>
    call<TaskSummary>('rename_task', { task_id, title }, (m) => m.renameTask(task_id, title)),
  getMessages: (task_id: string, cursor: number | null = null, limit = 80) =>
    call<MessagePage>('get_messages', { task_id, cursor, limit }, (m) =>
      m.getMessages(task_id, cursor, limit)
    ),
  sendMessage: (task_id: string, text: string, attachments?: string[]) =>
    call<ChatItem>(
      'send_message',
      { task_id, text, attachments: attachments ?? null },
      (m) => m.sendMessage(task_id, text, attachments)
    ),
  respondApproval: (task_id: string, approval_id: string, allow: boolean) =>
    call<void>('respond_approval', { task_id, approval_id, allow }, (m) =>
      m.respondApproval(task_id, approval_id, allow)
    ),
  createTask: (
    project_dir: string,
    cli_type: CliType,
    title?: string,
    config?: {
      model?: string | null;
      effort?: string | null;
      fast_mode?: boolean;
      execution_mode?: ExecutionMode;
    }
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
        execution_mode: config?.execution_mode ?? 'default',
      },
      (m) => m.createTask(project_dir, cli_type, title, config)
    ),
  updateTaskConfig: (
    task_id: string,
    config: {
      model?: string | null;
      effort?: string | null;
      fast_mode?: boolean;
      execution_mode?: ExecutionMode;
    }
  ) =>
    call<TaskSummary>(
      'update_task_config',
      {
        task_id,
        model: config.model ?? null,
        effort: config.effort ?? null,
        fast_mode: config.fast_mode ?? false,
        execution_mode: config.execution_mode ?? null,
      },
      (m) => m.updateTaskConfig(task_id, config)
    ),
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
  listProjectFiles: (project_dir: string, query = '') =>
    call<string[]>('list_project_files', { project_dir, query }, (m) =>
      m.listProjectFiles(project_dir, query)
    ),
  listLocalSkills: (project_dir?: string | null) =>
    call<LocalSkill[]>('list_local_skills', { project_dir: project_dir || null }, (m) =>
      m.listLocalSkills()
    ),
  readLocalImageDataUrl: (path: string) =>
    call<string>('read_local_image_data_url', { path }, (m) =>
      m.readLocalImageDataUrl(path)
    ),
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
    if (!isTauriRuntime()) {
      const m = await loadMock();
      return m ? m.subscribe((ev) => handler([ev])) : () => {};
    }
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
