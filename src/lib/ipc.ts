/// <reference types="vite/client" />
// Thin frontend <-> Tauri IPC bridge (falls back to mockEngine in browser dev mode).
import { invoke } from '@tauri-apps/api/core';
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
  RuntimeInfo,
  SystemMetrics,
  TaskEventEnvelope,
  TaskSummary,
  UsageOverview,
} from './types';

export const isTauriRuntime = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
export const isImagePath = (path: string): boolean => /\.(?:png|jpe?g|webp|gif)(?:[?#].*)?$/i.test(path.trim());
const TAURI = isTauriRuntime();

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

// Completely tree-shaken out of production builds (`import.meta.env.DEV === false`).
async function runDevMock(cmd: string, a: Record<string, unknown> = {}): Promise<unknown> {
  const { mockEngine: m } = await import('./mockEngine');
  switch (cmd) {
    case 'detect_clis': return m.detectClis();
    case 'list_tasks': return m.listTasks();
    case 'close_task': return m.closeTask(a.task_id as string);
    case 'stop_task': return m.stopTask(a.task_id as string);
    case 'get_metrics': return m.getMetrics();
    case 'get_provider_usage': return m.getProviderUsage();
    case 'pick_directory': return '~/Projects/demo-app';
    case 'rename_task': return m.renameTask(a.task_id as string, a.title as string);
    case 'get_messages': return m.getMessages(a.task_id as string, a.cursor as number | null, a.limit as number);
    case 'send_message': return m.sendMessage(a.task_id as string, a.text as string, (a.attachments as string[] | null) ?? undefined);
    case 'respond_approval': return m.respondApproval(a.task_id as string, a.approval_id as string, a.allow as boolean);
    case 'create_task':
      return m.createTask(a.project_dir as string, a.cli_type as CliType, (a.title as string | null) ?? undefined, {
        model: a.model as string | null,
        effort: a.effort as string | null,
        fast_mode: a.fast_mode as boolean,
        execution_mode: a.execution_mode as ExecutionMode,
      });
    case 'update_task_config':
      return m.updateTaskConfig(a.task_id as string, {
        model: a.model as string | null,
        effort: a.effort as string | null,
        fast_mode: a.fast_mode as boolean,
        execution_mode: (a.execution_mode as ExecutionMode | null) ?? undefined,
      });
    case 'open_local_path': throw new Error('Opening local paths requires the desktop app');
    case 'open_external_url': window.open(a.url as string, '_blank', 'noopener,noreferrer'); return;
    case 'get_runtime_info': return { channel: 'dev', data_dir: '~/.air-cursor-dev', version: '0.1.0' };
    case 'save_clipboard_attachment': return `~/.air-cursor-dev/attachments/${Date.now()}-${(a.file_name as string) || 'paste.png'}`;
    case 'list_workspace_repos': return ['~/Projects/landing-v2', '~/Projects/billing-tool', '~/Projects/air-cursor', '~/Projects/nemo-skills', '~/Projects/opencode'];
    case 'list_project_files': return m.listProjectFiles(a.project_dir as string, a.query as string);
    case 'list_local_skills': return m.listLocalSkills();
    case 'read_local_image_data_url': return m.readLocalImageDataUrl(a.path as string);
    case 'read_local_text_file': return m.readLocalTextFile(a.path as string);
    case 'get_git_status': return m.getGitStatus(a.project_dir as string);
    case 'get_git_diff': return m.getGitDiff(a.project_dir as string, a.rel_path as string);
    case 'git_discard_file': return m.gitDiscardFile(a.project_dir as string, a.rel_path as string);
    case 'list_customizations': return m.listCustomizations();
    case 'list_automations': return m.listAutomations();
    case 'save_automation': return m.saveAutomation(a.job as AutomationJob);
    case 'delete_automation': return m.deleteAutomation(a.id as string);
    case 'run_automation_now': return m.runAutomationNow(a.id as string);
    case 'send_desktop_notification': return;
    default: throw new Error(`Unknown dev mock command: ${cmd}`);
  }
}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (TAURI) return invoke<T>(cmd, args);
  if (import.meta.env.DEV) return runDevMock(cmd, args) as Promise<T>;
  throw new Error('Desktop runtime required');
}

export const ipc = {
  isTauri: TAURI,

  detectClis: () => call<CliInfo[]>('detect_clis'),
  listTasks: () => call<TaskSummary[]>('list_tasks'),
  closeTask: (task_id: string) => call<void>('close_task', { task_id }),
  stopTask: (task_id: string) => call<void>('stop_task', { task_id }),
  getMetrics: () => call<SystemMetrics>('get_metrics'),
  getProviderUsage: (force = false) => call<UsageOverview>('get_provider_usage', { force }),
  pickDirectory: () => call<string | null>('pick_directory'),
  renameTask: (task_id: string, title: string) => call<TaskSummary>('rename_task', { task_id, title }),
  getMessages: (task_id: string, cursor: number | null = null, limit = 80) =>
    call<MessagePage>('get_messages', { task_id, cursor, limit }),
  sendMessage: (task_id: string, text: string, attachments?: string[]) =>
    call<ChatItem>('send_message', { task_id, text, attachments: attachments ?? null }),
  respondApproval: (task_id: string, approval_id: string, allow: boolean) =>
    call<void>('respond_approval', { task_id, approval_id, allow }),
  createTask: (
    project_dir: string,
    cli_type: CliType,
    title?: string,
    config?: { model?: string | null; effort?: string | null; fast_mode?: boolean; execution_mode?: ExecutionMode }
  ) =>
    call<TaskSummary>('create_task', {
      project_dir,
      cli_type,
      title: title ?? null,
      model: config?.model ?? null,
      effort: config?.effort ?? null,
      fast_mode: config?.fast_mode ?? false,
      execution_mode: config?.execution_mode ?? 'default',
    }),
  updateTaskConfig: (
    task_id: string,
    config: { model?: string | null; effort?: string | null; fast_mode?: boolean; execution_mode?: ExecutionMode }
  ) =>
    call<TaskSummary>('update_task_config', {
      task_id,
      model: config.model ?? null,
      effort: config.effort ?? null,
      fast_mode: config.fast_mode ?? false,
      execution_mode: config.execution_mode ?? null,
    }),
  openLocalPath: (path: string) => call<void>('open_local_path', { path }),
  openExternalUrl: (url: string) => call<void>('open_external_url', { url }),
  getRuntimeInfo: () => call<RuntimeInfo>('get_runtime_info'),
  saveClipboardAttachment: (file_name: string, bytes: Uint8Array) =>
    call<string>('save_clipboard_attachment', { file_name, bytes: Array.from(bytes) }),
  listWorkspaceRepos: () => call<string[]>('list_workspace_repos'),
  listProjectFiles: (project_dir: string, query = '') =>
    call<string[]>('list_project_files', { project_dir, query }),
  listLocalSkills: (project_dir?: string | null) =>
    call<LocalSkill[]>('list_local_skills', { project_dir: project_dir || null }),
  readLocalImageDataUrl: (path: string) => call<string>('read_local_image_data_url', { path }),
  readLocalTextFile: (path: string, max_bytes?: number) =>
    call<string>('read_local_text_file', { path, max_bytes: max_bytes ?? null }),
  getGitStatus: (project_dir: string) => call<GitRepoStatus>('get_git_status', { project_dir }),
  getGitDiff: (project_dir: string, rel_path: string) => call<string>('get_git_diff', { project_dir, rel_path }),
  gitDiscardFile: (project_dir: string, rel_path: string) => call<void>('git_discard_file', { project_dir, rel_path }),
  listCustomizations: (project_dir?: string | null) =>
    call<CustomizationItem[]>('list_customizations', { project_dir: project_dir || null }),
  listAutomations: () => call<AutomationJob[]>('list_automations'),
  saveAutomation: (job: AutomationJob) => call<AutomationJob>('save_automation', { job }),
  deleteAutomation: (id: string) => call<void>('delete_automation', { id }),
  runAutomationNow: (id: string) => call<TaskSummary>('run_automation_now', { id }),
  sendDesktopNotification: (title: string, body: string) =>
    call<void>('send_desktop_notification', { title, body }),
  async onAutomationRan(handler: (task: TaskSummary) => void): Promise<() => void> {
    return TAURI ? listen<TaskSummary>('automation:ran', (e) => handler(e.payload)) : () => {};
  },
  getDisplayRefreshRate: (): Promise<number> =>
    TAURI ? invoke<number>('get_display_refresh_rate').catch(() => 60) : Promise.resolve(120),
  async setWindowTheme(theme: 'light' | 'dark'): Promise<void> {
    if (TAURI) await invoke<void>('set_window_theme', { theme }).catch(() => {});
  },
  async onFileDrop(handler: (paths: string[]) => void): Promise<() => void> {
    return TAURI ? listen<{ paths?: string[] }>('tauri://drag-drop', (e) => e.payload?.paths?.length && handler(e.payload.paths)) : () => {};
  },
  async onTaskEventsBatch(handler: (batch: TaskEventEnvelope[]) => void): Promise<() => void> {
    if (!TAURI) {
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
