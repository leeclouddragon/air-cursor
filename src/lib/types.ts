// Shared IPC Contract between Svelte 5 Frontend (src/) and Rust Tauri Core (src-tauri/)
// Keep 1:1 with serde structs in CODEX_HANDOFF.md.

export type RuntimeChannel = 'release' | 'dev';

export interface RuntimeInfo {
  channel: RuntimeChannel;
  data_dir: string;
  version: string;
}

export type CliType = 'codex' | 'claude' | 'agy' | 'grok_build';

export type TaskStatus = 'running' | 'waiting_approval' | 'idle' | 'error';

export type ExecutionMode = 'default' | 'plan' | 'auto';

export type StepStatus = 'pending' | 'in_progress' | 'done' | 'failed' | 'skipped';

export interface TaskStep {
  title: string;
  status: StepStatus;
}

export interface LocalSkill {
  name: string;
  description: string;
  source: string;
}

export interface GitFileChange {
  path: string;
  status: string;
  staged: boolean;
  additions: number | null;
  deletions: number | null;
}

export interface GitRepoStatus {
  is_repo: boolean;
  branch: string;
  ahead: number;
  behind: number;
  files: GitFileChange[];
}

export type CustomizationKind = 'skill' | 'rule' | 'mcp';

export interface CustomizationItem {
  name: string;
  kind: CustomizationKind;
  description: string;
  source: string;
  path: string;
}

export interface AutomationJob {
  id: string;
  name: string;
  prompt: string;
  project_dir: string;
  cli_type: CliType;
  interval_minutes: number;
  enabled: boolean;
  last_run_at: number | null;
  last_task_id: string | null;
  created_at: number;
}

export interface QueuedMessage {
  id: string;
  text: string;
  attachments: string[];
}

export interface ModelOption {
  id: string;
  label: string;
  efforts: string[];
  default_effort: string;
}

export interface CliInfo {
  cli_type: CliType;
  label: string;
  binary_path: string | null;
  version: string | null;
  available: boolean;
  baseline_cli_mb: number; // Reference single-CLI footprint in MB
  models?: ModelOption[];
  default_model?: string | null;
  default_effort?: string | null;
  supports_fast?: boolean;
}

export interface TaskSummary {
  task_id: string;
  title: string;
  project_dir: string;
  cli_type: CliType;
  status: TaskStatus;
  updated_at: number; // unix epoch ms
  preview_url: string | null;
  last_summary: string | null;
  model?: string | null;
  effort?: string | null;
  fast_mode?: boolean;
  execution_mode?: ExecutionMode;
  external?: boolean;
}

export interface ToolActivityCard {
  tool_id: string;
  action_label: string;
  status: 'running' | 'done' | 'failed';
  tail_lines: string[]; // Strictly capped at <= 3 lines in memory
  log_file_path: string | null;
}

export interface ApprovalRequest {
  approval_id: string;
  command: string;
  reason: string;
  resolved: 'pending' | 'allowed' | 'denied';
}

export interface ChangedFile {
  path: string;
  additions: number | null;
  deletions: number | null;
}

export interface TurnSummaryCard {
  changed_files: ChangedFile[];
  plain_summary: string;
  preview_url: string | null;
}

export interface ChatItem {
  id: string;
  seq: number;
  role: 'user' | 'assistant' | 'system';
  text: string;
  thinking?: string;
  thinking_ms?: number;
  attachments?: string[];
  tools?: ToolActivityCard[];
  steps?: TaskStep[];
  approval?: ApprovalRequest;
  turn_summary?: TurnSummaryCard;
  created_at: number;
}

export interface MessagePage {
  items: ChatItem[];
  next_cursor: number | null;
  total_count: number;
}

export interface SystemMetrics {
  app_mb: number; // Tauri Main + WKWebView phys_footprint in MB
  cli_mb: number; // Sum of active child CLI processes phys_footprint in MB
  total_mb: number; // app_mb + cli_mb
  active_clis: number;
  swap_used_mb: number;
}

export interface UsageWindow {
  input_tokens: number;
  output_tokens: number;
  cache_tokens: number;
  total_tokens: number;
  session_count: number;
}

export interface QuotaLimit {
  plan_type: string | null;
  used_percent: number;
  window_minutes: number;
  resets_at_ms: number | null;
  secondary_used_percent: number | null;
  secondary_window_minutes: number | null;
}

export interface ProviderUsage {
  cli_type: CliType;
  today: UsageWindow;
  week: UsageWindow;
  quota: QuotaLimit | null;
  last_active_ms: number | null;
}

export interface UsageOverview {
  providers: ProviderUsage[];
  collected_at_ms: number;
}

export type TaskStreamPayload =
  | { kind: 'task_title_changed'; title: string }
  | { kind: 'thinking_delta'; message_id: string; delta: string }
  | {
      kind: 'text_delta';
      message_id: string;
      delta: string;
    }
  | {
      kind: 'tool_activity';
      message_id: string;
      tool: ToolActivityCard;
    }
  | {
      kind: 'steps_updated';
      message_id: string;
      steps: TaskStep[];
    }
  | {
      kind: 'approval_required';
      message_id: string;
      approval: ApprovalRequest;
    }
  | {
      kind: 'turn_completed';
      message_id: string;
      summary: TurnSummaryCard;
    }
  | {
      kind: 'task_status_changed';
      status: TaskStatus;
      preview_url?: string | null;
    }
  | {
      kind: 'error';
      message_id: string;
      error: string;
    };

export interface TaskEventEnvelope {
  task_id: string;
  seq: number;
  timestamp: number;
  payload: TaskStreamPayload;
}
