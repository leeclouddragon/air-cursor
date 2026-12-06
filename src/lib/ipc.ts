// 模块定位：前后端唯一通信桥。自动识别 Tauri 环境（走 60Hz 批量帧事件 `task:events_batch`），未启动 Rust 时回退本地离线模拟器。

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

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

export const ipc = {
  isTauri: isTauriRuntime(),

  async detectClis(): Promise<CliInfo[]> {
    if (isTauriRuntime()) return tauriInvoke<CliInfo[]>('detect_clis');
    return mockEngine.detectClis();
  },

  async listTasks(): Promise<TaskSummary[]> {
    if (isTauriRuntime()) return tauriInvoke<TaskSummary[]>('list_tasks');
    return mockEngine.listTasks();
  },

  async createTask(
    project_dir: string,
    cli_type: CliType,
    title?: string,
    config?: { model?: string | null; effort?: string | null; fast_mode?: boolean }
  ): Promise<TaskSummary> {
    if (isTauriRuntime()) {
      return tauriInvoke<TaskSummary>('create_task', {
        project_dir,
        cli_type,
        title: title ?? null,
        model: config?.model ?? null,
        effort: config?.effort ?? null,
        fast_mode: config?.fast_mode ?? false,
      });
    }
    return mockEngine.createTask(project_dir, cli_type, title, config);
  },

  async updateTaskConfig(
    task_id: string,
    config: { model?: string | null; effort?: string | null; fast_mode?: boolean }
  ): Promise<TaskSummary> {
    if (isTauriRuntime()) {
      return tauriInvoke<TaskSummary>('update_task_config', {
        task_id,
        model: config.model ?? null,
        effort: config.effort ?? null,
        fast_mode: config.fast_mode ?? false,
      });
    }
    return mockEngine.updateTaskConfig(task_id, config);
  },

  async renameTask(task_id: string, title: string): Promise<TaskSummary> {
    if (isTauriRuntime()) return tauriInvoke<TaskSummary>('rename_task', { task_id, title });
    return mockEngine.renameTask(task_id, title);
  },

  async getFileDiff(task_id: string, snapshot_id: string, file_path: string): Promise<string> {
    if (!isTauriRuntime()) throw new Error('查看本地 Git 差异需要桌面版');
    return tauriInvoke<string>('get_file_diff', { task_id, snapshot_id, file_path });
  },

  async openLocalPath(path: string): Promise<void> {
    if (!isTauriRuntime()) throw new Error('打开本地文件需要桌面版');
    return tauriInvoke<void>('open_local_path', { path });
  },

  async closeTask(task_id: string): Promise<void> {
    if (isTauriRuntime()) return tauriInvoke<void>('close_task', { task_id });
    return mockEngine.closeTask(task_id);
  },

  async getMessages(
    task_id: string,
    cursor: number | null = null,
    limit = 80
  ): Promise<MessagePage> {
    if (isTauriRuntime()) {
      return tauriInvoke<MessagePage>('get_messages', { task_id, cursor, limit });
    }
    return mockEngine.getMessages(task_id, cursor, limit);
  },

  async sendMessage(
    task_id: string,
    text: string,
    attachments?: string[]
  ): Promise<ChatItem> {
    if (isTauriRuntime()) {
      return tauriInvoke<ChatItem>('send_message', {
        task_id,
        text,
        attachments: attachments ?? null,
      });
    }
    return mockEngine.sendMessage(task_id, text, attachments);
  },

  async respondApproval(
    task_id: string,
    approval_id: string,
    allow: boolean
  ): Promise<void> {
    if (isTauriRuntime()) {
      return tauriInvoke<void>('respond_approval', { task_id, approval_id, allow });
    }
    return mockEngine.respondApproval(task_id, approval_id, allow);
  },

  async stopTask(task_id: string): Promise<void> {
    if (isTauriRuntime()) return tauriInvoke<void>('stop_task', { task_id });
    return mockEngine.stopTask(task_id);
  },

  async rollbackLastTurn(task_id: string): Promise<TaskSummary> {
    if (isTauriRuntime()) {
      return tauriInvoke<TaskSummary>('rollback_last_turn', { task_id });
    }
    return mockEngine.rollbackLastTurn(task_id);
  },

  async openExternalUrl(url: string): Promise<void> {
    if (isTauriRuntime()) {
      return tauriInvoke<void>('open_external_url', { url });
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  },

  async saveClipboardAttachment(
    file_name: string,
    bytes: Uint8Array
  ): Promise<string> {
    if (isTauriRuntime()) {
      return tauriInvoke<string>('save_clipboard_attachment', {
        file_name,
        bytes: Array.from(bytes),
      });
    }
    return `~/.air-cursor/attachments/${Date.now()}-${file_name || 'paste.png'}`;
  },

  async onFileDrop(handler: (paths: string[]) => void): Promise<() => void> {
    if (isTauriRuntime()) {
      const { listen } = await import('@tauri-apps/api/event');
      return listen<{ paths?: string[] }>('tauri://drag-drop', (e) => {
        if (e.payload?.paths && e.payload.paths.length > 0) {
          handler(e.payload.paths);
        }
      });
    }
    return () => {};
  },

  async getMetrics(): Promise<SystemMetrics> {
    if (isTauriRuntime()) return tauriInvoke<SystemMetrics>('get_metrics');
    return mockEngine.getMetrics();
  },

  async pickDirectory(): Promise<string | null> {
    if (isTauriRuntime()) return tauriInvoke<string | null>('pick_directory');
    return '~/Projects/demo-app';
  },

  async getDefaultDir(): Promise<string> {
    if (isTauriRuntime()) return tauriInvoke<string>('get_default_dir');
    return '';
  },

  async getDisplayRefreshRate(): Promise<number> {
    if (isTauriRuntime()) {
      try {
        return await tauriInvoke<number>('get_display_refresh_rate');
      } catch {
        return 60;
      }
    }
    return 120;
  },

  async setWindowTheme(theme: 'light' | 'dark'): Promise<void> {
    if (isTauriRuntime()) {
      try {
        await tauriInvoke<void>('set_window_theme', { theme });
      } catch {
        // ignore on non-macOS or early boot
      }
    }
  },

  async listWorkspaceRepos(): Promise<string[]> {
    if (isTauriRuntime()) return tauriInvoke<string[]>('list_workspace_repos');
    return [
      '~/Projects/landing-v2',
      '~/Projects/billing-tool',
      '~/Projects/air-cursor',
      '~/Projects/nemo-skills',
      '~/Projects/opencode',
    ];
  },

  // Supports both 60Hz frame-coalesced batches ("task:events_batch") and single events
  async onTaskEventsBatch(
    handler: (batch: TaskEventEnvelope[]) => void
  ): Promise<() => void> {
    if (isTauriRuntime()) {
      const { listen } = await import('@tauri-apps/api/event');
      const unlistenBatch = await listen<TaskEventEnvelope[]>(
        'task:events_batch',
        (e) => {
          if (e.payload.length > 0) handler(e.payload);
        }
      );
      const unlistenSingle = await listen<TaskEventEnvelope>(
        'task:event',
        (e) => handler([e.payload])
      );
      return () => {
        unlistenBatch();
        unlistenSingle();
      };
    }
    return mockEngine.subscribe((ev) => handler([ev]));
  },

  injectBenchmarkMessages(task_id: string, count = 2000): number {
    return mockEngine.injectStressMessages(task_id, count);
  },
};
