import { describe, expect, test } from 'bun:test';
import {
  lintChromeAxisAlignment,
  lintComposerContentParity,
  lintCssTokensFile,
  lintI18nFile,
  lintSvelteFile,
  runUiLint,
} from './ui-lint';

describe('AirCursor UI Design-System Linter', () => {
  test('flags raw font-size, raw font-family, unpaired line-height, deprecated tokens, raw hex, bad weights, ASCII glyphs, and bare :focus', () => {
    const badSvelte = `
<div style="font-size: 13px; font-family: Arial">▸ Details</div>
<style>
  .a { font-size: 11px; font-family: 'Inter', sans-serif; color: #ff0000; font-weight: 700; }
  .b { font-size: var(--fs-2xs); }
  .d { font-size: var(--fs-ui); line-height: var(--lh-content); }
  .c:focus { outline: 2px solid var(--accent); }
</style>
`;
    const issues = lintSvelteFile('Bad.svelte', badSvelte);
    const rules = issues.map((i) => i.rule);
    expect(rules).toContain('typography/no-raw-font-size');
    expect(rules).toContain('typography/no-raw-font-family');
    expect(rules).toContain('typography/paired-line-height');
    expect(rules).toContain('typography/canonical-scale');
    expect(rules).toContain('typography/font-weight-scale');
    expect(rules).toContain('color/no-raw-hex-in-components');
    expect(rules).toContain('icons/no-ascii-ui-glyphs');
    expect(rules).toContain('a11y/focus-visible-discipline');
  });

  test('flags sub-12px, half-pixel drift, and wrong native font stacks in CSS', () => {
    const issues = lintCssTokensFile(
      'app.css',
      `:root {
        --font-sans: 'SF Pro', -apple-system, sans-serif;
        --font-mono: 'SF Mono', monospace;
        --fs-code: 11px;
        --fs-ui: 13.5px;
        --fs-content: 15.5px;
        --fs-2xs: 10px;
      }`
    );
    expect(issues.some((i) => i.rule === 'typography/min-12px-floor')).toBe(true);
    expect(issues.some((i) => i.rule === 'typography/exact-token-values')).toBe(true);
    expect(issues.some((i) => i.rule === 'typography/no-raw-font-family')).toBe(true);
    expect(issues.some((i) => i.rule === 'typography/canonical-scale')).toBe(true);
  });

  test('flags UI chrome arrows in i18n copy', () => {
    const issues = lintI18nFile('i18n.ts', `export const t = { open: 'Preview ↗', ok: '✓ Done' };`);
    expect(issues.length).toBe(1);
    expect(issues[0].rule).toBe('icons/no-ascii-ui-glyphs');
  });

  test('verifies exact topbar / traffic-light horizontal alignment math', () => {
    const aligned = lintChromeAxisAlignment(
      JSON.stringify({ app: { windows: [{ trafficLightPosition: { x: 18, y: 26 } }] } }),
      `:root { --chrome-height: 48px; }`,
      `.sidebar-wrap { padding: 6px 0 6px 6px; } .sidebar-chrome { height: 34px; }`
    );
    expect(aligned).toEqual([]);

    const misaligned = lintChromeAxisAlignment(
      JSON.stringify({ app: { windows: [{ trafficLightPosition: { x: 18, y: 20 } }] } }),
      `:root { --chrome-height: 48px; }`,
      `.sidebar-wrap { padding: 7px 0 7px 7px; } .sidebar-chrome { height: 38px; }`
    );
    expect(misaligned.length).toBe(2);
    expect(misaligned[0].rule).toBe('layout/chrome-axis-alignment');
  });

  test('enforces composer input and chat prose font-size parity', () => {
    const ok = lintComposerContentParity(
      `.composer-input { font-size: var(--fs-content); line-height: var(--lh-content); }`,
      `.md { font-size: var(--fs-content); line-height: var(--lh-content); }`,
      `.user-text { font-size: var(--fs-content); line-height: var(--lh-content); }`
    );
    expect(ok).toEqual([]);

    const mismatch = lintComposerContentParity(
      `.composer-input { font-size: var(--fs-ui); line-height: var(--lh-ui); }`,
      `.md { font-size: var(--fs-content); line-height: var(--lh-content); }`,
      `.user-text { font-size: var(--fs-content); line-height: var(--lh-content); }`
    );
    expect(mismatch.length).toBe(1);
    expect(mismatch[0].rule).toBe('typography/composer-content-parity');
  });

  test('current AirCursor workspace passes all 12 design-system rules with 0 issues', () => {
    const issues = runUiLint(process.cwd());
    expect(issues).toEqual([]);
  });
});
