import { describe, expect, test } from 'bun:test';

// Stub Svelte 5 $state rune so i18n.svelte.ts can be exercised directly in bun test.
(globalThis as Record<string, unknown>).$state = <T>(v: T) => v;

const { i18n } = await import('./i18n.svelte');

describe('i18n EN / ZH dictionary parity', () => {
  test('EN and ZH dictionaries contain identical keys and compatible value types', () => {
    i18n.setLocale('en');
    const en = i18n.t;
    i18n.setLocale('zh');
    const zh = i18n.t;

    const enKeys = Object.keys(en).sort();
    const zhKeys = Object.keys(zh).sort();
    expect(zhKeys).toEqual(enKeys);

    for (const key of enKeys) {
      const ev = (en as Record<string, unknown>)[key];
      const zv = (zh as Record<string, unknown>)[key];
      expect(typeof zv, `Type mismatch for i18n key "${key}"`).toBe(typeof ev);
      if (typeof ev === 'string') {
        expect(ev.trim().length, `Empty EN string for "${key}"`).toBeGreaterThan(0);
        expect((zv as string).trim().length, `Empty ZH string for "${key}"`).toBeGreaterThan(0);
      } else if (Array.isArray(ev)) {
        expect(Array.isArray(zv)).toBe(true);
        expect((zv as unknown[]).length, `Array length mismatch for "${key}"`).toBe(ev.length);
      } else if (typeof ev === 'function') {
        expect((zv as Function).length, `Function arity mismatch for "${key}"`).toBe(ev.length);
      }
    }
  });

  test('every formatter function runs cleanly in both EN and ZH without throwing or returning undefined', () => {
    const sampleArgs: Record<string, unknown[]> = {
      pendingTitle: [2],
      moreProjects: [4],
      moreFolders: [3],
      startWithAgent: ['Codex'],
      agentTaskCount: ['Codex', 2],
      agentNotInstalled: ['Claude'],
      newTaskInProject: ['air-cursor'],
      autoEvery: [60],
      showArchived: [2],
      memShellCli: [2],
      memSavedPct: [92],
      usageChats: [3],
      usageCached: [78],
      usageQuota: [42, '5h'],
      usageResetsIn: ['2h'],
      zoomCurrent: [110],
      queuedHeader: [2],
      stepsSummary: [2, 5],
      thoughtFor: [14],
      summarizeSteps: [{ read: 2, edit: 1, shell: 1, search: 1, web: 1, other: 0, total: 6, failed: 0 }],
      failedSteps: [1],
      tailLines: [3],
      modifiedFiles: [4],
      openFileTitle: ['src/App.svelte'],
    };

    for (const locale of ['en', 'zh'] as const) {
      i18n.setLocale(locale);
      const dict = i18n.t as Record<string, unknown>;
      for (const [key, val] of Object.entries(dict)) {
        if (typeof val !== 'function') continue;
        const args = sampleArgs[key];
        expect(args, `Missing sampleArgs entry for i18n formatter "${key}"`).toBeDefined();
        const out = (val as (...a: unknown[]) => unknown)(...args);
        expect(typeof out, `${locale}.${key} must return string`).toBe('string');
        expect((out as string).trim().length, `${locale}.${key} returned empty string`).toBeGreaterThan(0);
        expect(out as string).not.toContain('undefined');
        expect(out as string).not.toContain('NaN');
      }
    }

    i18n.setLocale('en');
  });
});
