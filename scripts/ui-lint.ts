#!/usr/bin/env bun
/**
 * AirCursor UI Design-System Linter (`bun run lint`)
 *
 * Enforces the Codex Desktop 5-step typography, Cursor 3-tier icon grid & macOS Tahoe UI spec (15 rules):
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
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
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
    for (const m of templateOnly.matchAll(/\bstroke-width="([^"]+)"/g)) {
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
  issues.push(...lintI18nFile(relative(rootDir, i18nPath), readFileSync(i18nPath, 'utf8')));

  const svelteFiles = collectFiles(srcDir, '.svelte');
  for (const absPath of svelteFiles) {
    const text = readFileSync(absPath, 'utf8');
    issues.push(...lintSvelteFile(relative(rootDir, absPath), text));
  }

  const tauriConfText = readFileSync(join(rootDir, 'src-tauri/tauri.conf.json'), 'utf8');
  const chromeSources = svelteFiles
    .filter((f) => f.endsWith('/App.svelte') || f.endsWith('/Sidebar.svelte'))
    .map((f) => readFileSync(f, 'utf8'))
    .join('\n');
  issues.push(...lintChromeAxisAlignment(tauriConfText, appCssText, chromeSources));

  const composerText = readFileSync(join(srcDir, 'lib/Composer.svelte'), 'utf8');
  const markdownText = readFileSync(join(srcDir, 'lib/LiteMarkdown.svelte'), 'utf8');
  const messageListText = readFileSync(join(srcDir, 'lib/VirtualMessageList.svelte'), 'utf8');
  issues.push(...lintComposerContentParity(composerText, markdownText, messageListText));

  const sidebarText = readFileSync(join(srcDir, 'lib/Sidebar.svelte'), 'utf8');
  issues.push(...lintSidebarTitleAlignment(sidebarText));

  return issues;
}

if (import.meta.main) {
  const rootDir = process.cwd();
  const issues = runUiLint(rootDir);
  if (issues.length === 0) {
    console.log('ui-lint: 0 issues (15 design-system rules passed)');
    process.exit(0);
  }
  for (const issue of issues) {
    console.error(`${issue.file}:${issue.line} [${issue.rule}] ${issue.message}`);
  }
  console.error(`\nui-lint: ${issues.length} issue(s) found`);
  process.exit(1);
}
