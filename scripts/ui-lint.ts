#!/usr/bin/env bun
/**
 * AirCursor UI Design-System Linter (`bun run lint`)
 *
 * Enforces the Codex Desktop 5-step typography, Cursor 3-tier icon grid & macOS Tahoe UI spec (30 rules):
 *  1. typography/no-raw-font-size      — All component font-size values must use canonical `var(--fs-*)`
 *  2. typography/canonical-scale       — Only canonical `--fs-*` / `--lh-*` tokens may be used
 *  3. typography/min-12px-floor        — No `--fs-*` definition below 12px (zero illegible 10/11px text)
 *  4. typography/exact-token-values    — Exact integer Codex 5-step scale locked in `src/app.css` (12/14/15/17/20px)
 *  5. typography/no-raw-font-family    — Native `-apple-system` / `ui-monospace` stacks in `app.css`; token-only in `.svelte`
 *  6. typography/paired-line-height    — Every component `font-size: var(--fs-X)` pairs with `line-height: var(--lh-X)`
 *  7. typography/font-weight-scale     — Component font-weight restricted to 400 | 500 | 600 | inherit
 *  8. color/no-raw-hex-in-components   — Zero hardcoded hex colors in component `<style>` blocks
 *  9. icons/no-ascii-ui-glyphs         — Forbid raw ASCII/Unicode UI chrome glyphs (use crisp SVGs)
 * 10. a11y/focus-visible-discipline    — Forbid bare `:focus` outlines on interactive controls
 * 11. layout/chrome-axis-alignment     — Verify traffic lights, sidebar chrome & main chrome share y-axis
 * 12. typography/composer-content-parity — Enforce composer input, assistant prose, and user bubble all use `--fs-content`
 * 13. layout/sidebar-title-alignment   — Enforce left-alignment between sidebar Project names and Session titles
 * 14. icons/canonical-size-scale       — Lock 3-tier Cursor/Codex icon sizes (12 / 14 / 16px) in CSS & all `<Icon>`/`<CliIcon>`
 * 15. icons/uniform-stroke-width       — Restrict vector icon strokes in `Icon.svelte` / `CliIcon.svelte` to 1.35 | 1.65
 * 16. conversation/no-status-dots          — Forbid traffic-light status dots & heavy filled summary cards in conversation stream
 * 17. conversation/trace-editorial-discipline — Enforce flush-left trace alignment, text-only hover & .shimmer-text active sweep
 * 18. conversation/tool-rail-monochrome-icons — Enforce 14px monochrome outline icons on all 6 ToolKinds, edit regex & approval/file icons
 * 19. conversation/steps-and-media-discipline — Enforce dot-free Steps checklist, image thumbnails + lightbox, Quote, Retry & ⌘F find
 * 20. composer/agent-surface-parity           — Enforce @ file mentions, / local Skills, running Queue, Mode selector & ↑ prompt history
 * 21. brand/macos-dock-icon-hig-grid          — Enforce Apple 824/1024 macOS Dock squircle grid, tight web favicon crop & exact PNG/ICNS assets
 * 22. surface/no-scroll-on-glass-surface      — Forbid overflow scrolling directly on <GlassSurface> (prevents scrolling .lg-rim double-border & text clipping)
 * 23. interaction/single-active-menu-item     — Forbid dual :hover + .active/.selected highlight rules & enforce onmouseenter + scrollIntoView in listboxes
 * 24. layout/z-index-layer-hierarchy          — Enforce canonical --z-* ladder & monotonic overlay stacking (jump < chrome < composer < floating < popover < modal < lightbox < hud)
 * 25. surface/popover-craft-discipline        — Enforce opaque-elevated variant="menu" popovers, overscroll-behavior: contain, integer radii & clean dividers
 * 26. copy/no-trailing-ellipsis-clutter       — Forbid trailing … / ... on status, loading, placeholder & action copy and bare … placeholders in markup
 * 27. interaction/no-global-button-scale      — Forbid global button:active scale wobble & hover scale-up bloat on GlassSurface buttons
 * 28. typography/editorial-polish-discipline  — Enforce un-underlined chat H1, vertical find chevrons, tabular-nums counters, var(--scrim) & zero window-recess blur
 * 29. inspector/drawer-and-diff-discipline    — Enforce InspectorDrawer overscroll containment, tabular-nums diff stats, syntax-highlighted unified diff & two-step discard guard
 * 30. agy/feature-parity-surface-gate         — Enforce Antigravity 2.0 parity surface: Inspector (Changes/Logs/Artifacts), 4-tab Settings (Customizations/Automations/Width/Notifications), Pin/Archive/Fork & grouped @ mentions
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

export interface LintIssue {
  file: string;
  line: number;
  rule: string;
  message: string;
}

/** Exact integer Codex Desktop 5-step typography spec (Code/Meta 12, UI 14, Content/Input 15, H2 17, H1/Welcome 20). */
export const EXACT_FS_SPEC: Record<string, string> = {
  '--fs-code': '12px',
  '--fs-ui': '14px',
  '--fs-content': '15px',
  '--fs-h2': '17px',
  '--fs-h1': '20px',
};

export const EXACT_LH_SPEC: Record<string, string> = {
  '--lh-code': '18px',
  '--lh-ui': '20px',
  '--lh-content': '24px',
  '--lh-h2': '24px',
  '--lh-h1': '28px',
};

export const EXACT_ICON_SPEC: Record<string, string> = {
  '--icon-xs': '12px',
  '--icon-sm': '14px',
  '--icon-md': '16px',
};

export const CANONICAL_FS_TOKENS = new Set(Object.keys(EXACT_FS_SPEC));
export const CANONICAL_LH_TOKENS = new Set(Object.keys(EXACT_LH_SPEC));
export const CANONICAL_ICON_TOKENS = new Set(Object.keys(EXACT_ICON_SPEC));
export const ALLOWED_ICON_SIZES = new Set([12, 14, 16]);
export const ALLOWED_ICON_STROKES = new Set(['1.35', '1.65']);

const ALLOWED_WEIGHTS = new Set(['400', '500', '600', 'inherit']);
const ALLOWED_FONT_FAMILY_VALUES = new Set(['var(--font-sans)', 'var(--font-mono)', 'inherit']);
const FORBIDDEN_UI_GLYPHS = /[▸▾›‹⌄↗↓✓×]/;

function lineOfOffset(content: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < content.length; i++) {
    if (content.charCodeAt(i) === 10) line++;
  }
  return line;
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '));
}

export function lintCssTokensFile(file: string, content: string): LintIssue[] {
  const issues: LintIssue[] = [];
  const clean = stripCssComments(content);

  const seenFs = new Map<string, { val: string; line: number }>();
  const seenLh = new Map<string, { val: string; line: number }>();

  // Rules 2, 3, 4: Check all `--fs-*` definitions against canonical Codex/AGY spec
  for (const m of clean.matchAll(/(--fs-[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    const token = m[1];
    const val = m[2].trim();
    const line = lineOfOffset(clean, m.index ?? 0);
    seenFs.set(token, { val, line });
    if (!CANONICAL_FS_TOKENS.has(token)) {
      issues.push({
        file,
        line,
        rule: 'typography/canonical-scale',
        message: `Non-canonical font-size token "${token}" defined in ${file}. Allowed: ${[...CANONICAL_FS_TOKENS].join(', ')}`,
      });
      continue;
    }
    const px = val.match(/^(\d+(?:\.\d+)?)px$/i);
    if (px && Number(px[1]) < 12) {
      issues.push({
        file,
        line,
        rule: 'typography/min-12px-floor',
        message: `Font token "${token}: ${val}" is below the 12px legibility floor.`,
      });
    }
    const expected = EXACT_FS_SPEC[token];
    if (expected && val !== expected) {
      issues.push({
        file,
        line,
        rule: 'typography/exact-token-values',
        message: `Font token "${token}" must be "${expected}" (Codex 5-step integer spec), got "${val}".`,
      });
    }
  }

  for (const m of clean.matchAll(/(--lh-[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    const token = m[1];
    const val = m[2].trim();
    const line = lineOfOffset(clean, m.index ?? 0);
    seenLh.set(token, { val, line });
    if (!CANONICAL_LH_TOKENS.has(token)) {
      issues.push({
        file,
        line,
        rule: 'typography/canonical-scale',
        message: `Non-canonical line-height token "${token}" defined in ${file}.`,
      });
      continue;
    }
    const expected = EXACT_LH_SPEC[token];
    if (expected && val !== expected) {
      issues.push({
        file,
        line,
        rule: 'typography/exact-token-values',
        message: `Line-height token "${token}" must be "${expected}", got "${val}".`,
      });
    }
  }

  // Ensure full token table exists when checking a complete app.css (detects missing tokens)
  if (seenFs.size > 0 && seenLh.size > 0) {
    for (const [token, expected] of Object.entries(EXACT_FS_SPEC)) {
      if (!seenFs.has(token)) {
        issues.push({
          file,
          line: 1,
          rule: 'typography/exact-token-values',
          message: `Missing canonical font-size token "${token}: ${expected}".`,
        });
      }
    }
    for (const [token, expected] of Object.entries(EXACT_LH_SPEC)) {
      if (!seenLh.has(token)) {
        issues.push({
          file,
          line: 1,
          rule: 'typography/exact-token-values',
          message: `Missing canonical line-height token "${token}: ${expected}".`,
        });
      }
    }
    const seenIcon = new Map<string, string>();
    for (const m of clean.matchAll(/(--icon-[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
      const token = m[1];
      const val = m[2].trim();
      const line = lineOfOffset(clean, m.index ?? 0);
      seenIcon.set(token, val);
      if (!CANONICAL_ICON_TOKENS.has(token)) {
        issues.push({
          file,
          line,
          rule: 'icons/canonical-size-scale',
          message: `Non-canonical icon token "${token}" defined in ${file}. Allowed: ${[...CANONICAL_ICON_TOKENS].join(', ')}.`,
        });
      } else if (EXACT_ICON_SPEC[token] !== val) {
        issues.push({
          file,
          line,
          rule: 'icons/canonical-size-scale',
          message: `Icon token "${token}" must be "${EXACT_ICON_SPEC[token]}" (Cursor/Codex 3-tier spec), got "${val}".`,
        });
      }
    }
    for (const [token, expected] of Object.entries(EXACT_ICON_SPEC)) {
      if (!seenIcon.has(token)) {
        issues.push({
          file,
          line: 1,
          rule: 'icons/canonical-size-scale',
          message: `Missing canonical icon token "${token}: ${expected}".`,
        });
      }
    }
  }

  // Rule 5: Native macOS font stacks in app.css (`-apple-system` first for SF Pro optical sizing, `ui-monospace` first for SF Mono)
  const sansMatch = clean.match(/--font-sans\s*:\s*([^;]+);/i);
  if (sansMatch) {
    const val = sansMatch[1].trim();
    if (!val.startsWith('-apple-system')) {
      issues.push({
        file,
        line: lineOfOffset(clean, sansMatch.index ?? 0),
        rule: 'typography/no-raw-font-family',
        message: `--font-sans must begin with "-apple-system" to preserve macOS SF Pro optical sizing (got "${val}").`,
      });
    }
  }
  const monoMatch = clean.match(/--font-mono\s*:\s*([^;]+);/i);
  if (monoMatch) {
    const val = monoMatch[1].trim();
    if (!val.startsWith('ui-monospace')) {
      issues.push({
        file,
        line: lineOfOffset(clean, monoMatch.index ?? 0),
        rule: 'typography/no-raw-font-family',
        message: `--font-mono must begin with "ui-monospace" for native macOS SF Mono (got "${val}").`,
      });
    }
  }

  for (const m of clean.matchAll(/var\(\s*(--(?:fs|lh)-[a-z0-9-]+)\s*\)/gi)) {
    const token = m[1];
    const line = lineOfOffset(clean, m.index ?? 0);
    const valid = token.startsWith('--fs-')
      ? CANONICAL_FS_TOKENS.has(token)
      : CANONICAL_LH_TOKENS.has(token);
    if (!valid) {
      issues.push({
        file,
        line,
        rule: 'typography/canonical-scale',
        message: `Deprecated or off-scale typography token "${token}".`,
      });
    }
  }

  return issues;
}

export function lintSvelteFile(file: string, content: string): LintIssue[] {
  const issues: LintIssue[] = [];

  for (const styleMatch of content.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    const styleStart = (styleMatch.index ?? 0) + styleMatch[0].indexOf('>') + 1;
    const rawCss = styleMatch[1];
    const css = stripCssComments(rawCss);

    // Rules 1 & 2: font-size must be a canonical var(--fs-*)
    for (const m of css.matchAll(/\bfont-size\s*:\s*([^;}\n]+)/gi)) {
      const val = m[1].trim();
      const line = lineOfOffset(content, styleStart + (m.index ?? 0));
      const varMatch = val.match(/^var\(\s*(--fs-[a-z0-9-]+)\s*\)$/i);
      if (!varMatch) {
        issues.push({
          file,
          line,
          rule: 'typography/no-raw-font-size',
          message: `Raw font-size "${val}" is forbidden. Use one of: ${[...CANONICAL_FS_TOKENS].join(', ')}.`,
        });
      } else if (!CANONICAL_FS_TOKENS.has(varMatch[1])) {
        issues.push({
          file,
          line,
          rule: 'typography/canonical-scale',
          message: `Non-canonical font-size token "${varMatch[1]}". Use one of: ${[...CANONICAL_FS_TOKENS].join(', ')}.`,
        });
      }
    }

    // Rule 2: line-height var(--lh-*) must be canonical
    for (const m of css.matchAll(/var\(\s*(--lh-[a-z0-9-]+)\s*\)/gi)) {
      const token = m[1];
      if (!CANONICAL_LH_TOKENS.has(token)) {
        const line = lineOfOffset(content, styleStart + (m.index ?? 0));
        issues.push({
          file,
          line,
          rule: 'typography/canonical-scale',
          message: `Non-canonical line-height token "${token}".`,
        });
      }
    }

    // Rule 5: No raw font-family declarations in component styles
    for (const m of css.matchAll(/\bfont-family\s*:\s*([^;}\n]+)/gi)) {
      const val = m[1].trim();
      if (!ALLOWED_FONT_FAMILY_VALUES.has(val)) {
        const line = lineOfOffset(content, styleStart + (m.index ?? 0));
        issues.push({
          file,
          line,
          rule: 'typography/no-raw-font-family',
          message: `Raw font-family "${val}" is forbidden in components. Use var(--font-sans) or var(--font-mono).`,
        });
      }
    }

    // Rule 6: Every declaration block with font-size: var(--fs-X) must pair line-height: var(--lh-X)
    for (const block of css.matchAll(/\{([^{}]+)\}/g)) {
      const body = block[1];
      const fsMatch = body.match(/\bfont-size\s*:\s*var\(\s*--fs-([a-z0-9-]+)\s*\)/i);
      if (!fsMatch) continue;
      const step = fsMatch[1];
      if (!CANONICAL_FS_TOKENS.has(`--fs-${step}`)) continue;
      const lhMatch = body.match(/\bline-height\s*:\s*var\(\s*--lh-([a-z0-9-]+)\s*\)/i);
      if (!lhMatch || lhMatch[1] !== step) {
        const line = lineOfOffset(content, styleStart + (block.index ?? 0));
        issues.push({
          file,
          line,
          rule: 'typography/paired-line-height',
          message: `"font-size: var(--fs-${step})" must be paired with "line-height: var(--lh-${step})" in the same rule block.`,
        });
      }
    }

    // Rule 7: font-weight strictly 400 | 500 | 600 | inherit
    for (const m of css.matchAll(/\bfont-weight\s*:\s*([^;}\n]+)/gi)) {
      const val = m[1].trim();
      if (!ALLOWED_WEIGHTS.has(val)) {
        const line = lineOfOffset(content, styleStart + (m.index ?? 0));
        issues.push({
          file,
          line,
          rule: 'typography/font-weight-scale',
          message: `Disallowed font-weight "${val}". Use 400, 500, or 600.`,
        });
      }
    }

    // Rule 8: No hardcoded hex colors in component styles
    for (const m of css.matchAll(/#[0-9a-f]{3,8}\b/gi)) {
      const line = lineOfOffset(content, styleStart + (m.index ?? 0));
      issues.push({
        file,
        line,
        rule: 'color/no-raw-hex-in-components',
        message: `Hardcoded color "${m[0]}" in component <style>. Define a semantic CSS variable in src/app.css.`,
      });
    }

    // Rule 10: Forbid bare :focus outline rings (use :focus-visible instead)
    for (const m of css.matchAll(/:focus(?!-visible|-within)\b[^{]*\{([^}]*)\}/gi)) {
      const body = m[1];
      if (/outline\s*:\s*(?!none\b|0\b)/i.test(body)) {
        const line = lineOfOffset(content, styleStart + (m.index ?? 0));
        issues.push({
          file,
          line,
          rule: 'a11y/focus-visible-discipline',
          message: `Use ":focus-visible" instead of bare ":focus" for visible outlines so mouse clicks do not leave a focus ring.`,
        });
      }
    }
  }

  // Strip <script> and <style> to inspect Svelte template markup
  const templateOnly = content
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));

  // Rules 1 & 5 (inline styles): forbid raw font-size / font-family inside inline style attributes
  for (const m of templateOnly.matchAll(/style\s*=\s*"([^"]*)"/gi)) {
    if (/\bfont-size\s*:/i.test(m[1])) {
      const line = lineOfOffset(content, m.index ?? 0);
      issues.push({
        file,
        line,
        rule: 'typography/no-raw-font-size',
        message: `Inline font-size in template style attribute is forbidden.`,
      });
    }
    if (/\bfont-family\s*:/i.test(m[1])) {
      const line = lineOfOffset(content, m.index ?? 0);
      issues.push({
        file,
        line,
        rule: 'typography/no-raw-font-family',
        message: `Inline font-family in template style attribute is forbidden.`,
      });
    }
  }

  // Rule 9: forbid ASCII/Unicode UI chrome arrows/chevrons in markup text
  for (const m of templateOnly.matchAll(new RegExp(FORBIDDEN_UI_GLYPHS.source, 'g'))) {
    const line = lineOfOffset(content, m.index ?? 0);
    issues.push({
      file,
      line,
      rule: 'icons/no-ascii-ui-glyphs',
      message: `Avoid raw UI glyph "${m[0]}" in template markup — render a crisp inline SVG instead.`,
    });
  }

  // Rule 14: enforce canonical 3-tier Cursor/Codex icon sizes (12 / 14 / 16px) on every <Icon> and <CliIcon>
  for (const m of templateOnly.matchAll(/<(?:Icon|CliIcon)\b[^>]*\bsize=\{\s*([0-9.]+)\s*\}/g)) {
    const sizeVal = Number(m[1]);
    if (!ALLOWED_ICON_SIZES.has(sizeVal)) {
      const line = lineOfOffset(content, m.index ?? 0);
      issues.push({
        file,
        line,
        rule: 'icons/canonical-size-scale',
        message: `Disallowed icon size={${m[1]}}. Use canonical 3-tier scale: 12, 14, or 16.`,
      });
    }
  }

  // Rules 14 & 15 (icon registries): lock default size & stroke-width in Icon.svelte / CliIcon.svelte
  if (file.endsWith('Icon.svelte')) {
    const defMatch = content.match(/\bsize\s*=\s*([0-9.]+)/);
    if (defMatch && !ALLOWED_ICON_SIZES.has(Number(defMatch[1]))) {
      issues.push({
        file,
        line: lineOfOffset(content, defMatch.index ?? 0),
        rule: 'icons/canonical-size-scale',
        message: `Icon registry default size=${defMatch[1]} must be 12, 14, or 16.`,
      });
    }
    for (const m of content.matchAll(/\bstroke-width="([^"]+)"/g)) {
      if (!ALLOWED_ICON_STROKES.has(m[1])) {
        issues.push({
          file,
          line: lineOfOffset(content, m.index ?? 0),
          rule: 'icons/uniform-stroke-width',
          message: `Disallowed icon stroke-width="${m[1]}". Use uniform 1.35 (outline) or 1.65 (emphasis).`,
        });
      }
    }
  }

  // Rule 16 (template + style quick guard when lintSvelteFile is invoked directly on VirtualMessageList.svelte)
  if (file.endsWith('VirtualMessageList.svelte')) {
    issues.push(...lintConversationNoStatusDots(file, content, templateOnly));
  }

  return issues;
}

export function lintI18nFile(file: string, content: string): LintIssue[] {
  const issues: LintIssue[] = [];
  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trimStart().startsWith('//')) continue;
    const match = line.match(FORBIDDEN_UI_GLYPHS);
    if (match) {
      issues.push({
        file,
        line: i + 1,
        rule: 'icons/no-ascii-ui-glyphs',
        message: `Avoid raw UI chrome glyph "${match[0]}" in i18n copy — pair plain text with a crisp vector SVG icon.`,
      });
    }
  }
  return issues;
}

export function lintChromeAxisAlignment(
  tauriConfText: string,
  appCssText: string,
  appSvelteText: string
): LintIssue[] {
  const issues: LintIssue[] = [];

  let trafficY: number | null = null;
  try {
    const parsed = JSON.parse(tauriConfText);
    const y = parsed?.app?.windows?.[0]?.trafficLightPosition?.y;
    if (typeof y === 'number') trafficY = y;
  } catch {
    issues.push({
      file: 'src-tauri/tauri.conf.json',
      line: 1,
      rule: 'layout/chrome-axis-alignment',
      message: 'Failed to parse src-tauri/tauri.conf.json.',
    });
    return issues;
  }

  const chromeHMatch = appCssText.match(/--chrome-height\s*:\s*(\d+(?:\.\d+)?)px/);
  const sidebarWrapPadMatch = appSvelteText.match(
    /\.sidebar-wrap\s*\{[^}]*padding\s*:\s*(\d+(?:\.\d+)?)px/s
  );
  const sidebarChromeHMatch = appSvelteText.match(
    /\.sidebar-chrome\s*\{[^}]*height\s*:\s*(\d+(?:\.\d+)?)px/s
  );

  if (trafficY === null || !chromeHMatch || !sidebarWrapPadMatch || !sidebarChromeHMatch) {
    issues.push({
      file: 'src/App.svelte',
      line: 1,
      rule: 'layout/chrome-axis-alignment',
      message:
        'Missing trafficLightPosition.y, --chrome-height, .sidebar-wrap padding, or .sidebar-chrome height for horizontal alignment check.',
    });
    return issues;
  }

  // Verified macOS tao formula: traffic light centerFromTop = y - 2.0px
  const trafficCenterY = trafficY - 2;
  const mainChromeCenterY = Number(chromeHMatch[1]) / 2;
  const sidebarChromeCenterY =
    Number(sidebarWrapPadMatch[1]) + 1 + Number(sidebarChromeHMatch[1]) / 2;

  if (Math.abs(trafficCenterY - mainChromeCenterY) > 0.5) {
    issues.push({
      file: 'src-tauri/tauri.conf.json',
      line: 1,
      rule: 'layout/chrome-axis-alignment',
      message: `Traffic light center (${trafficCenterY}px) does not match .main-chrome center (${mainChromeCenterY}px).`,
    });
  }
  if (Math.abs(trafficCenterY - sidebarChromeCenterY) > 0.5) {
    issues.push({
      file: 'src/App.svelte',
      line: 1,
      rule: 'layout/chrome-axis-alignment',
      message: `Traffic light center (${trafficCenterY}px) does not match .sidebar-chrome center (${sidebarChromeCenterY}px).`,
    });
  }

  return issues;
}

/** Rule 12: Composer input, assistant prose, and user message bubble must all use `--fs-content` / `--lh-content`. */
export function lintComposerContentParity(
  composerText: string,
  markdownText: string,
  messageListText: string
): LintIssue[] {
  const issues: LintIssue[] = [];
  const checks: Array<{ file: string; text: string; selector: string; pattern: RegExp }> = [
    {
      file: 'src/lib/Composer.svelte',
      text: composerText,
      selector: '.composer-input',
      pattern: /\.composer-input\s*\{([^}]+)\}/s,
    },
    {
      file: 'src/lib/LiteMarkdown.svelte',
      text: markdownText,
      selector: '.md',
      pattern: /(?:^|[\n\s])\.md\s*\{([^}]+)\}/s,
    },
    {
      file: 'src/lib/VirtualMessageList.svelte',
      text: messageListText,
      selector: '.user-text',
      pattern: /\.user-text\s*\{([^}]+)\}/s,
    },
  ];

  for (const { file, text, selector, pattern } of checks) {
    const m = text.match(pattern);
    if (!m) {
      issues.push({
        file,
        line: 1,
        rule: 'typography/composer-content-parity',
        message: `Missing "${selector}" rule required for composer/content font-size parity check.`,
      });
      continue;
    }
    const body = m[1];
    const hasFs = /\bfont-size\s*:\s*var\(\s*--fs-content\s*\)/i.test(body);
    const hasLh = /\bline-height\s*:\s*var\(\s*--lh-content\s*\)/i.test(body);
    if (!hasFs || !hasLh) {
      issues.push({
        file,
        line: lineOfOffset(text, m.index ?? 0),
        rule: 'typography/composer-content-parity',
        message: `"${selector}" must use font-size: var(--fs-content) and line-height: var(--lh-content) to stay matched with chat prose.`,
      });
    }
  }

  return issues;
}

function parsePxToken(val: string): number | null {
  const trimmed = val.trim();
  if (trimmed === '0') return 0;
  const m = trimmed.match(/^(-?\d+(?:\.\d+)?)px$/i);
  return m ? Number(m[1]) : null;
}

function parseBoxLeftPx(body: string, prop: 'padding' | 'margin'): number | null {
  let left: number | null = null;
  for (const m of body.matchAll(new RegExp(`\\b(${prop}|${prop}-left)\\s*:\\s*([^;}\\n]+)`, 'gi'))) {
    const name = m[1].toLowerCase();
    const raw = m[2].trim();
    if (name === `${prop}-left`) {
      const px = parsePxToken(raw);
      if (px !== null) left = px;
    } else {
      const parts = raw.split(/\s+/);
      const token = parts.length === 1 ? parts[0] : parts.length === 4 ? parts[3] : parts[1];
      const px = token ? parsePxToken(token) : null;
      if (px !== null) left = px;
    }
  }
  return left;
}

function parseGapPx(body: string): number | null {
  const m = body.match(/\b(?:column-)?gap\s*:\s*([^;}\n]+)/i);
  if (!m) return null;
  const parts = m[1].trim().split(/\s+/);
  return parsePxToken(parts[parts.length - 1]);
}

/** Rule 13: Sidebar Project names and Session titles (both under Projects and standalone) must share the exact same left x-axis. */
export function lintSidebarTitleAlignment(sidebarText: string): LintIssue[] {
  const issues: LintIssue[] = [];
  const styleMatch = sidebarText.match(/<style\b[^>]*>([\s\S]*?)<\/style>/i);
  const css = stripCssComments(styleMatch ? styleMatch[1] : sidebarText);

  const projectHead = css.match(/(?:^|[\s}])\.project-head\s*\{([^}]+)\}/);
  const sessionRow = css.match(/(?:^|[\s}])\.session-row\s*\{([^}]+)\}/);
  if (!projectHead || !sessionRow) {
    issues.push({
      file: 'src/lib/Sidebar.svelte',
      line: 1,
      rule: 'layout/sidebar-title-alignment',
      message: 'Missing ".project-head" or ".session-row" rule required for sidebar title left-alignment check.',
    });
    return issues;
  }

  const projectPadLeft = parseBoxLeftPx(projectHead[1], 'padding') ?? 0;
  const projectMarginLeft = parseBoxLeftPx(projectHead[1], 'margin') ?? 0;
  const projectGap = parseGapPx(projectHead[1]) ?? 0;
  const projectOffset = projectPadLeft + projectMarginLeft + projectGap;

  const sessionPadLeft = parseBoxLeftPx(sessionRow[1], 'padding') ?? 0;
  const sessionMarginLeft = parseBoxLeftPx(sessionRow[1], 'margin') ?? 0;
  const sessionGap = parseGapPx(sessionRow[1]) ?? 0;
  const sessionOffset = sessionPadLeft + sessionMarginLeft + sessionGap;

  let projectRowsIndent = 0;
  for (const m of css.matchAll(/(?:^|[,\s}])\.project-rows(?:\s*,[^{]*)?\s*\{([^}]+)\}/g)) {
    projectRowsIndent += (parseBoxLeftPx(m[1], 'padding') ?? 0) + (parseBoxLeftPx(m[1], 'margin') ?? 0);
  }

  const nestedRule = css.match(/(?:^|[\s}])\.session-row\.is-nested\s*\{([^}]+)\}/);
  const nestedPadLeft = nestedRule ? (parseBoxLeftPx(nestedRule[1], 'padding') ?? sessionPadLeft) : sessionPadLeft;
  const nestedMarginLeft = nestedRule ? (parseBoxLeftPx(nestedRule[1], 'margin') ?? sessionMarginLeft) : sessionMarginLeft;
  const nestedGap = nestedRule ? (parseGapPx(nestedRule[1]) ?? sessionGap) : sessionGap;
  const nestedOffset = projectRowsIndent + nestedPadLeft + nestedMarginLeft + nestedGap;

  if (Math.abs(projectOffset - sessionOffset) > 0.5) {
    issues.push({
      file: 'src/lib/Sidebar.svelte',
      line: 1,
      rule: 'layout/sidebar-title-alignment',
      message: `Session title left offset (${sessionOffset}px + icon) does not match Project name left offset (${projectOffset}px + icon).`,
    });
  }
  if (Math.abs(projectOffset - nestedOffset) > 0.5) {
    issues.push({
      file: 'src/lib/Sidebar.svelte',
      line: 1,
      rule: 'layout/sidebar-title-alignment',
      message: `Nested session title left offset (${nestedOffset}px + icon) does not match Project name left offset (${projectOffset}px + icon).`,
    });
  }

  return issues;
}

function stripTemplateRegions(content: string): string {
  return content
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));
}

function extractCssBody(content: string): { css: string; offset: number } {
  const m = content.match(/<style\b[^>]*>([\s\S]*?)<\/style>/i);
  if (!m) return { css: '', offset: 0 };
  return {
    css: stripCssComments(m[1]),
    offset: (m.index ?? 0) + m[0].indexOf('>') + 1,
  };
}

/** Rule 16: Forbid traffic-light status dots, tiny circular status pips, and heavy filled summary cards in the conversation stream. */
export function lintConversationNoStatusDots(
  file: string,
  content: string,
  templatePreStripped?: string
): LintIssue[] {
  const issues: LintIssue[] = [];
  const templateOnly = templatePreStripped ?? stripTemplateRegions(content);

  // 1. Template class guard (dot, dot-*, rail-dot-*, status-dot, bullet-dot, pip-*)
  for (const m of templateOnly.matchAll(
    /\bclass\s*=\s*"[^"]*(?:\bdot(?:-[a-z-]+)?\b|\brail-dot-[a-z-]+|\b(?:status|bullet)-dot\b|\bpip-[a-z-]+)[^"]*"/g
  )) {
    issues.push({
      file,
      line: lineOfOffset(content, m.index ?? 0),
      rule: 'conversation/no-status-dots',
      message: `Traffic-light status dot class ("${m[0]}") is forbidden in the conversation pane. Use plain editorial text, monochrome outline icons, or text shimmer.`,
    });
  }

  // 2. Template Unicode bullet/status-circle guard
  for (const m of templateOnly.matchAll(/[•●○🟢🔴🟡🔵⚪]/gu)) {
    issues.push({
      file,
      line: lineOfOffset(content, m.index ?? 0),
      rule: 'conversation/no-status-dots',
      message: `Raw bullet/status circle glyph "${m[0]}" is forbidden in the conversation stream markup.`,
    });
  }

  const { css, offset } = extractCssBody(content);
  if (!css) return issues;

  // 3. CSS token/selector guard: forbid var(--dot-*) and .dot / .rail-dot-* selectors
  for (const m of css.matchAll(/var\(\s*--dot-[a-z-]+\s*\)/gi)) {
    issues.push({
      file,
      line: lineOfOffset(content, offset + (m.index ?? 0)),
      rule: 'conversation/no-status-dots',
      message: `Status dot color token "${m[0]}" is forbidden in the conversation pane.`,
    });
  }
  for (const m of css.matchAll(/(?:^|[,\s}])\.(?:dot(?:-[a-z-]+)?|rail-dot-[a-z-]+|status-dot|bullet-dot)\b/g)) {
    issues.push({
      file,
      line: lineOfOffset(content, offset + (m.index ?? 0)),
      rule: 'conversation/no-status-dots',
      message: `Status dot CSS selector "${m[0].trim()}" is forbidden in the conversation pane.`,
    });
  }

  // 4. Tiny circular status-dot geometry guard (width/height <= 10px with border-radius: 50%/999px)
  for (const m of css.matchAll(/([^{}]+)\{([^{}]+)\}/g)) {
    const body = m[2];
    if (!/\bborder-radius\s*:\s*(?:50%|999px)(?=[;\s}]|$)/i.test(body)) continue;
    const w = body.match(/\bwidth\s*:\s*(\d+(?:\.\d+)?)px/i);
    const h = body.match(/\bheight\s*:\s*(\d+(?:\.\d+)?)px/i);
    if ((w && Number(w[1]) <= 10) || (h && Number(h[1]) <= 10)) {
      issues.push({
        file,
        line: lineOfOffset(content, offset + (m.index ?? 0)),
        rule: 'conversation/no-status-dots',
        message: `Small circular status dot ("${m[1].trim()}") <= 10px is forbidden in the conversation pane.`,
      });
    }
  }

  // 5. Hairline files-changed bar guard: .summary-bar must not regress into a filled rounded card box
  const summaryRule = css.match(/(?:^|[\s}])\.summary-bar\s*\{([^}]+)\}/);
  if (summaryRule) {
    const body = summaryRule[1];
    const bg = body.match(/\bbackground(?:-color)?\s*:\s*([^;}\n]+)/i);
    if (bg && !/^(?:transparent|none)$/i.test(bg[1].trim())) {
      issues.push({
        file,
        line: lineOfOffset(content, offset + (summaryRule.index ?? 0)),
        rule: 'conversation/no-status-dots',
        message: `".summary-bar" must stay a clean hairline row (transparent background), not a heavy filled card ("${bg[1].trim()}").`,
      });
    }
    const rad = body.match(/\bborder-radius\s*:\s*([^;}\n]+)/i);
    if (rad && parsePxToken(rad[1]) !== 0) {
      issues.push({
        file,
        line: lineOfOffset(content, offset + (summaryRule.index ?? 0)),
        rule: 'conversation/no-status-dots',
        message: `".summary-bar" must stay a flush hairline band without rounded card corners ("${rad[1].trim()}").`,
      });
    }
  }

  return issues;
}

/** Rule 17: Enforce Cursor / Codex / Antigravity editorial trace alignment, text-only hover & shimmer-text active state. */
export function lintConversationTraceDiscipline(messageListText: string): LintIssue[] {
  const file = 'src/lib/VirtualMessageList.svelte';
  const issues: LintIssue[] = [];
  const templateOnly = stripTemplateRegions(messageListText);
  const { css, offset } = extractCssBody(messageListText);

  const ruleBody = (selectorPattern: RegExp): { body: string; index: number } | null => {
    const m = css.match(selectorPattern);
    return m ? { body: m[1], index: m.index ?? 0 } : null;
  };

  // 1. Exact flush-left alignment between assistant prose and trace / summary rows
  const prose = ruleBody(/(?:^|[\s}])\.assistant-prose\s*\{([^}]+)\}/);
  const proseLeft = prose
    ? (parseBoxLeftPx(prose.body, 'padding') ?? 0) + (parseBoxLeftPx(prose.body, 'margin') ?? 0)
    : 0;
  for (const [name, pat] of [
    ['.activity-toggle', /(?:^|[\s}])\.activity-toggle\s*\{([^}]+)\}/],
    ['.summary-files-btn', /(?:^|[\s}])\.summary-files-btn\s*\{([^}]+)\}/],
    ['.working-hint', /(?:^|[\s}])\.working-hint\s*\{([^}]+)\}/],
  ] as const) {
    const found = ruleBody(pat);
    if (!found) {
      issues.push({
        file,
        line: 1,
        rule: 'conversation/trace-editorial-discipline',
        message: `Missing "${name}" CSS rule required for flush-left trace alignment check.`,
      });
      continue;
    }
    const left = (parseBoxLeftPx(found.body, 'padding') ?? 0) + (parseBoxLeftPx(found.body, 'margin') ?? 0);
    if (Math.abs(left - proseLeft) > 0.5) {
      issues.push({
        file,
        line: lineOfOffset(messageListText, offset + found.index),
        rule: 'conversation/trace-editorial-discipline',
        message: `"${name}" left offset (${left}px) must align flush-left with ".assistant-prose" (${proseLeft}px).`,
      });
    }
  }

  // 2. Hover on collapsed trace/summary toggles must brighten text only (no background fill box)
  for (const [name, pat] of [
    ['.activity-toggle:hover', /(?:^|[\s}])\.activity-toggle:hover\s*\{([^}]+)\}/],
    ['.summary-files-btn:hover', /(?:^|[\s}])\.summary-files-btn:hover\s*\{([^}]+)\}/],
  ] as const) {
    const found = ruleBody(pat);
    if (!found) continue;
    const bg = found.body.match(/\bbackground(?:-color)?\s*:\s*([^;}\n]+)/i);
    if (bg && !/^(?:transparent|none)$/i.test(bg[1].trim())) {
      issues.push({
        file,
        line: lineOfOffset(messageListText, offset + found.index),
        rule: 'conversation/trace-editorial-discipline',
        message: `"${name}" must brighten text only without a gray hover box (found background: ${bg[1].trim()}).`,
      });
    }
  }

  // 3. Active states must use editorial .shimmer-text sweep, never pulsing dot animations
  if (!/(?:^|[\s}])\.shimmer-text\s*\{/.test(css) || !/@keyframes\s+text-shimmer\b/.test(css)) {
    issues.push({
      file,
      line: 1,
      rule: 'conversation/trace-editorial-discipline',
      message: 'Active conversation states must define ".shimmer-text" and "@keyframes text-shimmer".',
    });
  }
  const shimmerUses = [...templateOnly.matchAll(/\bshimmer-text\b/g)].length;
  if (shimmerUses < 4) {
    issues.push({
      file,
      line: 1,
      rule: 'conversation/trace-editorial-discipline',
      message: `Expected ".shimmer-text" on active thinking, tool group, tool row, and working hint (found ${shimmerUses} binding(s)).`,
    });
  }
  if (/\bis-pulsing\b/.test(templateOnly) || /\bis-pulsing\b|@keyframes\s+soft-pulse\b/.test(css)) {
    issues.push({
      file,
      line: 1,
      rule: 'conversation/trace-editorial-discipline',
      message: 'Pulsing dot animation ("is-pulsing" / "soft-pulse") is forbidden in the conversation pane; use ".shimmer-text".',
    });
  }

  return issues;
}

/** Rule 18: Enforce 14px monochrome outline icons for all 6 ToolKinds, valid Icon.svelte names, and Edit regex coverage. */
export function lintConversationToolIcons(
  messageListText: string,
  iconRegistryText?: string,
  toolFormatText?: string
): LintIssue[] {
  const file = 'src/lib/VirtualMessageList.svelte';
  const issues: LintIssue[] = [];
  const templateOnly = stripTemplateRegions(messageListText);
  const { css, offset } = extractCssBody(messageListText);

  // 1. Expanded tool rail icon must use 14px <Icon> with full ToolKind map (no Exclude<ToolKind, 'other'>)
  if (/Exclude\s*<\s*ToolKind\s*,\s*['"]other['"]\s*>/.test(messageListText)) {
    issues.push({
      file,
      line: 1,
      rule: 'conversation/tool-rail-monochrome-icons',
      message: 'TOOL_ICONS must map all ToolKinds including "other" (do not omit "other" or fall back to a dot).',
    });
  }
  const iconMapMatch = messageListText.match(/TOOL_ICONS\s*:\s*Record<ToolKind,\s*IconName>\s*=\s*\{([\s\S]*?)\};/);
  if (!iconMapMatch) {
    issues.push({
      file,
      line: 1,
      rule: 'conversation/tool-rail-monochrome-icons',
      message: 'Missing typed "TOOL_ICONS: Record<ToolKind, IconName>" covering all 6 tool kinds.',
    });
  } else {
    const entries = new Map<string, string>();
    for (const m of iconMapMatch[1].matchAll(/\b(shell|edit|read|search|web|other)\s*:\s*['"]([a-z0-9-]+)['"]/g)) {
      entries.set(m[1], m[2]);
    }
    for (const kind of ['shell', 'edit', 'read', 'search', 'web', 'other']) {
      if (!entries.has(kind)) {
        issues.push({
          file,
          line: lineOfOffset(messageListText, iconMapMatch.index ?? 0),
          rule: 'conversation/tool-rail-monochrome-icons',
          message: `TOOL_ICONS is missing monochrome icon mapping for tool kind "${kind}".`,
        });
      }
    }
    if (iconRegistryText) {
      const registered = new Set(
        [...iconRegistryText.matchAll(/\|\s*['"]([a-z0-9-]+)['"]/g)].map((m) => m[1])
      );
      for (const [kind, name] of entries) {
        if (!registered.has(name)) {
          issues.push({
            file,
            line: lineOfOffset(messageListText, iconMapMatch.index ?? 0),
            rule: 'conversation/tool-rail-monochrome-icons',
            message: `TOOL_ICONS.${kind} references unregistered icon "${name}" not found in Icon.svelte.`,
          });
        }
      }
      for (const req of ['code', 'shield', 'file']) {
        if (!registered.has(req)) {
          issues.push({
            file: 'src/lib/Icon.svelte',
            line: 1,
            rule: 'conversation/tool-rail-monochrome-icons',
            message: `Icon.svelte must export outline icon "${req}" for conversation trace/approval UI.`,
          });
        }
      }
    }
  }

  // 2. Verify .rail-kind-ico, .approval-head, and .file-row render 14px <Icon> elements
  const railSpan = templateOnly.match(/<span\b[^>]*class="[^"]*\brail-kind-ico\b[^"]*"[^>]*>([\s\S]*?)<\/span>/);
  if (!railSpan || !/<Icon\b[^>]*size=\{\s*14\s*\}/.test(railSpan[1])) {
    issues.push({
      file,
      line: railSpan ? lineOfOffset(messageListText, railSpan.index ?? 0) : 1,
      rule: 'conversation/tool-rail-monochrome-icons',
      message: 'Expanded tool rows (".rail-kind-ico") must render a 14px monochrome <Icon size={14} />.',
    });
  }
  const approvalHead = templateOnly.match(/<div\b[^>]*class="[^"]*\bapproval-head\b[^"]*"[^>]*>([\s\S]*?)<\/div>/);
  if (!approvalHead || !/<Icon\b[^>]*name="shield"[^>]*size=\{\s*14\s*\}/.test(approvalHead[1])) {
    issues.push({
      file,
      line: approvalHead ? lineOfOffset(messageListText, approvalHead.index ?? 0) : 1,
      rule: 'conversation/tool-rail-monochrome-icons',
      message: 'Approval header (".approval-head") must use <Icon name="shield" size={14} /> instead of a colored dot.',
    });
  }
  const fileRow = templateOnly.match(/<button\b[^>]*class="[^"]*\bfile-row\b[^"]*"[^>]*>([\s\S]*?)<\/button>/);
  if (!fileRow || !/<Icon\b[^>]*name="file"[^>]*size=\{\s*14\s*\}/.test(fileRow[1])) {
    issues.push({
      file,
      line: fileRow ? lineOfOffset(messageListText, fileRow.index ?? 0) : 1,
      rule: 'conversation/tool-rail-monochrome-icons',
      message: 'Changed-file rows (".file-row") must use <Icon name="file" size={14} />.',
    });
  }

  // 3. Verify TOOL_RULES / toolFormat 'edit' regex accurately classifies Edit / Edited / Write / Update / Updated labels
  const editRule =
    messageListText.match(/\[\s*['"]edit['"]\s*,\s*\/((?:\\.|[^/\\])+)\/([a-z]*)\s*\]/) ??
    toolFormatText?.match(/\bEDIT_RE\s*=\s*\/((?:\\.|[^/\\])+)\/([a-z]*)/);
  const editSource = messageListText.includes('TOOL_RULES') ? messageListText : (toolFormatText ?? messageListText);
  const editFile = messageListText.includes('TOOL_RULES') ? file : 'src/lib/toolFormat.ts';
  if (!editRule) {
    issues.push({
      file,
      line: 1,
      rule: 'conversation/tool-rail-monochrome-icons',
      message: 'Missing TOOL_RULES / EDIT_RE "edit" regex classifier.',
    });
  } else {
    try {
      const re = new RegExp(editRule[1], editRule[2]);
      for (const sample of ['Edit App.svelte', 'Edited App.svelte', 'Write main.rs', 'Update styles.css', 'Updated styles.css']) {
        if (!re.test(sample)) {
          issues.push({
            file: editFile,
            line: lineOfOffset(editSource, editRule.index ?? 0),
            rule: 'conversation/tool-rail-monochrome-icons',
            message: `TOOL_RULES "edit" regex failed to match "${sample}".`,
          });
        }
      }
    } catch {
      issues.push({
        file: editFile,
        line: lineOfOffset(editSource, editRule.index ?? 0),
        rule: 'conversation/tool-rail-monochrome-icons',
        message: 'TOOL_RULES "edit" regex failed to compile.',
      });
    }
  }

  // 4. Monochrome .rail-kind-ico palette discipline (neutral --text-* for idle/running; --red only for .kind-failed)
  for (const m of css.matchAll(/([^{}]*\.rail-kind-ico[^{}]*)\{([^}]+)\}/g)) {
    const sel = m[1].trim();
    const col = m[2].match(/\bcolor\s*:\s*([^;}\n]+)/i);
    if (!col) continue;
    const val = col[1].trim();
    const isFailed = sel.includes('.kind-failed');
    const allowed = isFailed ? /^var\(\s*--red\s*\)$/ : /^var\(\s*--text-(?:primary|secondary|muted|faint)\s*\)$/;
    if (!allowed.test(val)) {
      issues.push({
        file,
        line: lineOfOffset(messageListText, offset + (m.index ?? 0)),
        rule: 'conversation/tool-rail-monochrome-icons',
        message: `Tool rail icon "${sel}" must stay monochrome (${isFailed ? 'var(--red)' : 'var(--text-*)'}), got "${val}".`,
      });
    }
  }

  return issues;
}

/** Rule 19: Enforce dot-free Steps checklist (14px outline icons + shimmer), image thumbnails + lightbox, Quote, Retry & ⌘F search. */
export function lintConversationStepsAndMedia(
  messageListText: string,
  composerText: string
): LintIssue[] {
  const issues: LintIssue[] = [];
  const msgFile = 'src/lib/VirtualMessageList.svelte';
  const compFile = 'src/lib/Composer.svelte';
  const msgTpl = stripTemplateRegions(messageListText);
  const compTpl = stripTemplateRegions(composerText);

  // 1. Steps checklist structure: flush-left .steps-rail with 14px outline icons (check/close/circle) + shimmer on in_progress
  const stepIco = msgTpl.match(/<span\b[^>]*class="[^"]*\bstep-ico\b[^"]*"[^>]*>([\s\S]*?)<\/span>/);
  const hasStepIcons =
    stepIco &&
    /<Icon\b[^>]*size=\{\s*14\s*\}/.test(stepIco[1]) &&
    /['"]check['"]/.test(stepIco[1]) &&
    /['"]circle['"]/.test(stepIco[1]);
  if (!hasStepIcons) {
    issues.push({
      file: msgFile,
      line: 1,
      rule: 'conversation/steps-and-media-discipline',
      message: 'Steps checklist (".step-ico") must use 14px monochrome outline <Icon>s ("check" / "circle" / "close"), never status dots.',
    });
  }
  if (!/step\.status\s*===\s*['"]in_progress['"][^}]*shimmer-text/.test(msgTpl)) {
    issues.push({
      file: msgFile,
      line: 1,
      rule: 'conversation/steps-and-media-discipline',
      message: 'Active step ("in_progress") in Steps checklist must use ".shimmer-text".',
    });
  }

  // 2. Real image thumbnails + Lightbox in BOTH Conversation Pane and Composer
  if (!/<img\b[^>]*class="[^"]*\bimg-thumb\b/.test(msgTpl) || !/\bonPreviewImage\b/.test(msgTpl)) {
    issues.push({
      file: msgFile,
      line: 1,
      rule: 'conversation/steps-and-media-discipline',
      message: 'Conversation pane must render real <img> thumbnails (".img-thumb") wired to lightbox preview ("onPreviewImage").',
    });
  }
  if (!/<img\b[^>]*class="[^"]*\batt-thumb-img\b/.test(compTpl) || !/\bonPreviewImage\b/.test(compTpl)) {
    issues.push({
      file: compFile,
      line: 1,
      rule: 'conversation/steps-and-media-discipline',
      message: 'Composer must render real <img> thumbnails (".att-thumb-img") for image attachments wired to lightbox preview.',
    });
  }

  // 3. Core conversation interactions: text-selection Quote, error Retry, thinking duration, and ⌘F search bar
  for (const [needle, desc] of [
    ['quote-pop-btn', 'text-selection floating Quote button'],
    ['sys-retry-btn', 'one-click Retry button on error rows'],
    ['find-bar', 'in-conversation ⌘F search bar'],
  ] as const) {
    if (!msgTpl.includes(needle)) {
      issues.push({
        file: msgFile,
        line: 1,
        rule: 'conversation/steps-and-media-discipline',
        message: `Missing required conversation control: ${desc} (".${needle}").`,
      });
    }
  }
  if (!messageListText.includes('thoughtFor')) {
    issues.push({
      file: msgFile,
      line: 1,
      rule: 'conversation/steps-and-media-discipline',
      message: 'Conversation pane must display real thinking elapsed duration ("thoughtFor").',
    });
  }

  return issues;
}

/** Rule 20: Enforce core Tier-1 Agent Composer primitives (@ files, / local Skills, running Queue, Mode, ↑ history) inside one clean capsule. */
export function lintComposerAgentParity(composerText: string): LintIssue[] {
  const file = 'src/lib/Composer.svelte';
  const issues: LintIssue[] = [];
  const tpl = stripTemplateRegions(composerText);

  const checks: Array<[boolean, string]> = [
    [tpl.includes('mention-menu') && composerText.includes('listProjectFiles'), '@ project file mention autocomplete (".mention-menu" + listProjectFiles)'],
    [tpl.includes('slash-menu') && composerText.includes('localSkills'), '/ unified commands + local Skills discovery (".slash-menu" + localSkills)'],
    [tpl.includes('queue-strip') && composerText.includes('onQueueMessage'), 'queued follow-up messages strip while running (".queue-strip" + onQueueMessage)'],
    [composerText.includes('execution_mode') && composerText.includes("'plan'") && composerText.includes("'auto'"), 'execution mode selector (default / plan / auto)'],
    [composerText.includes('promptHistory') && composerText.includes("e.key === 'ArrowUp'"), 'empty-input ArrowUp prompt history recall'],
  ];
  for (const [ok, desc] of checks) {
    if (!ok) {
      issues.push({
        file,
        line: 1,
        rule: 'composer/agent-surface-parity',
        message: `Composer is missing required agent primitive: ${desc}.`,
      });
    }
  }

  return issues;
}

/** Rule 21: Enforce Apple 824/1024 macOS Dock icon HIG grid, tight web favicon crop, and exact PNG/ICNS asset parity. */
export function lintBrandIconGrid(
  desktopSvgText: string,
  faviconSvgText: string,
  rootDir?: string
): LintIssue[] {
  const issues: LintIssue[] = [];
  const desktopFile = 'src-tauri/icons/icon.svg';
  const faviconFile = 'public/icon.svg';

  if (!/viewBox\s*=\s*"0\s+0\s+1024\s+1024"/.test(desktopSvgText)) {
    issues.push({
      file: desktopFile,
      line: 1,
      rule: 'brand/macos-dock-icon-hig-grid',
      message: 'Desktop icon SVG must use a 1024×1024 canvas (`viewBox="0 0 1024 1024"`).',
    });
  }

  const plateTag = desktopSvgText.match(/<rect\b[^>]*id\s*=\s*"base-plate"[^>]*>/i)?.[0] ?? '';
  if (!plateTag) {
    issues.push({
      file: desktopFile,
      line: 1,
      rule: 'brand/macos-dock-icon-hig-grid',
      message: 'Desktop icon SVG must define `<rect id="base-plate" x="100" y="100" width="824" height="824" rx="185.4" ...>` (Apple 824/1024 HIG grid).',
    });
  } else {
    const numAttr = (tag: string, attr: string) => {
      const m = tag.match(new RegExp(`\\b${attr}\\s*=\\s*"([0-9.]+)"`, 'i'));
      return Number(m?.[1]) || 0;
    };
    const x = numAttr(plateTag, 'x');
    const y = numAttr(plateTag, 'y');
    const w = numAttr(plateTag, 'width');
    const h = numAttr(plateTag, 'height');
    const rx = numAttr(plateTag, 'rx');
    if (w > 840 || h > 840 || w < 800 || h < 800 || Math.abs(x - 100) > 8 || Math.abs(y - 100) > 8) {
      issues.push({
        file: desktopFile,
        line: 1,
        rule: 'brand/macos-dock-icon-hig-grid',
        message: `Desktop #base-plate (${w}×${h} at ${x},${y}) violates Apple 824×824 at (100,100) macOS Dock HIG grid — full-bleed 1024×1024 triggers Tahoe Squircle Jail shrinking.`,
      });
    }
    if (rx < 175 || rx > 196) {
      issues.push({
        file: desktopFile,
        line: 1,
        rule: 'brand/macos-dock-icon-hig-grid',
        message: `Desktop #base-plate corner radius rx="${rx}" must be ~185.4 (175..196) for Apple macOS squircle parity.`,
      });
    }

    const mark = desktopSvgText.match(/<svg\b[^>]*id\s*=\s*"dock-mark"[^>]*>/i)?.[0] ?? '';
    const mw = numAttr(mark, 'width');
    const mh = numAttr(mark, 'height');
    if (
      Math.abs(mw - w * 0.688) > 1 || Math.abs(mh - h * 0.785) > 1 ||
      Math.abs(numAttr(mark, 'x') + mw / 2 - (x + w / 2)) > 1 ||
      Math.abs(numAttr(mark, 'y') + mh / 2 - (y + h / 2)) > 1
    ) {
      issues.push({
        file: desktopFile,
        line: 1,
        rule: 'brand/macos-dock-icon-hig-grid',
        message: 'Center the #dock-mark viewport on the plate at 68.8% of its width and 78.5% of its height (±1 px).',
      });
    }
  }

  if (/\bid\s*=\s*"base-plate"/i.test(faviconSvgText) || /viewBox\s*=\s*"0\s+0\s+1024\s+1024"/.test(faviconSvgText)) {
    issues.push({
      file: faviconFile,
      line: 1,
      rule: 'brand/macos-dock-icon-hig-grid',
      message: 'Web/dev favicon `public/icon.svg` must strip `#base-plate` and crop tightly (do not shrink a padded 1024×1024 white squircle).',
    });
  }

  if (rootDir) {
    const expectedPngs: Array<[string, number, number]> = [
      ['src-tauri/icons/icon.png', 1024, 1024],
      ['src-tauri/icons/128x128@2x.png', 256, 256],
      ['src-tauri/icons/128x128.png', 128, 128],
      ['src-tauri/icons/32x32.png', 32, 32],
    ];
    for (const [rel, expW, expH] of expectedPngs) {
      const abs = join(rootDir, rel);
      if (!existsSync(abs)) {
        issues.push({
          file: rel,
          line: 1,
          rule: 'brand/macos-dock-icon-hig-grid',
          message: `Missing desktop icon PNG "${rel}". Run ./scripts/sync-icons.sh.`,
        });
        continue;
      }
      const buf = readFileSync(abs);
      const isPng = buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
      const w = isPng ? buf.readUInt32BE(16) : 0;
      const h = isPng ? buf.readUInt32BE(20) : 0;
      if (!isPng || w !== expW || h !== expH) {
        issues.push({
          file: rel,
          line: 1,
          rule: 'brand/macos-dock-icon-hig-grid',
          message: `Desktop icon "${rel}" must be a ${expW}×${expH} PNG (got ${w}×${h}). Run ./scripts/sync-icons.sh.`,
        });
      }
    }

    const icnsRel = 'src-tauri/icons/icon.icns';
    const icnsAbs = join(rootDir, icnsRel);
    if (!existsSync(icnsAbs)) {
      issues.push({
        file: icnsRel,
        line: 1,
        rule: 'brand/macos-dock-icon-hig-grid',
        message: 'Missing macOS icon bundle `src-tauri/icons/icon.icns`. Run ./scripts/sync-icons.sh.',
      });
    } else {
      const buf = readFileSync(icnsAbs);
      if (buf.length < 1024 || buf.toString('ascii', 0, 4) !== 'icns') {
        issues.push({
          file: icnsRel,
          line: 1,
          rule: 'brand/macos-dock-icon-hig-grid',
          message: 'Invalid `src-tauri/icons/icon.icns` header or size. Run ./scripts/sync-icons.sh.',
        });
      }
    }
  }

  return issues;
}

/** Rule 22: Forbid overflow-y/overflow scroll directly on <GlassSurface> (prevents scrolling .lg-rim over menu rows and clipping text). */
export function lintNoScrollOnGlassSurface(file: string, content: string): LintIssue[] {
  const issues: LintIssue[] = [];
  const tpl = stripTemplateRegions(content);
  const { css, offset } = extractCssBody(content);

  if (file.endsWith('GlassSurface.svelte')) {
    if (!/\bvariant\s*!==\s*['"]menu['"]/.test(content) || !/\.lg-menu\s*\{/.test(css)) {
      issues.push({
        file,
        line: 1,
        rule: 'surface/no-scroll-on-glass-surface',
        message: 'GlassSurface.svelte must support opaque-elevated variant="menu" without mounting the WebGL <canvas class="lg-rim">.',
      });
    }
    return issues;
  }

  const glassClasses = new Set<string>();
  for (const m of tpl.matchAll(/<GlassSurface\b[^>]*\bclass="([^"]+)"[^>]*>/gi)) {
    const raw = m[1].replace(/\{[^}]*\}/g, ' ');
    for (const cls of raw.split(/\s+/)) {
      if (cls && /^[a-zA-Z_-][a-zA-Z0-9_-]*$/.test(cls)) glassClasses.add(cls);
    }
  }
  if (!glassClasses.size || !css) return issues;

  for (const m of css.matchAll(/([^{}]+)\{([^{}]+)\}/g)) {
    const sel = m[1];
    const body = m[2];
    if (!/\boverflow(?:-[xy])?\s*:\s*(?:auto|scroll)\b/i.test(body)) continue;
    for (const cls of glassClasses) {
      if (new RegExp(`\\.${cls}(?![a-zA-Z0-9_-])`).test(sel)) {
        issues.push({
          file,
          line: lineOfOffset(content, offset + (m.index ?? 0)),
          rule: 'surface/no-scroll-on-glass-surface',
          message: `Class ".${cls}" is mounted on <GlassSurface> and must not set overflow auto/scroll directly (causes scrolling .lg-rim double-border & clipped rows). Wrap scrollable items in an inner scroll container.`,
        });
      }
    }
  }

  return issues;
}

/** Rule 23: Prevent dual simultaneous hover + active/selected highlights in menus & enforce listbox pointer/scroll sync. */
export function lintSingleActiveMenuItem(file: string, content: string): LintIssue[] {
  const issues: LintIssue[] = [];
  const tpl = stripTemplateRegions(content);
  const { css, offset } = extractCssBody(content);

  if (css) {
    for (const m of css.matchAll(/([^{}]+)\{([^{}]+)\}/g)) {
      const sel = m[1];
      const body = m[2];
      if (!/\bbackground(?:-color)?\s*:/i.test(body)) continue;
      // Detect selectors combining :hover with .active or .selected on the same menu item class
      for (const itemMatch of sel.matchAll(/\.([a-z0-9_-]+):hover\b/gi)) {
        const cls = itemMatch[1];
        const hasActiveOrSelected = new RegExp(`\\.${cls}\\.(?:active|selected)\\b`).test(sel);
        if (hasActiveOrSelected) {
          issues.push({
            file,
            line: lineOfOffset(content, offset + (m.index ?? 0)),
            rule: 'interaction/single-active-menu-item',
            message: `Selector combines ".${cls}:hover" with ".${cls}.active/.selected" on the same background rule — causes two menu rows to highlight simultaneously. Sync active index via onmouseenter and highlight only ".active" (or use checkmark-only ".selected").`,
          });
        }
      }
    }
  }

  if (/\brole="listbox"/.test(tpl) || /\brole="option"/.test(tpl)) {
    if (!/\bonmouseenter\s*=/.test(tpl)) {
      issues.push({
        file,
        line: 1,
        rule: 'interaction/single-active-menu-item',
        message: 'Keyboard-navigable listbox menus must sync active index on pointer hover via onmouseenter.',
      });
    }
    if (!/\bscrollIntoView\s*\(/.test(content)) {
      issues.push({
        file,
        line: 1,
        rule: 'interaction/single-active-menu-item',
        message: 'Keyboard-navigable listbox menus must call scrollIntoView({ block: "nearest" }) so ArrowUp/ArrowDown never moves selection off-screen.',
      });
    }
  }

  return issues;
}

/** Rule 24: Enforce canonical --z-* layer ladder and monotonic overlay stacking across app surfaces. */
export function lintZIndexHierarchy(
  appCssText: string,
  componentSources: Array<{ file: string; content: string }>
): LintIssue[] {
  const issues: LintIssue[] = [];
  const cleanCss = stripCssComments(appCssText);
  const expectedOrder = [
    '--z-fade',
    '--z-jump',
    '--z-chrome',
    '--z-composer',
    '--z-floating',
    '--z-popover',
    '--z-modal',
    '--z-lightbox',
    '--z-hud',
  ];
  const zVals = new Map<string, number>();
  for (const m of cleanCss.matchAll(/(--z-[a-z0-9-]+)\s*:\s*(\d+)\s*;/gi)) {
    zVals.set(m[1], Number(m[2]));
  }
  for (let i = 0; i < expectedOrder.length; i++) {
    const tok = expectedOrder[i];
    if (!zVals.has(tok)) {
      issues.push({
        file: 'src/app.css',
        line: 1,
        rule: 'layout/z-index-layer-hierarchy',
        message: `Missing canonical z-index token "${tok}" in src/app.css.`,
      });
    } else if (i > 0) {
      const prev = expectedOrder[i - 1];
      if (zVals.has(prev) && zVals.get(tok)! <= zVals.get(prev)!) {
        issues.push({
          file: 'src/app.css',
          line: 1,
          rule: 'layout/z-index-layer-hierarchy',
          message: `Z-index inversion: "${tok}" (${zVals.get(tok)}) must be strictly greater than "${prev}" (${zVals.get(prev)}).`,
        });
      }
    }
  }

  for (const { file, content } of componentSources) {
    const { css, offset } = extractCssBody(content);
    if (!css) continue;
    for (const m of css.matchAll(/\bz-index\s*:\s*(\d+)\s*;/gi)) {
      const n = Number(m[1]);
      if (n >= 10) {
        issues.push({
          file,
          line: lineOfOffset(content, offset + (m.index ?? 0)),
          rule: 'layout/z-index-layer-hierarchy',
          message: `Hardcoded overlay "z-index: ${n}" is forbidden; use a canonical var(--z-*) token from src/app.css to prevent layer collisions.`,
        });
      }
    }
  }

  return issues;
}

/** Rule 25: Enforce opaque-elevated popover craft (variant="menu", overscroll containment, integer radii, clean dividers). */
export function lintPopoverCraftDiscipline(
  appCssText: string,
  componentSources: Array<{ file: string; content: string }>
): LintIssue[] {
  const issues: LintIssue[] = [];
  const cleanCss = stripCssComments(appCssText);

  for (const m of cleanCss.matchAll(/--glass-popover-bg\s*:\s*rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)/gi)) {
    const alpha = Number(m[1]);
    if (alpha < 0.96) {
      issues.push({
        file: 'src/app.css',
        line: lineOfOffset(appCssText, m.index ?? 0),
        rule: 'surface/popover-craft-discipline',
        message: `--glass-popover-bg alpha (${alpha}) is too translucent (< 0.96) and bleeds background text/buttons through floating menus.`,
      });
    }
  }

  const menuClasses = new Set([
    'slash-menu',
    'mention-menu',
    'cfg-popover',
    'more-menu',
    'filter-menu',
    'usage-pop',
    'palette-box',
    'ap-card',
    'lightbox-card',
    'find-bar',
  ]);
  const scrollListClasses = new Set(['menu-scroll', 'cfg-sublist', 'palette-list', 'sidebar-scroll', 'rail-log']);

  for (const { file, content } of componentSources) {
    const tpl = stripTemplateRegions(content);
    const { css, offset } = extractCssBody(content);

    for (const m of tpl.matchAll(/<GlassSurface\b([^>]*)>/gi)) {
      const attrs = m[1];
      const clsMatch = attrs.match(/\bclass="([^"]+)"/);
      if (!clsMatch) continue;
      const tokens = clsMatch[1].split(/\s+/);
      const hit = tokens.find((t) => menuClasses.has(t));
      if (hit && !/\bvariant="menu"/.test(attrs)) {
        issues.push({
          file,
          line: lineOfOffset(content, m.index ?? 0),
          rule: 'surface/popover-craft-discipline',
          message: `Floating surface ".${hit}" on <GlassSurface> must use variant="menu" for crisp opaque elevation without WebGL rim bleed.`,
        });
      }
    }

    if (!css) continue;
    for (const m of css.matchAll(/\bborder-radius\s*:\s*(\d+\.\d+)px/gi)) {
      issues.push({
        file,
        line: lineOfOffset(content, offset + (m.index ?? 0)),
        rule: 'surface/popover-craft-discipline',
        message: `Half-pixel border-radius "${m[1]}px" is forbidden; use canonical integer radius tokens.`,
      });
    }
    for (const m of css.matchAll(/([^{}]+)\{([^{}]+)\}/g)) {
      const sel = m[1];
      const body = m[2];
      for (const sc of scrollListClasses) {
        if (new RegExp(`\\.${sc}(?![a-zA-Z0-9_-])`).test(sel) && /\boverflow(?:-y)?\s*:\s*auto\b/i.test(body)) {
          if (!/\boverscroll-behavior(?:-y)?\s*:\s*contain\b/i.test(body)) {
            issues.push({
              file,
              line: lineOfOffset(content, offset + (m.index ?? 0)),
              rule: 'surface/popover-craft-discipline',
              message: `Scrollable menu/pane ".${sc}" must set "overscroll-behavior: contain" so wheel scroll never leaks behind it.`,
            });
          }
        }
      }
      if (/\.cfg-back(?![a-zA-Z0-9_-])/.test(sel) && /\bborder-bottom\s*:/i.test(body)) {
        issues.push({
          file,
          line: lineOfOffset(content, offset + (m.index ?? 0)),
          rule: 'surface/popover-craft-discipline',
          message: 'Do not place border-bottom directly on rounded ".cfg-back"; separate with a dedicated ".cfg-divider".',
        });
      }
    }
  }

  return issues;
}

/** Rule 26: Forbid trailing ellipsis clutter (… / ...) in UI copy and bare … placeholders in markup. */
export function lintNoEllipsisClutter(
  i18nFile: string,
  i18nContent: string,
  svelteSources: Array<{ file: string; content: string }> = []
): LintIssue[] {
  const issues: LintIssue[] = [];
  for (const m of i18nContent.matchAll(/(['"`])([^'"`\n]*?(?:…|\.{3}))\1/g)) {
    issues.push({
      file: i18nFile,
      line: lineOfOffset(i18nContent, m.index ?? 0),
      rule: 'copy/no-trailing-ellipsis-clutter',
      message: `Trailing ellipsis in UI copy (${m[0]}) is forbidden; use crisp Tier-1 status/action labels without trailing dots (pair active states with .shimmer-text).`,
    });
  }
  for (const { file, content } of svelteSources) {
    const tpl = stripTemplateRegions(content);
    for (const m of tpl.matchAll(/>\s*(?:…|\.{3})\s*</g)) {
      issues.push({
        file,
        line: lineOfOffset(content, m.index ?? 0),
        rule: 'copy/no-trailing-ellipsis-clutter',
        message: `Bare ellipsis placeholder "${m[0].trim()}" is forbidden in component markup; use clean localized loading copy.`,
      });
    }
  }
  return issues;
}

/** Rule 27: Forbid global button:active scale wobble in app.css and hover scale-up bloat in GlassSurface.svelte. */
export function lintNoGlobalButtonScale(appCssText: string, glassSurfaceText: string): LintIssue[] {
  const issues: LintIssue[] = [];
  const cleanApp = stripCssComments(appCssText);
  for (const m of cleanApp.matchAll(/(?:^|[}\s])button[^{]*:active\s*\{([^}]+)\}/gi)) {
    if (/\btransform\s*:\s*scale\(/i.test(m[1])) {
      issues.push({
        file: 'src/app.css',
        line: lineOfOffset(appCssText, m.index ?? 0),
        rule: 'interaction/no-global-button-scale',
        message: 'Global "button:active { transform: scale(...) }" causes full-width menu rows & toggles to wobble on click; scope press scale to compact icon/pill buttons only.',
      });
    }
  }
  const { css, offset } = extractCssBody(glassSurfaceText);
  for (const m of css.matchAll(/([^{}]*:hover[^{}]*)\{([^}]+)\}/gi)) {
    if (/\btransform\s*:\s*scale\(\s*1\.\d+/i.test(m[2])) {
      issues.push({
        file: 'src/lib/liquid-glass/GlassSurface.svelte',
        line: lineOfOffset(glassSurfaceText, offset + (m.index ?? 0)),
        rule: 'interaction/no-global-button-scale',
        message: 'Hover scale-up bloat ("transform: scale(1.0...)") is forbidden on GlassSurface controls; keep hover states calm and native.',
      });
    }
  }
  return issues;
}

/** Rule 28: Enforce editorial typography & modal scrim polish across chat, sidebar, find bar, and modals. */
export function lintEditorialPolish(files: {
  markdown: string;
  messageList: string;
  sidebar: string;
  app: string;
  modals: Array<{ file: string; content: string }>;
}): LintIssue[] {
  const issues: LintIssue[] = [];

  const mdCss = extractCssBody(files.markdown);
  const h1Rule = mdCss.css.match(/(?:^|[\s}])\.md-h1\s*\{([^}]+)\}/);
  if (h1Rule && /\bborder-bottom\s*:/i.test(h1Rule[1])) {
    issues.push({
      file: 'src/lib/LiteMarkdown.svelte',
      line: lineOfOffset(files.markdown, mdCss.offset + (h1Rule.index ?? 0)),
      rule: 'typography/editorial-polish-discipline',
      message: '".md-h1" in chat prose must not render a GitHub-style border-bottom underline.',
    });
  }

  const msgTpl = stripTemplateRegions(files.messageList);
  const findSection = msgTpl.match(/class="find-bar"[\s\S]*?<\/GlassSurface>/);
  if (findSection) {
    if (!findSection[0].includes('name="chevron-up"') || !findSection[0].includes('name="chevron-down"')) {
      issues.push({
        file: 'src/lib/VirtualMessageList.svelte',
        line: lineOfOffset(files.messageList, findSection.index ?? 0),
        rule: 'typography/editorial-polish-discipline',
        message: 'Vertical in-conversation ".find-bar" must use "chevron-up" and "chevron-down" icons, not left/right chevrons.',
      });
    }
  }
  const msgCss = extractCssBody(files.messageList);
  const hitRule = msgCss.css.match(/\.row-wrap\.is-find-hit\s*\{([^}]+)\}/);
  if (hitRule && /\bmargin\s*:\s*[^;]*-\d+px/i.test(hitRule[1])) {
    issues.push({
      file: 'src/lib/VirtualMessageList.svelte',
      line: lineOfOffset(files.messageList, msgCss.offset + (hitRule.index ?? 0)),
      rule: 'typography/editorial-polish-discipline',
      message: '".row-wrap.is-find-hit" must not use negative horizontal margins (causes layout shift); use box-shadow accent highlight.',
    });
  }
  for (const counterCls of ['.find-count', '.steps-ratio']) {
    const r = msgCss.css.match(new RegExp(`(?:^|[\\s}])${counterCls.replace('.', '\\.')}\\s*\\{([^}]+)\\}`));
    if (r && !/\bfont-variant-numeric\s*:\s*tabular-nums\b/i.test(r[1])) {
      issues.push({
        file: 'src/lib/VirtualMessageList.svelte',
        line: lineOfOffset(files.messageList, msgCss.offset + (r.index ?? 0)),
        rule: 'typography/editorial-polish-discipline',
        message: `Counter "${counterCls}" must set "font-variant-numeric: tabular-nums" to prevent horizontal digit jitter.`,
      });
    }
  }

  const sideCss = extractCssBody(files.sidebar);
  const sideRule = sideCss.css.match(/(?:^|[\s}])\.sidebar\s*\{([^}]+)\}/);
  if (sideRule && /\bbackdrop-filter\s*:/i.test(sideRule[1])) {
    issues.push({
      file: 'src/lib/Sidebar.svelte',
      line: lineOfOffset(files.sidebar, sideCss.offset + (sideRule.index ?? 0)),
      rule: 'typography/editorial-polish-discipline',
      message: 'Opaque ".sidebar" must not set redundant backdrop-filter (wasted GPU compositing layer).',
    });
  }
  const metaRule = sideCss.css.match(/\.row-meta[^{]*\{([^}]+)\}/);
  if (metaRule && !/\bfont-variant-numeric\s*:\s*tabular-nums\b/i.test(metaRule[1])) {
    issues.push({
      file: 'src/lib/Sidebar.svelte',
      line: lineOfOffset(files.sidebar, sideCss.offset + (metaRule.index ?? 0)),
      rule: 'typography/editorial-polish-discipline',
      message: 'Sidebar timestamp ".row-meta" must set "font-variant-numeric: tabular-nums".',
    });
  }

  if (/\bis-recessed\b/.test(files.app)) {
    issues.push({
      file: 'src/App.svelte',
      line: 1,
      rule: 'typography/editorial-polish-discipline',
      message: 'Whole-window ".is-recessed" scale-down transform causes desktop font blur and is forbidden; use calm var(--scrim) modals.',
    });
  }

  for (const { file, content } of files.modals) {
    const mCss = extractCssBody(content);
    for (const m of mCss.css.matchAll(/([^{}]*-backdrop[^{}]*)\{([^}]+)\}/gi)) {
      if (/\bbackground\s*:\s*rgba\(/i.test(m[2])) {
        issues.push({
          file,
          line: lineOfOffset(content, mCss.offset + (m.index ?? 0)),
          rule: 'typography/editorial-polish-discipline',
          message: `Modal backdrop "${m[1].trim()}" must use "background: var(--scrim)" instead of a hardcoded rgba() overlay.`,
        });
      }
    }
  }

  return issues;
}

/** Rule 29: Enforce InspectorDrawer scroll discipline, tabular-nums stats, diff highlighter & guarded two-step revert. */
export function lintInspectorDrawerDiscipline(inspectorText: string): LintIssue[] {
  const issues: LintIssue[] = [];
  const file = 'src/lib/InspectorDrawer.svelte';
  const { css, offset } = extractCssBody(inspectorText);

  for (const sel of ['.insp-body', '.insp-file-list', '.diff-pre', '.insp-log-pre']) {
    const escaped = sel.replace('.', '\\.');
    const m = css.match(new RegExp(`(?:^|[\\s}])${escaped}\\s*\\{([^}]+)\\}`));
    if (!m || !/\boverscroll-behavior\s*:\s*contain\b/.test(m[1])) {
      issues.push({
        file,
        line: m ? lineOfOffset(inspectorText, offset + (m.index ?? 0)) : 1,
        rule: 'inspector/drawer-and-diff-discipline',
        message: `Inspector scroll pane "${sel}" must declare "overscroll-behavior: contain".`,
      });
    }
  }

  for (const sel of ['.git-totals', '.insp-file-stats']) {
    const escaped = sel.replace('.', '\\.');
    const m = css.match(new RegExp(`(?:^|[\\s}])${escaped}\\s*\\{([^}]+)\\}`));
    if (!m || !/\bfont-variant-numeric\s*:\s*tabular-nums\b/.test(m[1])) {
      issues.push({
        file,
        line: m ? lineOfOffset(inspectorText, offset + (m.index ?? 0)) : 1,
        rule: 'inspector/drawer-and-diff-discipline',
        message: `Inspector counter "${sel}" must declare "font-variant-numeric: tabular-nums".`,
      });
    }
  }

  if (!/highlightCode(?:Html|Lines)\([^)]*['"]diff['"]/.test(inspectorText)) {
    issues.push({
      file,
      line: 1,
      rule: 'inspector/drawer-and-diff-discipline',
      message: 'InspectorDrawer must highlight Git unified diffs using highlightCodeHtml(..., "diff") or highlightCodeLines(..., "diff").',
    });
  }

  if (!/confirmDiscard/.test(inspectorText) || !/gitDiscardFile/.test(inspectorText)) {
    issues.push({
      file,
      line: 1,
      rule: 'inspector/drawer-and-diff-discipline',
      message: 'InspectorDrawer must guard gitDiscardFile behind an explicit two-step confirmation state ("confirmDiscard").',
    });
  }

  return issues;
}

/** Rule 30: Enforce Antigravity 2.0 feature-parity surface (Inspector, 4-tab Settings, Pin/Archive/Fork, grouped @ mentions, IPC bridge). */
export function lintAgyFeatureParity(files: {
  app: string;
  sidebar: string;
  composer: string;
  appearance: string;
  ipc: string;
}): LintIssue[] {
  const issues: LintIssue[] = [];
  const check = (file: string, content: string, patterns: Array<[RegExp, string]>) => {
    for (const [re, msg] of patterns) {
      if (!re.test(content)) {
        issues.push({ file, line: 1, rule: 'agy/feature-parity-surface-gate', message: msg });
      }
    }
  };

  check('src/App.svelte', files.app, [
    [/<InspectorDrawer\b/, 'App.svelte must mount <InspectorDrawer> for Changes, Logs & Artifacts inspection.'],
    [/--stream-max-width/, 'App.svelte must apply configurable conversation width via "--stream-max-width".'],
    [/sendDesktopNotification/, 'App.svelte must dispatch desktop notifications for background completion & approvals.'],
    [/onAutomationRan/, 'App.svelte must subscribe to background automation runs via ipc.onAutomationRan.'],
  ]);

  check('src/lib/Sidebar.svelte', files.sidebar, [
    [/onTogglePin/, 'Sidebar must support pinning conversations to the top Pinned section.'],
    [/onToggleArchive/, 'Sidebar must support archiving and viewing archived conversations.'],
    [/onForkTask/, 'Sidebar must support forking a conversation into a new branch.'],
  ]);

  check('src/lib/Composer.svelte', files.composer, [
    [/mentionTasks/, 'Composer @ mentions must support referencing other conversations ("mentionTasks").'],
    [/customizations/, 'Composer @ mentions must support referencing local Rules & Skills ("customizations").'],
  ]);

  check('src/lib/AppearanceModal.svelte', files.appearance, [
    [/customizations/, 'Settings modal must include the Customizations (Rules, MCP Servers, Skills) tab.'],
    [/automations/, 'Settings modal must include the Automations scheduled-tasks tab.'],
    [/StreamWidth|widthCompact/, 'Settings modal must expose Conversation Width (Compact / Standard / Wide).'],
    [/genNotifyLabel/, 'Settings modal General tab must expose the Desktop Notifications toggle.'],
  ]);

  check('src/lib/ipc.ts', files.ipc, [
    [/getGitStatus/, 'ipc.ts must expose getGitStatus for live Git change inspection.'],
    [/listCustomizations/, 'ipc.ts must expose listCustomizations for Rules, MCP & Skills discovery.'],
    [/listAutomations/, 'ipc.ts must expose listAutomations for scheduled tasks.'],
    [/sendDesktopNotification/, 'ipc.ts must expose sendDesktopNotification for native macOS alerts.'],
  ]);

  return issues;
}

/** Rule 31: Enforce Codex Desktop / Cursor editorial tool rail (semantic distillation, collapsed-by-default, zero per-row Log/lines spam, mini-terminal expand, opaque jump-bottom & top fade). */
export function lintEditorialToolRail(
  messageListText: string,
  toolFormatText: string,
  appCssText: string
): LintIssue[] {
  const issues: LintIssue[] = [];
  const msgFile = 'src/lib/VirtualMessageList.svelte';
  const tpl = stripTemplateRegions(messageListText);

  if (/\brail-hint\b/.test(tpl) || /\brail-open-log\b/.test(tpl)) {
    issues.push({
      file: msgFile,
      line: 1,
      rule: 'conversation/editorial-tool-rail-discipline',
      message: 'Unexpanded tool rows must not display noisy ".rail-hint" ("3 lines") or ".rail-open-log" ("Log ↗") spam; keep rows calm Verb + Target with click-to-expand ".rail-term".',
    });
  }

  if (!messageListText.includes('formatToolStep') || !toolFormatText.includes('export function formatToolStep')) {
    issues.push({
      file: msgFile,
      line: 1,
      rule: 'conversation/editorial-tool-rail-discipline',
      message: 'Conversation tool rail must distill raw shell commands semantically via formatToolStep (src/lib/toolFormat.ts).',
    });
  }

  const groupOpenDef = messageListText.match(/const\s+isGroupOpen\s*=[\s\S]{0,180};/);
  if (groupOpenDef && /status\s*===\s*['"]failed['"]/.test(groupOpenDef[0])) {
    issues.push({
      file: msgFile,
      line: lineOfOffset(messageListText, groupOpenDef.index ?? 0),
      rule: 'conversation/editorial-tool-rail-discipline',
      message: 'isGroupOpen must keep completed tool groups collapsed by default (never auto-expand entire bash dumps just because one grep/check returned non-zero).',
    });
  }

  if (!tpl.includes('rail-term') || !messageListText.includes('TOOL_CAP')) {
    issues.push({
      file: msgFile,
      line: 1,
      rule: 'conversation/editorial-tool-rail-discipline',
      message: 'Expanded tool rail must support click-to-expand ".rail-term" mini-terminal inspection and "TOOL_CAP" pagination.',
    });
  }

  const jumpTag = tpl.match(/<GlassSurface\b[^>]*\bclass="[^"]*\bjump-bottom\b[^"]*"[^>]*>/)?.[0] ?? '';
  if (jumpTag && !/\bvariant="menu"/.test(jumpTag)) {
    issues.push({
      file: msgFile,
      line: 1,
      rule: 'conversation/editorial-tool-rail-discipline',
      message: 'Floating ".jump-bottom" button must use variant="menu" (opaque elevation) so scrolled conversation text never bleeds through.',
    });
  }

  const cleanCss = stripCssComments(appCssText);
  for (const m of cleanCss.matchAll(/--canvas-fade-top\s*:\s*linear-gradient\(([^;]+)\)/gi)) {
    if (!/var\(--bg-canvas\)\s+(?:5\d|6\d|7\d)%/.test(m[1])) {
      issues.push({
        file: 'src/app.css',
        line: lineOfOffset(appCssText, m.index ?? 0),
        rule: 'conversation/editorial-tool-rail-discipline',
        message: '--canvas-fade-top must keep an opaque var(--bg-canvas) stop (>= 50%) behind topbar chrome so scrolled messages never bleed through.',
      });
    }
  }

  return issues;
}

/** Rule 32: Enforce Codex Desktop / AGY `/` slash command menu craft (16px monochrome icon, proportional sans-serif title, right chevron, generous 36px rows). */
export function lintCodexSlashMenuCraft(composerText: string): LintIssue[] {
  const issues: LintIssue[] = [];
  const file = 'src/lib/Composer.svelte';
  const tpl = stripTemplateRegions(composerText);
  const { css, offset } = extractCssBody(composerText);

  if (/\bslash-cmd\s+mono\b|\bmono\s+slash-cmd\b/.test(tpl)) {
    issues.push({
      file,
      line: 1,
      rule: 'composer/codex-slash-menu-craft',
      message: 'Slash command titles (".slash-cmd") must use proportional --font-sans (Codex/AGY editorial rhythm), not ".mono".',
    });
  }

  if (!/<Icon\b[^>]*class=[^>]*slash-ico/.test(tpl) || !/<Icon\b[^>]*name="chevron-right"[^>]*class="slash-chev"/.test(tpl)) {
    issues.push({
      file,
      line: 1,
      rule: 'composer/codex-slash-menu-craft',
      message: 'Slash menu rows must render monochrome <Icon class="...slash-ico" /> and submenu <Icon name="chevron-right" class="slash-chev" />.',
    });
  }

  const itemRule = css.match(/(?:^|[\s}])\.slash-item\s*\{([^}]+)\}/);
  const minH = itemRule?.[1].match(/\bmin-height\s*:\s*(\d+)px/i);
  if (!minH || Number(minH[1]) < 36) {
    issues.push({
      file,
      line: itemRule ? lineOfOffset(composerText, offset + (itemRule.index ?? 0)) : 1,
      rule: 'composer/codex-slash-menu-craft',
      message: '".slash-item" must set "min-height: 36px" (or higher) for airy Codex Desktop / AGY row rhythm.',
    });
  }

  return issues;
}

function collectFiles(dir: string, ext: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) collectFiles(full, ext, out);
    else if (full.endsWith(ext)) out.push(full);
  }
  return out;
}

export function runUiLint(rootDir: string): LintIssue[] {
  const issues: LintIssue[] = [];
  const srcDir = join(rootDir, 'src');

  const appCssPath = join(srcDir, 'app.css');
  const appCssText = readFileSync(appCssPath, 'utf8');
  issues.push(...lintCssTokensFile(relative(rootDir, appCssPath), appCssText));

  const i18nPath = join(srcDir, 'lib/i18n.svelte.ts');
  const i18nText = readFileSync(i18nPath, 'utf8');
  issues.push(...lintI18nFile(relative(rootDir, i18nPath), i18nText));

  const svelteFiles = collectFiles(srcDir, '.svelte');
  const svelteSources: Array<{ file: string; content: string }> = [];
  for (const absPath of svelteFiles) {
    const rel = relative(rootDir, absPath);
    const text = readFileSync(absPath, 'utf8');
    svelteSources.push({ file: rel, content: text });
    issues.push(...lintSvelteFile(rel, text));
    issues.push(...lintNoScrollOnGlassSurface(rel, text));
    issues.push(...lintSingleActiveMenuItem(rel, text));
  }

  const tauriConfText = readFileSync(join(rootDir, 'src-tauri/tauri.conf.json'), 'utf8');
  const chromeSources = svelteFiles
    .filter((f) => f.endsWith('/App.svelte') || f.endsWith('/Sidebar.svelte'))
    .map((f) => readFileSync(f, 'utf8'))
    .join('\n');
  issues.push(...lintChromeAxisAlignment(tauriConfText, appCssText, chromeSources));

  const appText = readFileSync(join(srcDir, 'App.svelte'), 'utf8');
  const composerText = readFileSync(join(srcDir, 'lib/Composer.svelte'), 'utf8');
  const markdownText = readFileSync(join(srcDir, 'lib/LiteMarkdown.svelte'), 'utf8');
  const messageListText = readFileSync(join(srcDir, 'lib/VirtualMessageList.svelte'), 'utf8');
  issues.push(...lintComposerContentParity(composerText, markdownText, messageListText));

  const sidebarText = readFileSync(join(srcDir, 'lib/Sidebar.svelte'), 'utf8');
  issues.push(...lintSidebarTitleAlignment(sidebarText));

  const iconRegistryText = readFileSync(join(srcDir, 'lib/Icon.svelte'), 'utf8');
  const toolFormatText = readFileSync(join(srcDir, 'lib/toolFormat.ts'), 'utf8');
  issues.push(...lintConversationTraceDiscipline(messageListText));
  issues.push(...lintConversationToolIcons(messageListText, iconRegistryText, toolFormatText));
  issues.push(...lintConversationStepsAndMedia(messageListText, composerText));
  issues.push(...lintComposerAgentParity(composerText));

  const desktopIconSvg = readFileSync(join(rootDir, 'src-tauri/icons/icon.svg'), 'utf8');
  const faviconSvg = readFileSync(join(rootDir, 'public/icon.svg'), 'utf8');
  issues.push(...lintBrandIconGrid(desktopIconSvg, faviconSvg, rootDir));

  // Rules 24-28: Architectural surface, z-index, microcopy, tactile interaction & editorial craft gates
  issues.push(...lintZIndexHierarchy(appCssText, svelteSources));
  issues.push(...lintPopoverCraftDiscipline(appCssText, svelteSources));
  issues.push(...lintNoEllipsisClutter(relative(rootDir, i18nPath), i18nText, svelteSources));
  const glassSurfaceText = readFileSync(join(srcDir, 'lib/liquid-glass/GlassSurface.svelte'), 'utf8');
  issues.push(...lintNoGlobalButtonScale(appCssText, glassSurfaceText));
  issues.push(
    ...lintEditorialPolish({
      markdown: markdownText,
      messageList: messageListText,
      sidebar: sidebarText,
      app: appText,
      modals: svelteSources.filter(
        (s) =>
          s.file.endsWith('AppearanceModal.svelte') ||
          s.file.endsWith('CommandPalette.svelte') ||
          s.file.endsWith('ImageLightbox.svelte')
      ),
    })
  );

  const inspectorText = readFileSync(join(srcDir, 'lib/InspectorDrawer.svelte'), 'utf8');
  const appearanceText = readFileSync(join(srcDir, 'lib/AppearanceModal.svelte'), 'utf8');
  const ipcText = readFileSync(join(srcDir, 'lib/ipc.ts'), 'utf8');

  // Rules 29-30: Right Inspector Drawer craft & Antigravity 2.0 feature-parity gates
  issues.push(...lintInspectorDrawerDiscipline(inspectorText));
  issues.push(
    ...lintAgyFeatureParity({
      app: appText,
      sidebar: sidebarText,
      composer: composerText,
      appearance: appearanceText,
      ipc: ipcText,
    })
  );

  // Rules 31-32: Codex Desktop editorial tool rail & slash command menu craft gates
  issues.push(...lintEditorialToolRail(messageListText, toolFormatText, appCssText));
  issues.push(...lintCodexSlashMenuCraft(composerText));

  return issues;
}

if (import.meta.main) {
  const rootDir = process.cwd();
  const issues = runUiLint(rootDir);
  if (issues.length === 0) {
    console.log('ui-lint: 0 issues (32 design-system rules passed)');
    process.exit(0);
  }
  for (const issue of issues) {
    console.error(`${issue.file}:${issue.line} [${issue.rule}] ${issue.message}`);
  }
  console.error(`\nui-lint: ${issues.length} issue(s) found`);
  process.exit(1);
}
