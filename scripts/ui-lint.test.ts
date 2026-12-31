import { describe, expect, test } from 'bun:test';
import {
  lintAgyFeatureParity,
  lintBrandIconGrid,
  lintChromeAxisAlignment,
  lintCodexSlashMenuCraft,
  lintComposerAgentParity,
  lintComposerContentParity,
  lintConversationNoStatusDots,
  lintConversationStepsAndMedia,
  lintConversationToolIcons,
  lintConversationTraceDiscipline,
  lintCssTokensFile,
  lintEditorialPolish,
  lintEditorialToolRail,
  lintI18nFile,
  lintInspectorDrawerDiscipline,
  lintNoEllipsisClutter,
  lintNoGlobalButtonScale,
  lintNoScrollOnGlassSurface,
  lintPopoverCraftDiscipline,
  lintSidebarTitleAlignment,
  lintSingleActiveMenuItem,
  lintSvelteFile,
  lintZIndexHierarchy,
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

  test('keeps the Dock mark centered at its optically adjusted size (Rule 21)', () => {
    const check = (mark: string) => lintBrandIconGrid(
      `<svg viewBox="0 0 1024 1024"><rect id="base-plate" x="100" y="100" width="824" height="824" rx="185.4"/>${mark}</svg>`,
      '<svg viewBox="0 0 640 705"/>'
    );
    const mark = '<svg id="dock-mark" x="228.5" y="188.5" width="567" height="647"/>';
    expect(check(mark)).toEqual([]);
    expect(check('')).toHaveLength(1);
    expect(check(mark.replace('228.5', '245').replace('567', '534'))).toHaveLength(1);
    expect(check(mark.replace('188.5', '207'))).toHaveLength(1);
  });

  test('forbids overflow scrolling directly on <GlassSurface> (Rule 22)', () => {
    const badGlassScroll = `
<GlassSurface class="slash-menu" shadow="float"><div>item</div></GlassSurface>
<style>
  .slash-wrap :global(.slash-menu) { max-height: 260px; overflow-y: auto; }
</style>`;
    const issues = lintNoScrollOnGlassSurface('src/lib/Composer.svelte', badGlassScroll);
    expect(issues.length).toBe(1);
    expect(issues[0].rule).toBe('surface/no-scroll-on-glass-surface');
  });

  test('forbids dual hover+active highlights and enforces listbox pointer/scroll sync (Rule 23)', () => {
    const badMenu = `
<div role="listbox"><button role="option" class="slash-item active">/new</button></div>
<style>
  .slash-item:hover, .slash-item.active { background: var(--bg-surface-hover); }
</style>`;
    const issues = lintSingleActiveMenuItem('src/lib/Composer.svelte', badMenu);
    expect(issues.every((i) => i.rule === 'interaction/single-active-menu-item')).toBe(true);
    expect(issues.length).toBe(3);
  });

  test('enforces canonical --z-* ladder and bans ad-hoc hardcoded overlay z-index (Rule 24)', () => {
    const invertedCss = `:root { --z-fade: 10; --z-jump: 25; --z-chrome: 20; --z-composer: 22; }`;
    const badComp = [{ file: 'src/lib/UsagePopover.svelte', content: '<style>.usage-pop-wrap { z-index: 95; }</style>' }];
    const issues = lintZIndexHierarchy(invertedCss, badComp);
    expect(issues.every((i) => i.rule === 'layout/z-index-layer-hierarchy')).toBe(true);
    expect(issues.some((i) => i.message.includes('inversion'))).toBe(true);
    expect(issues.some((i) => i.message.includes('z-index: 95'))).toBe(true);
  });

  test('enforces opaque-elevated popovers, overscroll containment, integer radii & clean dividers (Rule 25)', () => {
    const badCss = `:root { --glass-popover-bg: rgba(28, 28, 30, 0.88); }`;
    const badComp = [
      {
        file: 'src/lib/Composer.svelte',
        content: `
<GlassSurface class="slash-menu" shadow="float"><div class="menu-scroll"></div></GlassSurface>
<style>
  .menu-scroll { overflow-y: auto; border-radius: 5.5px; }
  .cfg-back { border-radius: 8px; border-bottom: 1px solid var(--border); }
</style>`,
      },
    ];
    const issues = lintPopoverCraftDiscipline(badCss, badComp);
    expect(issues.every((i) => i.rule === 'surface/popover-craft-discipline')).toBe(true);
    expect(issues.length).toBe(5);
  });

  test('forbids trailing ellipsis clutter in i18n copy and bare … placeholders in markup (Rule 26)', () => {
    const badCopy = `export const en = { workingHint: 'Working…', thinkingActive: 'Thinking...', ok: 'Ready' };`;
    const badMarkup = [{ file: 'src/lib/ImageLightbox.svelte', content: `<div class="loading">…</div>` }];
    const issues = lintNoEllipsisClutter('src/lib/i18n.svelte.ts', badCopy, badMarkup);
    expect(issues.every((i) => i.rule === 'copy/no-trailing-ellipsis-clutter')).toBe(true);
    expect(issues.length).toBe(3);
  });

  test('forbids global button:active wobble and hover scale-up bloat (Rule 27)', () => {
    const badAppCss = `button:not(.lg-surface):active { transform: scale(0.965); }`;
    const badGlass = `<style>.lg-act:hover:not(:disabled) { transform: scale(1.022); }</style>`;
    const issues = lintNoGlobalButtonScale(badAppCss, badGlass);
    expect(issues.every((i) => i.rule === 'interaction/no-global-button-scale')).toBe(true);
    expect(issues.length).toBe(2);
  });

  test('enforces editorial polish: un-underlined H1, vertical find chevrons, tabular-nums & var(--scrim) (Rule 28)', () => {
    const issues = lintEditorialPolish({
      markdown: `<style>.md-h1 { border-bottom: 1px solid var(--border); }</style>`,
      messageList: `
<GlassSurface class="find-bar"><Icon name="chevron-left" size={12} /><Icon name="chevron-right" size={12} /></GlassSurface>
<style>
  .row-wrap.is-find-hit { margin: 0 -10px; }
  .find-count { color: var(--text-muted); }
  .steps-ratio { color: var(--text-faint); }
</style>`,
      sidebar: `<style>.sidebar { backdrop-filter: blur(22px); } .row-meta { color: var(--text-faint); }</style>`,
      app: `<div class="shell is-recessed"></div>`,
      modals: [{ file: 'src/lib/AppearanceModal.svelte', content: `<style>.ap-backdrop { background: rgba(0, 0, 0, 0.24); }</style>` }],
    });
    expect(issues.every((i) => i.rule === 'typography/editorial-polish-discipline')).toBe(true);
    expect(issues.length).toBe(9);
  });

  test('enforces InspectorDrawer overscroll containment, tabular-nums diff stats, highlighter & two-step discard (Rule 29)', () => {
    const badInspector = `
<script>const diff = raw;</script>
<style>
  .insp-body { overflow-y: auto; }
  .insp-file-list { overflow-y: auto; }
  .diff-pre { overflow: auto; }
  .insp-log-pre { overflow: auto; }
  .git-totals { color: var(--green); }
  .insp-file-stats { color: var(--red); }
</style>
`;
    const issues = lintInspectorDrawerDiscipline(badInspector);
    expect(issues.every((i) => i.rule === 'inspector/drawer-and-diff-discipline')).toBe(true);
    expect(issues.length).toBe(8);
  });

  test('enforces Antigravity 2.0 feature-parity surface across App, Sidebar, Composer, Settings & IPC (Rule 30)', () => {
    const issues = lintAgyFeatureParity({
      app: '<main></main>',
      sidebar: '<aside></aside>',
      composer: '<textarea></textarea>',
      appearance: '<div></div>',
      ipc: 'export const ipc = {};',
    });
    expect(issues.every((i) => i.rule === 'agy/feature-parity-surface-gate')).toBe(true);
    expect(issues.length).toBe(17);
  });

  test('enforces Codex editorial tool rail discipline: zero row spam, semantic formatter, collapsed default & opaque top fade (Rule 31)', () => {
    const badMsg = `
<script>const isGroupOpen = (id, tools) => tools.some((t) => t.status === 'failed');</script>
<span class="rail-hint">3 lines</span><button class="rail-open-log">Log</button>
<GlassSurface variant="orb" class="jump-bottom"></GlassSurface>
`;
    const badCss = `:root { --canvas-fade-top: linear-gradient(to bottom, var(--bg-canvas) 0%, transparent 100%); }`;
    const issues = lintEditorialToolRail(badMsg, '', badCss);
    expect(issues.every((i) => i.rule === 'conversation/editorial-tool-rail-discipline')).toBe(true);
    expect(issues.length).toBe(6);
  });

  test('enforces Codex Desktop / AGY slash menu craft: sans-serif labels, monochrome icons, chevrons & 36px rows (Rule 32)', () => {
    const badComposer = `
<span class="slash-cmd mono">/new</span>
<style>.slash-item { min-height: 28px; }</style>
`;
    const issues = lintCodexSlashMenuCraft(badComposer);
    expect(issues.every((i) => i.rule === 'composer/codex-slash-menu-craft')).toBe(true);
    expect(issues.length).toBe(3);
  });

  test('current AirCursor workspace passes all 32 design-system rules with 0 issues', () => {
    const issues = runUiLint(process.cwd());
    expect(issues).toEqual([]);
  });
});
