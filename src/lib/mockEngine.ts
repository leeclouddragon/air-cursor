import type {
  ChatItem,
  CliInfo,
  CliType,
  MessagePage,
  SystemMetrics,
  TaskEventEnvelope,
  TaskSummary,
} from './types';

type Listener = (ev: TaskEventEnvelope) => void;

const CLI_CATALOG: CliInfo[] = [
  {
    cli_type: 'codex',
    label: 'Codex CLI',
    binary_path: '/Users/liyunlong/.local/bin/codex',
    version: '0.172.0',
    available: true,
    baseline_cli_mb: 40.4,
    default_model: 'gpt-6.2-astra',
    default_effort: 'xhigh',
    supports_fast: true,
    models: [
      { id: 'gpt-6.2-astra', label: 'GPT-6.2-Astra', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], default_effort: 'xhigh' },
      { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], default_effort: 'high' },
      { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], default_effort: 'high' },
      { id: 'gpt-6.1-sol', label: 'GPT-6.1-Sol', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], default_effort: 'medium' },
      { id: 'gpt-6-astra', label: 'GPT-6-Astra', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], default_effort: 'medium' },
    ],
  },
  {
    cli_type: 'agy',
    label: 'Agy CLI',
    binary_path: '/Users/liyunlong/.local/bin/agy',
    version: '1.5.25',
    available: true,
    baseline_cli_mb: 76.0,
    default_model: 'gemini-4-neon',
    default_effort: 'high',
    supports_fast: false,
    models: [
      { id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high', 'xhigh'], default_effort: 'high' },
      { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', efforts: ['low', 'medium', 'high'], default_effort: 'high' },
      { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', efforts: ['low', 'medium', 'high', 'xhigh'], default_effort: 'high' },
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', efforts: ['low', 'medium', 'high'], default_effort: 'high' },
      { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', efforts: ['low', 'medium', 'high'], default_effort: 'high' },
    ],
  },
  {
    cli_type: 'claude',
    label: 'Claude Code',
    binary_path: '/Users/liyunlong/.local/bin/claude',
    version: '2.1.314',
    available: true,
    baseline_cli_mb: 103.0,
    default_model: 'opus',
    default_effort: 'high',
    supports_fast: false,
    models: [
      { id: 'opus', label: 'Claude Opus', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], default_effort: 'high' },
      { id: 'sonnet', label: 'Claude Sonnet', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], default_effort: 'high' },
      { id: 'haiku', label: 'Claude Haiku', efforts: ['low', 'medium', 'high'], default_effort: 'medium' },
    ],
  },
  {
    cli_type: 'grok_build',
    label: 'Grok Build CLI',
    binary_path: null,
    version: null,
    available: false,
    baseline_cli_mb: 120.0,
    models: [],
    supports_fast: false,
  },
];

const listeners = new Set<Listener>();
let globalSeq = 100;

const unnamedTasks = new Set<string>();
const tasks = new Map<string, TaskSummary>();
const messages = new Map<string, ChatItem[]>();
const snapshots = new Map<string, ChatItem[][]>();
const activeTimers = new Map<string, number[]>();

// Seed realistic initial tasks
function seed() {
  const now = Date.now();
  const t1: TaskSummary = {
    task_id: 'task-1',
    title: 'Align pricing cards & grid',
    project_dir: '~/Projects/landing-v2',
    cli_type: 'codex',
    status: 'idle',
    updated_at: now - 120_000,
    can_rollback: true,
    preview_url: 'http://localhost:5173',
    last_summary: 'Aligned 3-column pricing grid spacing and fixed mobile button wrapping.',
    model: 'gpt-6.2-astra',
    effort: 'xhigh',
    fast_mode: false,
  };
  const t2: TaskSummary = {
    task_id: 'task-2',
    title: 'Fix UTF-8 BOM on CSV export',
    project_dir: '~/Projects/billing-tool',
    cli_type: 'claude',
    status: 'waiting_approval',
    updated_at: now - 30_000,
    can_rollback: true,
    preview_url: null,
    last_summary: 'Added UTF-8 BOM prefix; waiting for permission to run export tests.',
    model: 'opus',
    effort: 'high',
    fast_mode: false,
  };

  const t3: TaskSummary = {
    task_id: 'task-3',
    title: 'Hero icon spacing & contrast',
    project_dir: '~/Projects/landing-v2',
    cli_type: 'agy',
    status: 'running',
    updated_at: now - 12_000,
    can_rollback: false,
    preview_url: null,
    last_summary: 'Checking hero SVG dimensions and dark-mode contrast tokens.',
    model: 'gemini-4-neon',
    effort: 'high',
    fast_mode: false,
  };

  tasks.set(t1.task_id, t1);
  tasks.set(t2.task_id, t2);
  tasks.set(t3.task_id, t3);

  messages.set('task-1', [
    {
      id: 'm-1',
      seq: 1,
      role: 'user',
      text: 'Make the pricing table 3 equal-width columns on desktop, stack vertically on mobile, and update the primary button accent to deep blue.',
      created_at: now - 180_000,
    },
    {
      id: 'm-2',
      seq: 2,
      role: 'assistant',
      text: `Updated the pricing grid layout and primary button tokens:

### Changes Applied
- [x] Equal-width 3-column grid, auto-stacking below \`768px\`
  - Standardized card padding to \`16px\`
- [x] Updated primary CTA color to deep blue (*Light & Dark* themes)

| File | Summary | Duration |
| :--- | :--- | ---: |
| \`PricingGrid.svelte\` | 3-column responsive grid + mobile breakpoint | 180ms |
| \`tokens.css\` | Updated \`--accent\` primary palette | 160ms |

\`\`\`ts
// Responsive 3-column grid helper
export function getColumns(width: number): number {
  return width < 768 ? 1 : 3;
}
\`\`\`

> Inspect [PricingGrid.svelte](/Users/demo/Projects/landing-v2/src/components/PricingGrid.svelte:42) or open [http://localhost:5173](http://localhost:5173) to verify the live page.`,
      tools: [
        {
          tool_id: 'tool-0',
          action_label: 'Read src/components/PricingGrid.svelte',
          status: 'done',
          tail_lines: ['148 lines read'],
          log_file_path: '~/.air-cursor/logs/task-1/tool-0.log',
        },
        {
          tool_id: 'tool-1',
          action_label: 'Edit src/components/PricingGrid.svelte, src/styles/tokens.css',
          status: 'done',
          tail_lines: [
            'Updated src/components/PricingGrid.svelte (+22 -9)',
            'Updated src/styles/tokens.css (+6 -2)',
          ],
          log_file_path: '~/.air-cursor/logs/task-1/tool-1.log',
        },
        {
          tool_id: 'tool-2',
          action_label: '$ bun run build',
          status: 'done',
          tail_lines: ['vite build passed in 340ms (0 warnings)'],
          log_file_path: '~/.air-cursor/logs/task-1/tool-2.log',
        },
      ],
      turn_summary: {
        changed_files: ['src/components/PricingGrid.svelte', 'src/styles/tokens.css'].map((path) => ({ path, additions: 28, deletions: 11 })),
        plain_summary: 'Switched pricing tiers to an equal 3-column grid with mobile stacking and deep-blue primary buttons.',
        snapshot_id: 'snap-01',
        preview_url: 'http://localhost:5173',
      },
      created_at: now - 120_000,
    },
  ]);

  messages.set('task-2', [
    {
      id: 'm-10',
      seq: 1,
      role: 'user',
      text: 'Exported CSV files show garbled non-ASCII text in Excel. Please fix the encoding.',
      created_at: now - 60_000,
    },
    {
      id: 'm-11',
      seq: 2,
      role: 'assistant',
      text: 'Found the cause: the CSV stream was missing a UTF-8 BOM header, so Excel fell back to the legacy system encoding. I added the BOM prefix and want to run the export test to verify:',
      tools: [
        {
          tool_id: 'tool-10',
          action_label: 'Edited src/exportCsv.ts',
          status: 'done',
          tail_lines: ['Added \\uFEFF BOM prefix to CSV stream writer'],
          log_file_path: '~/.air-cursor/logs/task-2/tool-10.log',
        },
      ],
      approval: {
        approval_id: 'app-99',
        command: 'bun test tests/export_csv.test.ts',
        reason: 'Run local export test to verify UTF-8 BOM encoding in generated CSV',
        resolved: 'pending',
      },
      created_at: now - 30_000,
    },
  ]);

  messages.set('task-3', [
    {
      id: 'm-31',
      seq: 1,
      role: 'user',
      text: 'Align the hero brand icon with the subtitle and verify contrast in dark mode.',
      created_at: now - 25_000,
    },
    {
      id: 'm-32',
      seq: 2,
      role: 'assistant',
      text: 'Inspecting SVG dimensions and contrast variables in `Hero.svelte` now.',
      created_at: now - 12_000,
    },
  ]);
}

seed();

function emit(task_id: string, payload: TaskEventEnvelope['payload']) {
  const ev: TaskEventEnvelope = {
    task_id,
    seq: ++globalSeq,
    timestamp: Date.now(),
    payload,
  };
  for (const fn of listeners) fn(ev);
}

function clearTimers(task_id: string) {
  const arr = activeTimers.get(task_id);
  if (arr) {
    for (const id of arr) window.clearTimeout(id);
    activeTimers.delete(task_id);
  }
}

export const mockEngine = {
  subscribe(fn: Listener): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },

  async detectClis(): Promise<CliInfo[]> {
    return CLI_CATALOG;
  },

  async listTasks(): Promise<TaskSummary[]> {
    return Array.from(tasks.values()).sort((a, b) => b.updated_at - a.updated_at);
  },

  async createTask(
    project_dir: string,
    cli_type: CliType,
    title?: string,
    config?: { model?: string | null; effort?: string | null; fast_mode?: boolean }
  ): Promise<TaskSummary> {
    const id = `task-${Date.now().toString(36)}`;
    const folder = project_dir.split('/').filter(Boolean).pop() || 'project';
    const cli = CLI_CATALOG.find((c) => c.cli_type === cli_type);
    const summary: TaskSummary = {
      task_id: id,
      title: title?.trim() || folder,
      project_dir: project_dir.trim() || '~/Projects/app',
      cli_type,
      status: 'idle',
      updated_at: Date.now(),
      can_rollback: false,
      preview_url: null,
      last_summary: null,
      model: config?.model ?? cli?.default_model ?? null,
      effort: config?.effort ?? cli?.default_effort ?? null,
      fast_mode: config?.fast_mode ?? false,
    };
    if (!title?.trim()) unnamedTasks.add(id);
    tasks.set(id, summary);
    messages.set(id, []);
    return summary;
  },

  async updateTaskConfig(
    task_id: string,
    config: { model?: string | null; effort?: string | null; fast_mode?: boolean }
  ): Promise<TaskSummary> {
    const existing = tasks.get(task_id);
    if (!existing) throw new Error('Task not found');
    const updated: TaskSummary = {
      ...existing,
      model: config.model ?? existing.model ?? null,
      effort: config.effort ?? existing.effort ?? null,
      fast_mode: config.fast_mode ?? existing.fast_mode ?? false,
    };
    tasks.set(task_id, updated);
    return updated;
  },

  async renameTask(task_id: string, title: string): Promise<TaskSummary> {
    const task = tasks.get(task_id);
    if (!task) throw new Error('Task not found');
    if (!title.trim()) throw new Error('任务名不能为空');
    unnamedTasks.delete(task_id);
    task.title = title.trim();
    task.updated_at = Date.now();
    emit(task_id, { kind: 'task_title_changed', title: task.title });
    return { ...task };
  },

  async closeTask(task_id: string): Promise<void> {
    clearTimers(task_id);
    unnamedTasks.delete(task_id);
    tasks.delete(task_id);
    messages.delete(task_id);
    snapshots.delete(task_id);
  },

  async getMessages(
    task_id: string,
    cursor: number | null,
    limit = 60
  ): Promise<MessagePage> {
    const list = messages.get(task_id) ?? [];
    const endIdx =
      cursor == null ? list.length : list.findIndex((m) => m.seq >= cursor);
    const actualEnd = endIdx < 0 ? list.length : endIdx;
    const startIdx = Math.max(0, actualEnd - limit);
    const slice = list.slice(startIdx, actualEnd);
    const next_cursor = startIdx > 0 ? list[startIdx].seq : null;
    return {
      items: structuredClone(slice),
      next_cursor,
      total_count: list.length,
    };
  },

  async sendMessage(
    task_id: string,
    text: string,
    attachments?: string[]
  ): Promise<ChatItem> {
    const task = tasks.get(task_id);
    if (!task) throw new Error('Task not found');
    const list = messages.get(task_id) ?? [];

    if (list.length === 0 && text.trim() && unnamedTasks.has(task_id)) {
      const segments = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text.trim());
      let title = '';
      let count = 0;
      for (const { segment } of segments) {
        if (count++ === 20) break;
        title += /^\s+$/u.test(segment) ? ' ' : segment;
      }
      await this.renameTask(task_id, title);
    }

    // Save snapshot for 1-click rollback
    const historyStack = snapshots.get(task_id) ?? [];
    historyStack.push(structuredClone(list));
    snapshots.set(task_id, historyStack);

    const nextSeq = (list[list.length - 1]?.seq ?? 0) + 1;
    const userItem: ChatItem = {
      id: `u-${Date.now()}`,
      seq: nextSeq,
      role: 'user',
      text,
      attachments: attachments?.length ? attachments : undefined,
      created_at: Date.now(),
    };
    list.push(userItem);

    const assistantId = `a-${Date.now() + 1}`;
    const assistantItem: ChatItem = {
      id: assistantId,
      seq: nextSeq + 1,
      role: 'assistant',
      text: '',
      tools: [],
      created_at: Date.now(),
    };
    list.push(assistantItem);
    messages.set(task_id, list);

    task.status = 'running';
    task.updated_at = Date.now();
    emit(task_id, { kind: 'task_status_changed', status: 'running' });

    // Stream mock response fast & deterministically
    clearTimers(task_id);
    const timers: number[] = [];
    const chunks = [
      '收到，正在按你的要求直接处理，',
      '先检查受影响的页面文件并自动存档快照。\n\n',
      '已完成修改并通过本地快速校验，你可以直接打开预览验收，不满意随时点右上角“退回上一版”。',
    ];

    timers.push(
      window.setTimeout(() => {
        const tool = {
          tool_id: `t-${Date.now()}`,
          action_label: `通过 ${task.cli_type} 修改项目文件并校验`,
          status: 'running' as const,
          tail_lines: ['Scanning workspace files...', 'Applying patch cleanly...'],
          log_file_path: `~/.air-cursor/logs/${task_id}/run.log`,
        };
        assistantItem.tools = [tool];
        emit(task_id, { kind: 'tool_activity', message_id: assistantId, tool });
      }, 90)
    );

    chunks.forEach((chunk, idx) => {
      timers.push(
        window.setTimeout(() => {
          assistantItem.text += chunk;
          emit(task_id, {
            kind: 'text_delta',
            message_id: assistantId,
            delta: chunk,
          });
        }, 180 + idx * 110)
      );
    });

    timers.push(
      window.setTimeout(() => {
        const doneTool = {
          tool_id: assistantItem.tools?.[0]?.tool_id ?? 't-done',
          action_label: `通过 ${task.cli_type} 修改项目文件并校验`,
          status: 'done' as const,
          tail_lines: [
            'Patched 2 files (+38 -12)',
            'Typecheck & build succeeded in 290ms',
            'Local preview ready at http://localhost:5173',
          ],
          log_file_path: `~/.air-cursor/logs/${task_id}/run.log`,
        };
        assistantItem.tools = [doneTool];
        emit(task_id, {
          kind: 'tool_activity',
          message_id: assistantId,
          tool: doneTool,
        });

        const summary = {
          changed_files: ['src/pages/MainView.svelte', 'src/styles/layout.css'].map((path) => ({ path, additions: null, deletions: null })),
          plain_summary: `已按“${text.slice(0, 28)}${text.length > 28 ? '…' : ''}”完成修改，页面预览已就绪。`,
          snapshot_id: `snap-${Date.now().toString(36)}`,
          preview_url: 'http://localhost:5173',
        };
        assistantItem.turn_summary = summary;
        task.status = 'idle';
        task.can_rollback = true;
        task.preview_url = summary.preview_url;
        task.last_summary = summary.plain_summary;
        task.updated_at = Date.now();

        emit(task_id, {
          kind: 'turn_completed',
          message_id: assistantId,
          summary,
        });
        emit(task_id, {
          kind: 'task_status_changed',
          status: 'idle',
          can_rollback: true,
          preview_url: summary.preview_url,
        });
      }, 560)
    );

    activeTimers.set(task_id, timers);
    return structuredClone(userItem);
  },

  async respondApproval(
    task_id: string,
    approval_id: string,
    allow: boolean
  ): Promise<void> {
    const task = tasks.get(task_id);
    const list = messages.get(task_id);
    if (!task || !list) return;

    const target = list.find((m) => m.approval?.approval_id === approval_id);
    if (target?.approval) {
      target.approval.resolved = allow ? 'allowed' : 'denied';
    }

    if (!allow) {
      task.status = 'idle';
      emit(task_id, { kind: 'task_status_changed', status: 'idle' });
      return;
    }

    task.status = 'running';
    emit(task_id, { kind: 'task_status_changed', status: 'running' });

    window.setTimeout(() => {
      if (target) {
        const extra = '\n\n测试已通过：生成的样例 CSV 在 Excel 下中文显示正常。';
        target.text += extra;
        const summary = {
          changed_files: ['src/exportCsv.ts', 'tests/export_csv.test.ts'].map((path) => ({ path, additions: null, deletions: null })),
          plain_summary: '补齐 UTF-8 BOM 头并通过导出测试，Excel 打开不再乱码。',
          snapshot_id: 'snap-csv-ok',
          preview_url: null,
        };
        target.turn_summary = summary;
        emit(task_id, {
          kind: 'text_delta',
          message_id: target.id,
          delta: extra,
        });
        emit(task_id, {
          kind: 'turn_completed',
          message_id: target.id,
          summary,
        });
      }
      task.status = 'idle';
      task.can_rollback = true;
      emit(task_id, {
        kind: 'task_status_changed',
        status: 'idle',
        can_rollback: true,
      });
    }, 260);
  },

  async stopTask(task_id: string): Promise<void> {
    clearTimers(task_id);
    const task = tasks.get(task_id);
    if (task) {
      task.status = 'idle';
      emit(task_id, { kind: 'task_status_changed', status: 'idle' });
    }
  },

  async rollbackLastTurn(task_id: string): Promise<TaskSummary> {
    clearTimers(task_id);
    const task = tasks.get(task_id);
    if (!task) throw new Error('Task not found');
    const stack = snapshots.get(task_id) ?? [];
    if (stack.length > 0) {
      const prev = stack.pop()!;
      messages.set(task_id, prev);
      task.can_rollback = stack.length > 0;
    } else {
      const list = messages.get(task_id) ?? [];
      if (list.length >= 2) {
        messages.set(task_id, list.slice(0, -2));
      }
      task.can_rollback = false;
    }
    task.status = 'idle';
    task.updated_at = Date.now();
    emit(task_id, {
      kind: 'task_status_changed',
      status: 'idle',
      can_rollback: task.can_rollback,
    });
    return structuredClone(task);
  },

  async getMetrics(): Promise<SystemMetrics> {
    const app_mb = 92.4; // Reference thin Tauri + WKWebView shell footprint
    let cli_mb = 0;
    for (const t of tasks.values()) {
      const info = CLI_CATALOG.find((c) => c.cli_type === t.cli_type);
      cli_mb += info?.baseline_cli_mb ?? 60;
    }
    cli_mb = Math.round(cli_mb * 10) / 10;
    return {
      app_mb,
      cli_mb,
      total_mb: Math.round((app_mb + cli_mb) * 10) / 10,
      active_clis: tasks.size,
      swap_used_mb: 0,
    };
  },

  // Dev benchmark helper: inject 2,000 messages immediately to verify virtual scrolling & DOM cap
  injectStressMessages(task_id: string, count = 2000): number {
    const list = messages.get(task_id) ?? [];
    let seq = (list[list.length - 1]?.seq ?? 0) + 1;
    const baseTime = Date.now() - count * 1000;
    for (let i = 0; i < count; i++) {
      const isUser = i % 2 === 0;
      list.push({
        id: `bench-${seq}`,
        seq,
        role: isUser ? 'user' : 'assistant',
        text: isUser
          ? `[压测 #${i + 1}] 把第 ${(i % 12) + 1} 个模块的表格对齐并检查移动端间距。`
          : `[压测 #${i + 1}] 已处理完成。大段构建输出已直接流式写入本地磁盘日志，界面仅保留最终结果摘要以保证 0 内存膨胀。`,
        tools: isUser
          ? undefined
          : [
              {
                tool_id: `bt-${seq}`,
                action_label: `批量校验模块 #${(i % 12) + 1} (日志已落盘)`,
                status: 'done',
                tail_lines: [
                  'Checked 14 files in 42ms',
                  '0 errors, 0 warnings',
                ],
                log_file_path: `~/.air-cursor/logs/${task_id}/bench.log`,
              },
            ],
        created_at: baseTime + i * 1000,
      });
      seq++;
    }
    messages.set(task_id, list);
    return list.length;
  },
};
