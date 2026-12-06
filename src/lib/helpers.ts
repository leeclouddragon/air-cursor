// Shared pure UI formatters, sorting, and safe localStorage access.
import type { CliType, TaskSummary } from './types';
import { i18n } from './i18n.svelte';

export const store = {
  get(key: string): string | null {
    try {
      return typeof window !== 'undefined' ? localStorage.getItem(key) : null;
    } catch {
      return null;
    }
  },
  set(key: string, val: string) {
    try {
      if (typeof window !== 'undefined') localStorage.setItem(key, val);
    } catch {
      // ignore storage quota / private mode
    }
  },
};

export const folderName = (dir: string) => dir.replace(/\/+$/, '').split('/').pop() || dir;
export const shortPath = (dir: string) => dir.replace(/^\/Users\/[^/]+/, '~');

export function formatRelTime(ts: number): string {
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 60) return i18n.t.justNow;
  if (sec < 3600) return `${Math.floor(sec / 60)}m`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h`;
  return `${Math.floor(sec / 86400)}d`;
}

export const cliLabel = (t: CliType) =>
  t === 'codex' ? 'Codex CLI' : t === 'claude' ? 'Claude Code' : t === 'agy' ? 'Agy CLI' : t;

export const cliShort = (t: CliType) =>
  t === 'codex' ? 'Codex' : t === 'claude' ? 'Claude' : t === 'agy' ? 'Agy' : t;

export const cliGroupName = (t: CliType) =>
  t === 'codex' ? 'Codex' : t === 'claude' ? 'Claude Code' : t === 'agy' ? 'Antigravity' : t;

const EFFORT_LABELS: Record<string, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
  ultra: 'Ultra',
};

export const formatEffort = (eff: string | null) =>
  eff ? EFFORT_LABELS[eff.toLowerCase()] ?? eff : i18n.t.popDefault;

export function sortByUrgency(list: TaskSummary[]): TaskSummary[] {
  const rank = (s: TaskSummary['status']) => (s === 'waiting_approval' ? 0 : s === 'running' ? 1 : 2);
  return [...list].sort((a, b) => rank(a.status) - rank(b.status) || b.updated_at - a.updated_at);
}
