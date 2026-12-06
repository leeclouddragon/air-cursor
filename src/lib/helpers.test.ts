import { describe, expect, test } from 'bun:test';
import type { TaskSummary } from './types';

(globalThis as Record<string, unknown>).$state = <T>(v: T) => v;

const {
  cliGroupName,
  cliLabel,
  cliShort,
  folderName,
  formatEffort,
  formatRelTime,
  shortPath,
  sortByUrgency,
} = await import('./helpers');
const { isImagePath } = await import('./ipc');

function mkTask(id: string, status: TaskSummary['status'], updated_at: number): TaskSummary {
  return {
    task_id: id,
    title: id,
    project_dir: '/Users/dev/air-cursor',
    cli_type: 'codex',
    status,
    updated_at,
    preview_url: null,
    last_summary: null,
  };
}

describe('helpers & pure UI utilities', () => {
  test('folderName and shortPath normalize trailing slashes and home prefixes', () => {
    expect(folderName('/Users/dev/codebase/air-cursor/')).toBe('air-cursor');
    expect(folderName('single')).toBe('single');
    expect(shortPath('/Users/alice/codebase/air-cursor')).toBe('~/codebase/air-cursor');
    expect(shortPath('/opt/local/repo')).toBe('/opt/local/repo');
  });

  test('sortByUrgency prioritizes waiting_approval > running > idle/error, then newest updated_at', () => {
    const sorted = sortByUrgency([
      mkTask('idle-old', 'idle', 100),
      mkTask('run-old', 'running', 50),
      mkTask('wait-old', 'waiting_approval', 10),
      mkTask('idle-new', 'idle', 500),
      mkTask('run-new', 'running', 200),
      mkTask('wait-new', 'waiting_approval', 300),
    ]);
    expect(sorted.map((t) => t.task_id)).toEqual([
      'wait-new',
      'wait-old',
      'run-new',
      'run-old',
      'idle-new',
      'idle-old',
    ]);
  });

  test('formatRelTime handles future skew, minutes, hours, and days', () => {
    const now = Date.now();
    expect(formatRelTime(now + 10_000)).toBe('now');
    expect(formatRelTime(now - 5 * 60_000)).toBe('5m');
    expect(formatRelTime(now - 3 * 3600_000)).toBe('3h');
    expect(formatRelTime(now - 2 * 86_400_000)).toBe('2d');
  });

  test('CLI display formatters and effort labels are consistent', () => {
    expect(cliLabel('codex')).toBe('Codex CLI');
    expect(cliLabel('claude')).toBe('Claude Code');
    expect(cliLabel('agy')).toBe('Agy CLI');
    expect(cliShort('agy')).toBe('Agy');
    expect(cliGroupName('agy')).toBe('Antigravity');
    expect(formatEffort('xhigh')).toBe('XHigh');
    expect(formatEffort(null)).toBe('Default');
  });

  test('isImagePath matches raster image extensions with optional query/hash and rejects non-images', () => {
    expect(isImagePath('/tmp/shot.png')).toBe(true);
    expect(isImagePath('/tmp/photo.JPEG?v=2')).toBe(true);
    expect(isImagePath('/tmp/anim.webp#preview')).toBe(true);
    expect(isImagePath('/tmp/readme.md')).toBe(false);
    expect(isImagePath('/tmp/png.txt')).toBe(false);
  });
});
