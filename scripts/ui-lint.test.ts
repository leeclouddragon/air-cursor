import { describe, expect, test } from 'bun:test';
import {
  lintChromeAxisAlignment,
  lintCssTokensFile,
  lintI18nFile,
  lintSvelteFile,
  runUiLint,
} from './ui-lint';

describe('AirCursor UI Design-System Linter', () => {
  test('flags raw font-size, deprecated tokens, raw hex colors, bad weights, ASCII glyphs, and bare :focus', () => {
    const badSvelte = `
<div style="font-size: 13px">▸ Details</div>
<style>
  .a { font-size: 11px; color: #ff0000; font-weight: 700; }
  .b { font-size: var(--fs-2xs); }
  .c:focus { outline: 2px solid var(--accent); }
</style>
`;
    const issues = lintSvelteFile('Bad.svelte', badSvelte);
    const rules = issues.map((i) => i.rule);
    expect(rules).toContain('typography/no-raw-font-size');
    expect(rules).toContain('typography/canonical-scale');
    expect(rules).toContain('typography/font-weight-scale');
    expect(rules).toContain('color/no-raw-hex-in-components');
    expect(rules).toContain('icons/no-ascii-ui-glyphs');
    expect(rules).toContain('a11y/focus-visible-discipline');
  });

  test('flags sub-12px font tokens in CSS', () => {
    const issues = lintCssTokensFile('app.css', `:root { --fs-meta: 11px; --fs-2xs: 10px; }`);
    expect(issues.some((i) => i.rule === 'typography/min-12px-floor')).toBe(true);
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

  test('current AirCursor workspace passes all 8 design-system rules with 0 issues', () => {
    const issues = runUiLint(process.cwd());
    expect(issues).toEqual([]);
  });
});
