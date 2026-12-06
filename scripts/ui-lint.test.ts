import { describe, expect, test } from 'bun:test';
import {
  lintBrandIconGrid,
  lintChromeAxisAlignment,
  lintComposerAgentParity,
  lintComposerContentParity,
  lintConversationNoStatusDots,
  lintConversationStepsAndMedia,
  lintConversationToolIcons,
  lintConversationTraceDiscipline,
  lintCssTokensFile,
  lintI18nFile,
  lintSidebarTitleAlignment,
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

  test('enforces left-alignment between sidebar Project names and Session titles', () => {
    const aligned = lintSidebarTitleAlignment(`
      <style>
        .project-rows { display: flex; flex-direction: column; }
        .project-head { padding: 0 6px 0 10px; gap: 8px; }
        .session-row { padding: 0 8px 0 10px; gap: 8px; }
      </style>
    `);
    expect(aligned).toEqual([]);

    const misalignedNested = lintSidebarTitleAlignment(`
      <style>
        .project-head { padding: 0 6px 0 10px; gap: 8px; }
        .session-row { padding: 0 8px 0 10px; gap: 8px; }
        .session-row.is-nested { padding-left: 20px; }
      </style>
    `);
    expect(misalignedNested.length).toBe(1);
    expect(misalignedNested[0].rule).toBe('layout/sidebar-title-alignment');

    const misalignedContainer = lintSidebarTitleAlignment(`
      <style>
        .project-rows { padding-left: 12px; }
        .project-head { padding: 0 6px 0 10px; gap: 8px; }
        .session-row { padding: 0 8px 0 10px; gap: 8px; }
      </style>
    `);
    expect(misalignedContainer.length).toBe(1);
    expect(misalignedContainer[0].rule).toBe('layout/sidebar-title-alignment');
  });

  test('enforces 3-tier icon sizes (12/14/16) and uniform stroke-width (1.35/1.65)', () => {
    const badUsage = `<Icon name="search" size={13.5} /><CliIcon type="codex" size={11} />`;
    const usageIssues = lintSvelteFile('BadIcons.svelte', badUsage);
    expect(usageIssues.filter((i) => i.rule === 'icons/canonical-size-scale').length).toBe(2);

    const badRegistry = `
<script>let { size = 15 } = $props();</script>
<svg><path d="M0 0" stroke-width="1.2" /></svg>
`;
    const regIssues = lintSvelteFile('src/lib/Icon.svelte', badRegistry);
    expect(regIssues.some((i) => i.rule === 'icons/canonical-size-scale')).toBe(true);
    expect(regIssues.some((i) => i.rule === 'icons/uniform-stroke-width')).toBe(true);
  });

  test('forbids traffic-light status dots, tiny circles, Unicode bullets, and heavy summary cards in the conversation stream (Rule 16)', () => {
    const badChat = `
<button><span class="dot dot-done"></span>Thought process</button>
<span class="rail-dot-inner"></span>
<div>🟢 8 files changed</div>
<style>
  .indicator { width: 6px; height: 6px; border-radius: 50%; background: var(--dot-running); }
  .summary-bar { background: var(--bg-surface); border-radius: var(--radius-lg); }
</style>
`;
    const issues = lintConversationNoStatusDots('src/lib/VirtualMessageList.svelte', badChat);
    expect(issues.every((i) => i.rule === 'conversation/no-status-dots')).toBe(true);
    expect(issues.some((i) => i.message.includes('dot dot-done'))).toBe(true);
    expect(issues.some((i) => i.message.includes('rail-dot-inner'))).toBe(true);
    expect(issues.some((i) => i.message.includes('🟢'))).toBe(true);
    expect(issues.some((i) => i.message.includes('--dot-running'))).toBe(true);
    expect(issues.some((i) => i.message.includes('<= 10px'))).toBe(true);
    expect(issues.some((i) => i.message.includes('heavy filled card'))).toBe(true);
    expect(issues.some((i) => i.message.includes('rounded card corners'))).toBe(true);
  });

  test('enforces flush-left trace alignment, text-only hover, and shimmer-text active state (Rule 17)', () => {
    const badTrace = `
<div class="working-hint is-pulsing">Working</div>
<style>
  .assistant-prose { padding: 0; }
  .activity-toggle { padding: 3px 8px 3px 3px; }
  .activity-toggle:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .summary-files-btn { padding: 2px 4px 2px 4px; }
  .summary-files-btn:hover { background: var(--bg-surface-hover); }
  .working-hint { padding: 0; }
  @keyframes soft-pulse { 0% { opacity: 1; } }
</style>
`;
    const issues = lintConversationTraceDiscipline(badTrace);
    expect(issues.every((i) => i.rule === 'conversation/trace-editorial-discipline')).toBe(true);
    expect(issues.some((i) => i.message.includes('.activity-toggle') && i.message.includes('flush-left'))).toBe(true);
    expect(issues.some((i) => i.message.includes('.summary-files-btn') && i.message.includes('flush-left'))).toBe(true);
    expect(issues.some((i) => i.message.includes('.activity-toggle:hover'))).toBe(true);
    expect(issues.some((i) => i.message.includes('.summary-files-btn:hover'))).toBe(true);
    expect(issues.some((i) => i.message.includes('.shimmer-text'))).toBe(true);
    expect(issues.some((i) => i.message.includes('is-pulsing'))).toBe(true);
  });

  test('enforces 14px monochrome outline icons on all 6 ToolKinds and guards Edit regex regression (Rule 18)', () => {
    const badTools = `
<script lang="ts">
  const TOOL_RULES = [['edit', /^(?:edited? |write )/i]];
  const TOOL_ICONS: Record<Exclude<ToolKind, 'other'>, IconName> = {
    shell: 'terminal',
    edit: 'compose',
    read: 'file',
    search: 'search',
    web: 'globe',
  };
</script>
<span class="rail-kind-ico"><Icon name="file" size={16} /></span>
<div class="approval-head"><span>Approval</span></div>
<button class="file-row"><span class="file-mark">M</span></button>
<style>
  .rail-kind-ico.kind-running { color: var(--accent); }
</style>
`;
    const issues = lintConversationToolIcons(badTools);
    expect(issues.every((i) => i.rule === 'conversation/tool-rail-monochrome-icons')).toBe(true);
    expect(issues.some((i) => i.message.includes('other'))).toBe(true);
    expect(issues.some((i) => i.message.includes('.rail-kind-ico') && i.message.includes('14px'))).toBe(true);
    expect(issues.some((i) => i.message.includes('shield'))).toBe(true);
    expect(issues.some((i) => i.message.includes('.file-row'))).toBe(true);
    expect(issues.some((i) => i.message.includes('Edit App.svelte'))).toBe(true);
    expect(issues.some((i) => i.message.includes('stay monochrome'))).toBe(true);
  });

  test('enforces Steps checklist, image thumbnails + lightbox, Quote, Retry & ⌘F search (Rule 19)', () => {
    const emptyMsg = `<div>plain chat</div>`;
    const emptyComp = `<textarea></textarea>`;
    const issues = lintConversationStepsAndMedia(emptyMsg, emptyComp);
    expect(issues.every((i) => i.rule === 'conversation/steps-and-media-discipline')).toBe(true);
    expect(issues.length).toBeGreaterThanOrEqual(6);
  });

  test('enforces Composer Tier-1 agent primitives (@ files, / Skills, Queue, Mode, ↑ history) (Rule 20)', () => {
    const bareComposer = `<textarea></textarea>`;
    const issues = lintComposerAgentParity(bareComposer);
    expect(issues.every((i) => i.rule === 'composer/agent-surface-parity')).toBe(true);
    expect(issues.length).toBe(5);
  });

  test('enforces Apple 824/1024 macOS Dock icon HIG grid and tight web favicon crop (Rule 21)', () => {
    const fullBleedDesktopSvg = `<svg viewBox="0 0 1024 1024"><rect id="base-plate" width="1024" height="1024" rx="222" fill="#FFFFFF"/></svg>`;
    const uncroppedFaviconSvg = `<svg viewBox="0 0 1024 1024"><rect id="base-plate" width="1024" height="1024" rx="222"/></svg>`;
    const issues = lintBrandIconGrid(fullBleedDesktopSvg, uncroppedFaviconSvg);
    expect(issues.every((i) => i.rule === 'brand/macos-dock-icon-hig-grid')).toBe(true);
    expect(issues.some((i) => i.message.includes('Squircle Jail'))).toBe(true);
    expect(issues.some((i) => i.message.includes('rx='))).toBe(true);
    expect(issues.some((i) => i.file === 'public/icon.svg')).toBe(true);
  });

  test('current AirCursor workspace passes all 21 design-system rules with 0 issues', () => {
    const issues = runUiLint(process.cwd());
    expect(issues).toEqual([]);
  });
});
