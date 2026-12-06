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
  },
  {
    cli_type: 'agy',
    label: 'Agy CLI',
    binary_path: '/Users/liyunlong/.local/bin/agy',
    version: '1.5.21',
    available: true,
    baseline_cli_mb: 76.0,
  },
  {
    cli_type: 'claude',
    label: 'Claude Code',
    binary_path: '/Users/liyunlong/.local/bin/claude',
    version: '2.1.314',
    available: true,
    baseline_cli_mb: 103.0,
  },
  {
    cli_type: 'grok_build',
    label: 'Grok Build CLI',
    binary_path: null,
    version: null,
    available: false,
    baseline_cli_mb: 120.0,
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
    title: '落地页改版与价格表对齐',
    project_dir: '~/Projects/landing-v2',
    cli_type: 'codex',
    status: 'idle',
    updated_at: now - 120_000,
    can_rollback: true,
    preview_url: 'http://localhost:5173',
    last_summary: '已调整三档套餐卡片间距，并修复手机端按钮换行问题。',
  };
  const t2: TaskSummary = {
    task_id: 'task-2',
    title: '导出账单 CSV 乱码修复',
    project_dir: '~/Projects/billing-tool',
    cli_type: 'claude',
    status: 'waiting_approval',
    updated_at: now - 30_000,
    can_rollback: true,
    preview_url: null,
    last_summary: '定位到 UTF-8 BOM 缺失，等待执行测试脚本确认。',
  };

  const t3: TaskSummary = {
    task_id: 'task-3',
    title: '首页 Hero 动效与图标对齐',
    project_dir: '~/Projects/landing-v2',
    cli_type: 'agy',
    status: 'running',
    updated_at: now - 12_000,
    can_rollback: false,
    preview_url: null,
    last_summary: '正在检查 Hero 区域 SVG 尺寸与暗色模式对比度。',
  };

  tasks.set(t1.task_id, t1);
  tasks.set(t2.task_id, t2);
  tasks.set(t3.task_id, t3);

  messages.set('task-1', [
    {
      id: 'm-1',
      seq: 1,
      role: 'user',
      text: '把首页价格表改成三列等宽，手机屏幕下自动竖排，顺便把主按钮颜色调成深蓝。',
      created_at: now - 180_000,
    },
    {
      id: 'm-2',
      seq: 2,
      role: 'assistant',
      text: `已经改好了价格表布局和按钮配色，具体变更如下：

### 本轮改动清单
- [x] 三档套餐改为等宽网格，\`< 768px\` 自动单列竖排
  - 统一卡片内边距为 \`16px\`
- [x] 主按钮配色切换为深蓝（支持 *Light / Dark* 双主题）

| 文件 | 改动说明 | 耗时 |
| :--- | :--- | ---: |
| \`PricingGrid.svelte\` | 等宽 3 列网格 + 移动端断点 | 180ms |
| \`tokens.css\` | 更新 \`--accent\` 主色调 | 160ms |

\`\`\`ts
// Responsive 3-column grid helper
export function getColumns(width: number): number {
  return width < 768 ? 1 : 3;
}
\`\`\`

> 你可以直接点右上角 **预览 ↗** 或访问 [http://localhost:5173](http://localhost:5173) 查看实际效果。`,
      tools: [
        {
          tool_id: 'tool-1',
          action_label: '更新定价组件与响应式样式 (2 个文件)',
          status: 'done',
          tail_lines: [
            'Updated src/components/PricingGrid.svelte',
            'Updated src/styles/tokens.css',
            'vite build check passed in 340ms',
          ],
          log_file_path: '~/.air-cursor/logs/task-1/tool-1.log',
        },
      ],
      turn_summary: {
        changed_files: ['src/components/PricingGrid.svelte', 'src/styles/tokens.css'].map((path) => ({ path, additions: null, deletions: null })),
        plain_summary: '三档套餐改为等宽网格，小于 768px 自动单列排列；主按钮改为深蓝色。',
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
      text: '财务反馈导出的 CSV 用 Excel 打开中文全是乱码，帮我修一下。',
      created_at: now - 60_000,
    },
    {
      id: 'm-11',
      seq: 2,
      role: 'assistant',
      text: '找到原因了：导出的文件头少了 UTF-8 BOM 字节，Excel 默认按本地编码读就会乱码。我已经补上 BOM，需要跑一次导出测试验证：',
      tools: [
        {
          tool_id: 'tool-10',
          action_label: '修改 src/exportCsv.ts',
          status: 'done',
          tail_lines: ['Added \\uFEFF BOM prefix to CSV stream writer'],
          log_file_path: '~/.air-cursor/logs/task-2/tool-10.log',
        },
      ],
      approval: {
        approval_id: 'app-99',
        command: 'bun test tests/export_csv.test.ts',
        reason: '运行本地导出测试，生成样例 CSV 校验中文编码',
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
      text: '帮我把首页 Hero 区的品牌图标和副标题对齐，顺便检查暗色模式下的对比度。',
      created_at: now - 25_000,
    },
    {
      id: 'm-32',
      seq: 2,
      role: 'assistant',
      text: '正在检查 `Hero.svelte` 里的 SVG 尺寸和主题色变量，马上给出修改结果。',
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
    title?: string
  ): Promise<TaskSummary> {
    const id = `task-${Date.now().toString(36)}`;
    const folder = project_dir.split('/').filter(Boolean).pop() || '新项目';
    const summary: TaskSummary = {
      task_id: id,
      title: title?.trim() || `${folder} 任务`,
      project_dir: project_dir.trim() || '~/Projects/app',
      cli_type,
      status: 'idle',
      updated_at: Date.now(),
      can_rollback: false,
      preview_url: null,
      last_summary: null,
    };
    if (!title?.trim()) unnamedTasks.add(id);
    tasks.set(id, summary);
    messages.set(id, []);
    return summary;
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
