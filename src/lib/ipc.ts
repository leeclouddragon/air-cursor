/// <reference types="vite/client" />
// Thin frontend <-> Tauri IPC bridge (falls back to mockEngine in browser dev mode).
import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type {
  AutomationJob,
  ChatItem,
  CliInfo,
  CliType,
  CustomizationItem,
  ExecutionMode,
  GitRepoStatus,
  LocalSkill,
  MessagePage,
  SystemMetrics,
  TaskEventEnvelope,
  TaskSummary,
  UsageOverview,
} from './types';

type MockEngine = typeof import('./mockEngine').mockEngine;

export const isTauriRuntime = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
export const isImagePath = (path: string): boolean => /\.(?:png|jpe?g|webp|gif)(?:[?#].*)?$/i.test(path.trim());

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

async function call<T>(
  cmd: string,
  args?: Record<string, unknown>,
  devMock?: (m: MockEngine) => T | Promise<T>
): Promise<T> {
  if (isTauriRuntime()) return tauriInvoke<T>(cmd, args);
  if (import.meta.env.DEV && devMock) {
    const { mockEngine } = await import('./mockEngine');
    return devMock(mockEngine);
  }
  throw new Error('Desktop runtime required');
}

const dev = <T>(fn: (m: MockEngine) => T | Promise<T>) => (import.meta.env.DEV ? fn : undefined);

export const ipc = {
  isTauri: isTauriRuntime(),

  detectClis: () => call<CliInfo[]>('detect_clis', undefined, dev((m) => m.detectClis())),
  listTasks: () => call<TaskSummary[]>('list_tasks', undefined, dev((m) => m.listTasks())),
  closeTask: (task_id: string) => call<void>('close_task', { task_id }, dev((m) => m.closeTask(task_id))),
  stopTask: (task_id: string) => call<void>('stop_task', { task_id }, dev((m) => m.stopTask(task_id))),
  getMetrics: () => call<SystemMetrics>('get_metrics', undefined, dev((m) => m.getMetrics())),
  getProviderUsage: (force = false) => call<UsageOverview>('get_provider_usage', { force }, dev((m) => m.getProviderUsage())),
  pickDirectory: () => call<string | null>('pick_directory', undefined, dev(() => '~/Projects/demo-app')),
  renameTask: (task_id: string, title: string) =>
    call<TaskSummary>('rename_task', { task_id, title }, dev((m) => m.renameTask(task_id, title))),
  getMessages: (task_id: string, cursor: number | null = null, limit = 80) =>
    call<MessagePage>('get_messages', { task_id, cursor, limit }, dev((m) => m.getMessages(task_id, cursor, limit))),
  sendMessage: (task_id: string, text: string, attachments?: string[]) =>
    call<ChatItem>('send_message', { task_id, text, attachments: attachments ?? null }, dev((m) => m.sendMessage(task_id, text, attachments))),
  respondApproval: (task_id: string, approval_id: string, allow: boolean) =>
    call<void>('respond_approval', { task_id, approval_id, allow }, dev((m) => m.respondApproval(task_id, approval_id, allow))),
  createTask: (
    project_dir: string,
    cli_type: CliType,
    title?: string,
    config?: { model?: string | null; effort?: string | null; fast_mode?: boolean; execution_mode?: ExecutionMode }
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
      dev((m) => m.createTask(project_dir, cli_type, title, config))
    ),
  updateTaskConfig: (
    task_id: string,
    config: { model?: string | null; effort?: string | null; fast_mode?: boolean; execution_mode?: ExecutionMode }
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
      dev((m) => m.updateTaskConfig(task_id, config))
    ),
  openLocalPath: (path: string) =>
    call<void>('open_local_path', { path }, dev(() => { throw new Error('Opening local paths requires the desktop app'); })),
  openExternalUrl: (url: string) =>
    call<void>('open_external_url', { url }, dev(() => { window.open(url, '_blank', 'noopener,noreferrer'); })),
  saveClipboardAttachment: (file_name: string, bytes: Uint8Array) =>
    call<string>(
      'save_clipboard_attachment',
      { file_name, bytes: Array.from(bytes) },
      dev(() => `~/.air-cursor/attachments/${Date.now()}-${file_name || 'paste.png'}`)
    ),
  listWorkspaceRepos: () =>
    call<string[]>(
      'list_workspace_repos',
      undefined,
      dev(() => ['~/Projects/landing-v2', '~/Projects/billing-tool', '~/Projects/air-cursor', '~/Projects/nemo-skills', '~/Projects/opencode'])
    ),
  listProjectFiles: (project_dir: string, query = '') =>
    call<string[]>('list_project_files', { project_dir, query }, dev((m) => m.listProjectFiles(project_dir, query))),
  listLocalSkills: (project_dir?: string | null) =>
    call<LocalSkill[]>('list_local_skills', { project_dir: project_dir || null }, dev((m) => m.listLocalSkills())),
  readLocalImageDataUrl: (path: string) =>
    call<string>('read_local_image_data_url', { path }, dev((m) => m.readLocalImageDataUrl(path))),
  readLocalTextFile: (path: string, max_bytes?: number) =>
    call<string>('read_local_text_file', { path, max_bytes: max_bytes ?? null }, dev((m) => m.readLocalTextFile(path))),
  getGitStatus: (project_dir: string) =>
    call<GitRepoStatus>('get_git_status', { project_dir }, dev((m) => m.getGitStatus(project_dir))),
  getGitDiff: (project_dir: string, rel_path: string) =>
    call<string>('get_git_diff', { project_dir, rel_path }, dev((m) => m.getGitDiff(project_dir, rel_path))),
  gitDiscardFile: (project_dir: string, rel_path: string) =>
    call<void>('git_discard_file', { project_dir, rel_path }, dev((m) => m.gitDiscardFile(project_dir, rel_path))),
  listCustomizations: (project_dir?: string | null) =>
    call<CustomizationItem[]>('list_customizations', { project_dir: project_dir || null }, dev((m) => m.listCustomizations())),
  listAutomations: () => call<AutomationJob[]>('list_automations', undefined, dev((m) => m.listAutomations())),
  saveAutomation: (job: AutomationJob) => call<AutomationJob>('save_automation', { job }, dev((m) => m.saveAutomation(job))),
  deleteAutomation: (id: string) => call<void>('delete_automation', { id }, dev((m) => m.deleteAutomation(id))),
  runAutomationNow: (id: string) => call<TaskSummary>('run_automation_now', { id }, dev((m) => m.runAutomationNow(id))),
  sendDesktopNotification: (title: string, body: string) =>
    call<void>('send_desktop_notification', { title, body }, dev(() => {})),
  async onAutomationRan(handler: (task: TaskSummary) => void): Promise<() => void> {
    if (!isTauriRuntime()) return () => {};
    return listen<TaskSummary>('automation:ran', (e) => handler(e.payload));
  },
  getDisplayRefreshRate: (): Promise<number> =>
    isTauriRuntime() ? tauriInvoke<number>('get_display_refresh_rate').catch(() => 60) : Promise.resolve(120),
  async setWindowTheme(theme: 'light' | 'dark'): Promise<void> {
    if (isTauriRuntime()) await tauriInvoke<void>('set_window_theme', { theme }).catch(() => {});
  },
  async onFileDrop(handler: (paths: string[]) => void): Promise<() => void> {
    if (!isTauriRuntime()) return () => {};
    return listen<{ paths?: string[] }>('tauri://drag-drop', (e) => {
      if (e.payload?.paths?.length) handler(e.payload.paths);
    });
  },
  async onTaskEventsBatch(handler: (batch: TaskEventEnvelope[]) => void): Promise<() => void> {
    if (!isTauriRuntime()) {
      if (!import.meta.env.DEV) return () => {};
      const { mockEngine } = await import('./mockEngine');
      return mockEngine.subscribe((ev) => handler([ev]));
    }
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
