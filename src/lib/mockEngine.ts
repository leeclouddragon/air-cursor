// Browser dev-preview mock backend (only used outside Tauri runtime).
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

type Listener = (ev: TaskEventEnvelope) => void;
const STD_EFFORTS = ['low', 'medium', 'high', 'xhigh'];
const FULL_EFFORTS = [...STD_EFFORTS, 'max'];

const CLI_CATALOG: CliInfo[] = [
  {
    cli_type: 'codex',
    label: 'Codex CLI',
    binary_path: '/usr/local/bin/codex',
    version: '0.172.0',
    available: true,
    baseline_cli_mb: 40.4,
    default_model: 'gpt-6.2-astra',
    default_effort: 'xhigh',
    supports_fast: true,
    models: [
      { id: 'gpt-6.2-astra', label: 'GPT-6.2-Astra', efforts: [...FULL_EFFORTS, 'ultra'], default_effort: 'xhigh' },
      { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', efforts: FULL_EFFORTS, default_effort: 'high' },
      { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', efforts: FULL_EFFORTS, default_effort: 'high' },
    ],
  },
  {
    cli_type: 'claude',
    label: 'Claude Code',
    binary_path: '/usr/local/bin/claude',
    version: '2.1.314',
    available: true,
    baseline_cli_mb: 103.0,
    default_model: 'opus',
    default_effort: 'high',
    supports_fast: false,
    models: [
      { id: 'opus', label: 'Claude Opus', efforts: FULL_EFFORTS, default_effort: 'high' },
      { id: 'sonnet', label: 'Claude Sonnet', efforts: FULL_EFFORTS, default_effort: 'high' },
      { id: 'haiku', label: 'Claude Haiku', efforts: ['low', 'medium', 'high'], default_effort: 'medium' },
    ],
  },
  {
    cli_type: 'agy',
    label: 'Agy CLI',
    binary_path: '/usr/local/bin/agy',
    version: '1.5.25',
    available: true,
    baseline_cli_mb: 76.0,
    default_model: 'gemini-4-neon',
    default_effort: 'high',
    supports_fast: false,
    models: [
      { id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: STD_EFFORTS, default_effort: 'high' },
      { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', efforts: ['low', 'medium', 'high'], default_effort: 'high' },
    ],
  },
];

const listeners = new Set<Listener>();
const tasks = new Map<string, TaskSummary>();
const messages = new Map<string, ChatItem[]>();
const timers = new Map<string, number[]>();
let seq = 100;

const emit = (task_id: string, payload: TaskEventEnvelope['payload']) => {
  const ev: TaskEventEnvelope = { task_id, seq: ++seq, timestamp: Date.now(), payload };
  for (const fn of listeners) fn(ev);
};

const clearTimers = (id: string) => {
  for (const t of timers.get(id) ?? []) window.clearTimeout(t);
  timers.delete(id);
};

// Seed realistic threads for browser preview & visual QA
(function seed() {
  const now = Date.now();
  const seeded: TaskSummary[] = [
    {
      task_id: 'task-1',
      title: 'Align pricing cards & grid',
      project_dir: '~/Projects/landing-v2',
      cli_type: 'codex',
      status: 'idle',
      updated_at: now - 120_000,
      preview_url: 'http://localhost:5173',
      last_summary: 'Aligned 3-column pricing grid spacing.',
      model: 'gpt-6.2-astra',
      effort: 'xhigh',
      fast_mode: false,
      external: false,
    },
    {
      task_id: 'task-2',
      title: 'Fix UTF-8 BOM on CSV export',
      project_dir: '~/Projects/billing-tool',
      cli_type: 'claude',
      status: 'waiting_approval',
      updated_at: now - 30_000,
      preview_url: null,
      last_summary: 'Added UTF-8 BOM prefix.',
      model: 'opus',
      effort: 'high',
      fast_mode: false,
      external: false,
    },
    {
      task_id: 'task-3',
      title: 'Hero icon spacing & contrast',
      project_dir: '~/Projects/landing-v2',
      cli_type: 'agy',
      status: 'running',
      updated_at: now - 12_000,
      preview_url: null,
      last_summary: 'Inspecting hero SVG dimensions.',
      model: 'gemini-4-neon',
      effort: 'high',
      fast_mode: false,
      external: false,
    },
    {
      task_id: 'ext:codex:native-1',
      title: 'Audit SQLite WAL checkpoint cadence',
      project_dir: '~/Projects/air-cursor',
      cli_type: 'codex',
      status: 'idle',
      updated_at: now - 3_600_000 * 5,
      preview_url: null,
      last_summary: null,
      model: 'gpt-6.2-astra',
      effort: 'high',
      fast_mode: false,
      external: true,
    },
    {
      task_id: 'ext:agy:general-1',
      title: 'GUI Coding Agent Memory Usage',
      project_dir: '',
      cli_type: 'agy',
      status: 'idle',
      updated_at: now - 3_600_000 * 19,
      preview_url: null,
      last_summary: null,
      model: 'gemini-4-neon',
      effort: 'high',
      fast_mode: false,
      external: true,
    },
    {
      task_id: 'ext:claude:general-2',
      title: 'Disk Space Cleanup & Cloud Sync',
      project_dir: '',
      cli_type: 'claude',
      status: 'idle',
      updated_at: now - 86_400_000 * 9,
      preview_url: null,
      last_summary: null,
      model: 'opus',
      effort: 'high',
      fast_mode: false,
      external: true,
    },
    {
      task_id: 'ext:agy:general-3',
      title: 'Cow Hoof Trimming Game Concept',
      project_dir: '',
      cli_type: 'agy',
      status: 'idle',
      updated_at: now - 86_400_000 * 15,
      preview_url: null,
      last_summary: null,
      model: 'gemini-4-neon',
      effort: 'high',
      fast_mode: false,
      external: true,
    },
  ];
  for (const t of seeded) tasks.set(t.task_id, t);

  messages.set('task-1', [
    {
      id: 'm-1',
      seq: 1,
      role: 'user',
      text: 'Make the pricing table 3 equal-width columns on desktop, stack vertically on mobile, and update the primary button accent to deep blue.',
      attachments: ['~/.air-cursor/attachments/pricing-mockup.png'],
      created_at: now - 180_000,
    },
    {
      id: 'm-2',
      seq: 2,
      role: 'assistant',
      thinking: 'Inspect the existing grid breakpoints in `PricingGrid.svelte`, align spacing tokens in `tokens.css`, then verify the responsive layout with a production build.',
      thinking_ms: 14_000,
      steps: [
        { title: 'Audit PricingGrid.svelte breakpoints', status: 'done' },
        { title: 'Standardize 3-column desktop grid', status: 'done' },
        { title: 'Update deep blue accent tokens', status: 'done' },
        { title: 'Run production build check', status: 'done' },
      ],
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
        { tool_id: 't-0', action_label: 'Read src/components/PricingGrid.svelte', status: 'done', tail_lines: ['148 lines read'], log_file_path: '~/.air-cursor/logs/task-1/t-0.log' },
        { tool_id: 't-1', action_label: 'Edit src/components/PricingGrid.svelte, src/styles/tokens.css', status: 'done', tail_lines: ['Updated PricingGrid.svelte (+22 -9)', 'Updated tokens.css (+6 -2)'], log_file_path: '~/.air-cursor/logs/task-1/t-1.log' },
        { tool_id: 't-2', action_label: '$ bun run build', status: 'done', tail_lines: ['vite build passed in 340ms (0 warnings)'], log_file_path: '~/.air-cursor/logs/task-1/t-2.log' },
      ],
      turn_summary: {
        changed_files: [
          { path: 'src/components/PricingGrid.svelte', additions: 28, deletions: 11 },
          { path: 'src/styles/tokens.css', additions: 28, deletions: 11 },
          { path: 'docs/architecture-plan.md', additions: 42, deletions: 0 },
        ],
        plain_summary: 'Aligned pricing tiers into a 3-column responsive grid.',
        preview_url: 'http://localhost:5173',
      },
      created_at: now - 120_000,
    },
  ]);

  messages.set('task-2', [
    { id: 'm-10', seq: 1, role: 'user', text: 'Exported CSV files show garbled non-ASCII text in Excel. Please fix the encoding.', created_at: now - 60_000 },
    {
      id: 'm-11',
      seq: 2,
      role: 'assistant',
      text: 'Found the cause: the CSV stream was missing a UTF-8 BOM header, so Excel fell back to the legacy system encoding. I added the BOM prefix and want to run the export test to verify:',
      tools: [{ tool_id: 't-10', action_label: 'Edit src/exportCsv.ts', status: 'done', tail_lines: ['Added \\uFEFF BOM prefix to CSV stream writer'], log_file_path: '~/.air-cursor/logs/task-2/t-10.log' }],
      approval: { approval_id: 'app-99', command: 'bun test tests/export_csv.test.ts', reason: 'Run local export test to verify UTF-8 BOM encoding in generated CSV', resolved: 'pending' },
      created_at: now - 30_000,
    },
  ]);

  messages.set('task-3', [
    { id: 'm-31', seq: 1, role: 'user', text: 'Align the hero brand icon with the subtitle and verify contrast in dark mode.', created_at: now - 25_000 },
    {
      id: 'm-32',
      seq: 2,
      role: 'assistant',
      thinking: 'Measuring optical cap height of the brand glyph against the 17px subtitle.',
      steps: [
        { title: 'Measure hero icon viewBox bounds', status: 'done' },
        { title: 'Tune dark-mode subtitle contrast', status: 'in_progress' },
        { title: 'Verify light and dark screenshots', status: 'pending' },
      ],
      text: 'Inspecting SVG dimensions and contrast variables in `Hero.svelte` now.',
      created_at: now - 12_000,
    },
  ]);

  messages.set('ext:codex:native-1', [
    { id: 'm-41', seq: 1, role: 'user', text: 'Audit why SQLite WAL reads stall on startup and verify our remote devbox config.', created_at: now - 3_600_000 * 5 },
    {
      id: 'm-42',
      seq: 2,
      role: 'assistant',
      thinking: 'Check the local git remote, inspect WAL checkpoint configuration in `src-tauri/src/db.rs`, verify remote devbox host accessibility via SSH, and confirm the fix builds cleanly.',
      thinking_ms: 9_000,
      tools: [
        { tool_id: 't-401', action_label: `$ git remote -v | sed -E 's#(https?://)[^/@ ]+:[^/@ ]+@#\\1#' && git status -sb`, status: 'done', tail_lines: ['origin  https://github.com/leeclouddragon/air-cursor.git (fetch)', '## main...origin/main'], log_file_path: '~/.air-cursor/logs/native-1/t-401.log' },
        { tool_id: 't-402', action_label: `$ ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ClearAllForwardings=yes clico-dev-us 'ls -d "$HOME/codebase"'`, status: 'done', tail_lines: ['/home/dev/codebase'], log_file_path: '~/.air-cursor/logs/native-1/t-402.log' },
        { tool_id: 't-403', action_label: `$ git ls-files -co --exclude-standard && sed -n '265,405p' src-tauri/src/db.rs`, status: 'done', tail_lines: ['src-tauri/src/db.rs', 'src-tauri/src/cli_sessions.rs', 'PRAGMA journal_mode = WAL;'], log_file_path: '~/.air-cursor/logs/native-1/t-403.log' },
        { tool_id: 't-404', action_label: `$ cat /Users/liyunlong/.agents/skills/ego-browser/SKILL.md && ls -d /Applications/ego-lite.app`, status: 'done', tail_lines: ['name: ego-browser', '/Applications/ego-lite.app'], log_file_path: '~/.air-cursor/logs/native-1/t-404.log' },
        { tool_id: 't-405', action_label: `$ python3 - <<'PY'`, status: 'done', tail_lines: ['WAL frames before checkpoint: 142', 'WAL frames after PASSIVE checkpoint: 0'], log_file_path: '~/.air-cursor/logs/native-1/t-405.log' },
        { tool_id: 't-406', action_label: 'Web search SQLite WAL passive checkpoint latency', status: 'done', tail_lines: ['SQLite docs: PRAGMA wal_autocheckpoint = 1000'], log_file_path: '~/.air-cursor/logs/native-1/t-406.log' },
        { tool_id: 't-407', action_label: `$ rg -n 'pickDirectory|wal_autocheckpoint|busy_timeout' src-tauri/src/db.rs`, status: 'failed', tail_lines: ['(exit 1: no matches for busy_timeout)'], log_file_path: '~/.air-cursor/logs/native-1/t-407.log' },
        { tool_id: 't-408', action_label: 'Edit src-tauri/src/db.rs', status: 'done', tail_lines: ['Added PRAGMA busy_timeout = 3000; and startup WAL warm-read'], log_file_path: '~/.air-cursor/logs/native-1/t-408.log' },
        { tool_id: 't-409', action_label: `$ set -e`, status: 'done', tail_lines: ['cargo test --manifest-path src-tauri/Cargo.toml: 22 passed'], log_file_path: '~/.air-cursor/logs/native-1/t-409.log' },
        { tool_id: 't-410', action_label: '$ cargo test --manifest-path src-tauri/Cargo.toml --locked', status: 'done', tail_lines: ['test result: ok. 22 passed; 0 failed'], log_file_path: '~/.air-cursor/logs/native-1/t-410.log' },
      ],
      text: `Warming the WAL read-mark on open and setting \`PRAGMA busy_timeout = 3000\` eliminates first-page recovery latency on startup.\n\n- Added a lightweight read-mark query inside \`Db::open\` so cold WAL frames never block the first sidebar hydration.\n- Verified the devbox SSH tunnel and confirmed all 22 Rust tests pass.`,
      turn_summary: {
        changed_files: [
          { path: 'src-tauri/src/db.rs', additions: 14, deletions: 2 },
        ],
        plain_summary: 'Eliminated cold SQLite WAL startup stalls.',
        preview_url: null,
      },
      created_at: now - 3_600_000 * 5 + 4000,
    },
  ]);

  messages.set('ext:agy:general-1', [
    { id: 'm-51', seq: 1, role: 'user', text: 'Compare memory footprint of local coding agent desktop shells.', created_at: now - 3_600_000 * 19 },
    { id: 'm-52', seq: 2, role: 'assistant', text: 'WKWebView + Rust uses ~90 MB baseline compared to ~1.5 GB for multi-process Electron shells.', created_at: now - 3_600_000 * 19 + 4000 },
  ]);

  messages.set('ext:claude:general-2', [
    { id: 'm-61', seq: 1, role: 'user', text: 'Help me find the largest folders on disk to archive.', created_at: now - 86_400_000 * 9 },
    { id: 'm-62', seq: 2, role: 'assistant', text: 'Scanned top directories and listed the biggest reclaimable caches.', created_at: now - 86_400_000 * 9 + 4000 },
  ]);

  messages.set('ext:agy:general-3', [
    { id: 'm-71', seq: 1, role: 'user', text: 'Outline a satisfying tactile mini-game loop.', created_at: now - 86_400_000 * 15 },
    { id: 'm-72', seq: 2, role: 'assistant', text: 'Here is a crisp 3-stage core loop with haptic feedback milestones.', created_at: now - 86_400_000 * 15 + 4000 },
  ]);
})();

const mockAutomations: AutomationJob[] = [
  {
    id: 'auto-lint-daily',
    name: 'Daily lint & bundle audit',
    prompt: 'Run bun run check, bun test, and confirm dist JS stays under 220 KB.',
    project_dir: '~/Projects/air-cursor',
    cli_type: 'codex',
    interval_minutes: 1440,
    enabled: true,
    last_run_at: Date.now() - 3600_000 * 4,
    last_task_id: null,
    created_at: Date.now() - 86400_000 * 2,
  },
];

export const mockEngine = {
  subscribe(fn: Listener) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  detectClis: async () => CLI_CATALOG,
  listTasks: async () =>
    [...tasks.values()]
      .filter((t) => (messages.get(t.task_id)?.length ?? 0) > 0)
      .sort((a, b) => b.updated_at - a.updated_at),

  async createTask(
    project_dir: string,
    cli_type: CliType,
    title?: string,
    cfg?: { model?: string | null; effort?: string | null; fast_mode?: boolean; execution_mode?: ExecutionMode }
  ): Promise<TaskSummary> {
    const id = `task-${Date.now().toString(36)}`;
    const folder = project_dir.trim() ? project_dir.split('/').filter(Boolean).pop() || 'project' : 'New Conversation';
    const cli = CLI_CATALOG.find((c) => c.cli_type === cli_type);
    const task: TaskSummary = {
      task_id: id,
      title: title?.trim() || folder,
      project_dir: project_dir.trim(),
      cli_type,
      status: 'idle',
      updated_at: Date.now(),
      preview_url: null,
      last_summary: null,
      model: cfg?.model ?? cli?.default_model ?? null,
      effort: cfg?.effort ?? cli?.default_effort ?? null,
      fast_mode: cfg?.fast_mode ?? false,
      execution_mode: cfg?.execution_mode ?? 'default',
      external: false,
    };
    tasks.set(id, task);
    messages.set(id, []);
    return task;
  },

  async updateTaskConfig(
    id: string,
    cfg: { model?: string | null; effort?: string | null; fast_mode?: boolean; execution_mode?: ExecutionMode }
  ): Promise<TaskSummary> {
    const prev = tasks.get(id);
    if (!prev) throw new Error('Thread not found');
    const next = {
      ...prev,
      model: cfg.model ?? prev.model ?? null,
      effort: cfg.effort ?? prev.effort ?? null,
      fast_mode: cfg.fast_mode ?? prev.fast_mode ?? false,
      execution_mode: cfg.execution_mode ?? prev.execution_mode ?? 'default',
    };
    tasks.set(id, next);
    return next;
  },

  async listProjectFiles(_project_dir: string, query = ''): Promise<string[]> {
    const sample = [
      'src/App.svelte',
      'src/app.css',
      'src/lib/Composer.svelte',
      'src/lib/VirtualMessageList.svelte',
      'src/lib/Sidebar.svelte',
      'src/lib/LiteMarkdown.svelte',
      'src/lib/Icon.svelte',
      'src/lib/ipc.ts',
      'src/lib/types.ts',
      'src-tauri/src/commands.rs',
      'src-tauri/src/cli_sessions.rs',
      'src-tauri/src/process/mod.rs',
      'scripts/ui-lint.ts',
      'package.json',
    ];
    const q = query.trim().toLowerCase();
    return q ? sample.filter((p) => p.toLowerCase().includes(q)) : sample;
  },

  async listLocalSkills(): Promise<LocalSkill[]> {
    return [
      { name: 'review-security', description: 'Audit code changes for security issues', source: 'skills' },
      { name: 'split-to-prs', description: 'Split current work into focused reviewable PRs', source: 'skills' },
      { name: 'ego-browser', description: 'Inspect and test live pages in Chromium', source: 'agy' },
      { name: 'lark-doc', description: 'Read and edit Feishu / Lark docs', source: 'skills' },
    ];
  },

  async readLocalImageDataUrl(path: string): Promise<string> {
    const name = path.split('/').pop() || 'preview.png';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200"><rect width="320" height="200" rx="12" fill="#f0efea"/><rect x="18" y="20" width="84" height="148" rx="8" fill="#ffffff" stroke="#d8d7d0"/><rect x="118" y="20" width="84" height="148" rx="8" fill="#ffffff" stroke="#228df2" stroke-width="1.5"/><rect x="218" y="20" width="84" height="148" rx="8" fill="#ffffff" stroke="#d8d7d0"/><rect x="130" y="136" width="60" height="18" rx="5" fill="#228df2"/><text x="160" y="188" font-family="-apple-system,sans-serif" font-size="11" fill="#706f68" text-anchor="middle">${name.replace(/[<>&"]/g, '')}</text></svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  },

  async readLocalTextFile(path: string): Promise<string> {
    if (path.endsWith('.md')) {
      return `# Implementation Plan\n\n## Verified Changes\n- Aligned topbar axis to \`48px\`\n- Added unified Git diff viewer & right inspector drawer\n- Kept production raw JS under the \`220 KB\` budget\n`;
    }
    return `$ bun run check\nui-lint: 0 issues (30 design-system rules passed)\n$ bun test\n33 pass, 0 fail\n$ cargo test --locked\n21 passed; 0 failed`;
  },

  async getGitStatus(project_dir: string): Promise<GitRepoStatus> {
    if (!project_dir.trim()) return { is_repo: false, branch: '', ahead: 0, behind: 0, files: [] };
    return {
      is_repo: true,
      branch: 'feat/agy-parity-suite',
      ahead: 2,
      behind: 0,
      files: [
        { path: 'src/lib/InspectorDrawer.svelte', status: '?', staged: false, additions: 142, deletions: 0 },
        { path: 'src/lib/Composer.svelte', status: 'M', staged: false, additions: 34, deletions: 12 },
        { path: 'src-tauri/src/git.rs', status: 'A', staged: true, additions: 196, deletions: 0 },
      ],
    };
  },

  async getGitDiff(_project_dir: string, rel_path: string): Promise<string> {
    return `--- a/${rel_path}\n+++ b/${rel_path}\n@@ -12,6 +12,9 @@\n   const ready = true;\n-  const mode = 'legacy';\n+  const mode = 'cursor-codex';\n+  const inspector = true;\n+  const zeroEllipsis = true;\n   return { ready, mode };`;
  },

  async gitDiscardFile(_project_dir: string, _rel_path: string): Promise<void> {},

  async listCustomizations(): Promise<CustomizationItem[]> {
    return [
      { name: 'AGENTS.md', kind: 'rule', description: 'AirCursor Engineering, PR & Visual Craft Rules', source: 'project', path: '/Users/demo/air-cursor/AGENTS.md' },
      { name: 'GEMINI.md', kind: 'rule', description: 'Global Antigravity communication preferences', source: 'agy', path: '~/.gemini/GEMINI.md' },
      { name: 'gemini-api-docs', kind: 'mcp', description: 'https://ai.google.dev/mcp', source: 'agy', path: '~/.gemini/antigravity/mcp_config.json' },
      { name: 'github', kind: 'mcp', description: 'npx -y @modelcontextprotocol/server-github', source: 'claude', path: '~/.claude.json' },
      { name: 'review-security', kind: 'skill', description: 'Audit code changes for security issues', source: 'skills', path: '~/.agents/skills/review-security/SKILL.md' },
      { name: 'ego-browser', kind: 'skill', description: 'Inspect and test live pages in Chromium', source: 'agy', path: '~/.gemini/config/skills/ego-browser/SKILL.md' },
    ];
  },

  async listAutomations(): Promise<AutomationJob[]> {
    return mockAutomations;
  },

  async saveAutomation(job: AutomationJob): Promise<AutomationJob> {
    const next: AutomationJob = {
      ...job,
      id: job.id || `auto-${Date.now()}`,
      created_at: job.created_at || Date.now(),
    };
    const i = mockAutomations.findIndex((a) => a.id === next.id);
    if (i >= 0) mockAutomations[i] = next;
    else mockAutomations.unshift(next);
    return { ...next };
  },

  async deleteAutomation(id: string): Promise<void> {
    const i = mockAutomations.findIndex((a) => a.id === id);
    if (i >= 0) mockAutomations.splice(i, 1);
  },

  async runAutomationNow(id: string): Promise<TaskSummary> {
    const job = mockAutomations.find((a) => a.id === id);
    const created = await this.createTask(job?.project_dir || '~/Projects/air-cursor', job?.cli_type || 'codex', job?.name || 'Scheduled Run');
    if (job) {
      job.last_run_at = Date.now();
      job.last_task_id = created.task_id;
    }
    await this.sendMessage(created.task_id, job?.prompt || 'Run scheduled check');
    return created;
  },

  async renameTask(id: string, title: string): Promise<TaskSummary> {
    const task = tasks.get(id);
    if (!task || !title.trim()) throw new Error('Invalid title');
    task.title = title.trim();
    task.updated_at = Date.now();
    emit(id, { kind: 'task_title_changed', title: task.title });
    return { ...task };
  },

  async closeTask(id: string) {
    clearTimers(id);
    tasks.delete(id);
    messages.delete(id);
  },

  async getMessages(id: string, cursor: number | null, limit = 80): Promise<MessagePage> {
    const list = messages.get(id) ?? [];
    const end = cursor == null ? list.length : Math.max(0, list.findIndex((m) => m.seq >= cursor));
    const start = Math.max(0, end - limit);
    return { items: structuredClone(list.slice(start, end)), next_cursor: start > 0 ? list[start].seq : null, total_count: list.length };
  },

  async sendMessage(id: string, text: string, attachments?: string[]): Promise<ChatItem> {
    const task = tasks.get(id);
    if (!task) throw new Error('Thread not found');
    const list = messages.get(id) ?? [];
    if (list.length === 0 && text.trim()) await this.renameTask(id, text.trim().slice(0, 32));

    const nextSeq = (list.at(-1)?.seq ?? 0) + 1;
    const userItem: ChatItem = { id: `u-${Date.now()}`, seq: nextSeq, role: 'user', text, attachments: attachments?.length ? attachments : undefined, created_at: Date.now() };
    const assistantItem: ChatItem = { id: `a-${Date.now() + 1}`, seq: nextSeq + 1, role: 'assistant', text: '', tools: [], created_at: Date.now() };
    list.push(userItem, assistantItem);
    messages.set(id, list);

    task.external = false;
    task.status = 'running';
    task.updated_at = Date.now();
    emit(id, { kind: 'task_status_changed', status: 'running' });

    clearTimers(id);
    const t1 = window.setTimeout(() => {
      const tool = { tool_id: `tool-${Date.now()}`, action_label: '$ bun run check', status: 'done' as const, tail_lines: ['0 errors, 0 warnings'], log_file_path: `~/.air-cursor/logs/${id}/run.log` };
      assistantItem.tools = [tool];
      emit(id, { kind: 'tool_activity', message_id: assistantItem.id, tool });
      const reply = 'Applied the requested changes and verified the local build cleanly.';
      assistantItem.text = reply;
      emit(id, { kind: 'text_delta', message_id: assistantItem.id, delta: reply });
      const summary = { changed_files: [{ path: 'src/App.svelte', additions: 12, deletions: 4 }], plain_summary: reply, preview_url: 'http://localhost:5173' };
      assistantItem.turn_summary = summary;
      task.status = 'idle';
      task.preview_url = summary.preview_url;
      emit(id, { kind: 'turn_completed', message_id: assistantItem.id, summary });
      emit(id, { kind: 'task_status_changed', status: 'idle', preview_url: summary.preview_url });
    }, 320);
    timers.set(id, [t1]);
    return structuredClone(userItem);
  },

  async respondApproval(id: string, approvalId: string, allow: boolean) {
    const task = tasks.get(id);
    const target = (messages.get(id) ?? []).find((m) => m.approval?.approval_id === approvalId);
    if (target?.approval) target.approval.resolved = allow ? 'allowed' : 'denied';
    if (!task) return;
    task.status = 'idle';
    emit(id, { kind: 'task_status_changed', status: 'idle' });
  },

  async stopTask(id: string) {
    clearTimers(id);
    const task = tasks.get(id);
    if (task) {
      task.status = 'idle';
      emit(id, { kind: 'task_status_changed', status: 'idle' });
    }
  },

  async getMetrics(): Promise<SystemMetrics> {
    const app_mb = 92.4;
    const cli_mb = Math.round([...tasks.values()].reduce((s, t) => s + (CLI_CATALOG.find((c) => c.cli_type === t.cli_type)?.baseline_cli_mb ?? 60), 0) * 10) / 10;
    return { app_mb, cli_mb, total_mb: Math.round((app_mb + cli_mb) * 10) / 10, active_clis: tasks.size, swap_used_mb: 0 };
  },

  async getProviderUsage(): Promise<UsageOverview> {
    const now = Date.now();
    return {
      collected_at_ms: now,
      providers: [
        {
          cli_type: 'codex',
          today: { input_tokens: 420_000, output_tokens: 48_000, cache_tokens: 4_820_000, total_tokens: 5_288_000, session_count: 4 },
          week: { input_tokens: 3_120_000, output_tokens: 310_000, cache_tokens: 44_900_000, total_tokens: 48_330_000, session_count: 19 },
          quota: {
            plan_type: 'pro',
            used_percent: 14,
            window_minutes: 10080,
            resets_at_ms: now + 4 * 86_400_000,
            secondary_used_percent: null,
            secondary_window_minutes: null,
          },
          last_active_ms: now - 120_000,
        },
        {
          cli_type: 'claude',
          today: { input_tokens: 210_000, output_tokens: 26_000, cache_tokens: 2_340_000, total_tokens: 2_576_000, session_count: 2 },
          week: { input_tokens: 1_020_000, output_tokens: 112_000, cache_tokens: 11_260_000, total_tokens: 12_392_000, session_count: 6 },
          quota: null,
          last_active_ms: now - 300_000,
        },
        {
          cli_type: 'agy',
          today: { input_tokens: 12_400_000, output_tokens: 1_180_000, cache_tokens: 248_000_000, total_tokens: 261_580_000, session_count: 7 },
          week: { input_tokens: 65_100_000, output_tokens: 6_090_000, cache_tokens: 1_253_600_000, total_tokens: 1_324_790_000, session_count: 44 },
          quota: null,
          last_active_ms: now - 45_000,
        },
      ],
    };
  },
};
