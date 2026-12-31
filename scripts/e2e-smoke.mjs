#!/usr/bin/env node
/**
 * Headless Chromium E2E Smoke & Zero-Crash Regression Suite.
 * Verifies core interactive flows in mock dev mode + production `dist/` boot sanity.
 * Runs 100% free in GitHub Actions CI (`ubuntu-latest`) via Playwright Chromium.
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let playwright;
try {
  playwright = await import('playwright');
} catch {
  try {
    playwright = require('playwright');
  } catch {
    console.error('Playwright is not installed. Run inside CI or install with: npm install -D playwright');
    process.exit(1);
  }
}

const DEV_PORT = 4173;
const PREVIEW_PORT = 4174;

function startServer(args, port) {
  const proc = spawn('bun', args, {
    cwd: process.cwd(),
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, FORCE_COLOR: '0' },
  });
  let stderr = '';
  proc.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });

  const url = `http://127.0.0.1:${port}`;
  const ready = (async () => {
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline) {
      if (proc.exitCode !== null) {
        throw new Error(`Server (${args.join(' ')}) exited early with ${proc.exitCode}:\n${stderr}`);
      }
      try {
        const res = await fetch(url);
        if (res.ok) return url;
      } catch {
        // waiting for port
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`Timed out waiting for ${url}:\n${stderr}`);
  })();

  return { proc, ready };
}

function assert(cond, msg) {
  if (!cond) throw new Error(`E2E assertion failed: ${msg}`);
}

async function run() {
  const devSrv = startServer(['run', 'dev', '--', '--host', '127.0.0.1', '--port', String(DEV_PORT), '--strictPort'], DEV_PORT);
  const prevSrv = startServer(['run', 'preview', '--', '--host', '127.0.0.1', '--port', String(PREVIEW_PORT), '--strictPort'], PREVIEW_PORT);

  let browser;
  try {
    const [devUrl, prevUrl] = await Promise.all([devSrv.ready, prevSrv.ready]);
    browser = await playwright.chromium.launch({ headless: true });

    // -----------------------------------------------------------------------
    // 1. Full interactive user journey against offline dev mock engine
    // -----------------------------------------------------------------------
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    const pageErrors = [];
    const consoleErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message || String(err)));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    await page.goto(devUrl, { waitUntil: 'networkidle' });
    await page.waitForSelector('.sidebar .session-row', { timeout: 10_000 });
    await page.waitForSelector('.composer-input', { timeout: 10_000 });

    // Zero horizontal overflow in Light mode
    const lightOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    assert(!lightOverflow, 'Horizontal overflow detected in Light mode');

    // Switch to deterministic idle project thread (`task-1`: has image attachment, steps, changed files)
    const rows = page.locator('.sidebar .session-row');
    const rowCount = await rows.count();
    assert(rowCount >= 3, `Expected >= 3 sidebar sessions, got ${rowCount}`);
    await page.locator('.sidebar .session-row', { hasText: 'Align pricing cards & grid' }).click();
    await page.waitForSelector('.viewport .img-thumb-card', { timeout: 5_000 });

    // Image thumbnail + Lightbox preview check
    await page.locator('.viewport .img-thumb-card').first().click();
    await page.waitForSelector('.lightbox-img', { timeout: 5_000 });
    const imgLoaded = await page.evaluate(() => {
      const img = document.querySelector('.lightbox-img');
      return Boolean(img && img.complete && img.naturalWidth > 0);
    });
    assert(imgLoaded, 'Lightbox preview image failed to load (naturalWidth === 0)');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.lightbox-card', { state: 'detached', timeout: 5_000 });

    // `/` Slash commands + local Skills popover
    const input = page.locator('.composer-input');
    await input.fill('/');
    await page.waitForSelector('.slash-menu .slash-item', { timeout: 5_000 });
    const slashCount = await page.locator('.slash-menu .slash-item').count();
    assert(slashCount >= 5, `Expected >= 5 slash menu entries, got ${slashCount}`);
    await input.press('Escape');
    await page.waitForSelector('.slash-menu', { state: 'detached', timeout: 5_000 });

    // `@` Project files fuzzy mention popover
    await input.fill('@App');
    await page.waitForSelector('.mention-menu .mention-item', { timeout: 5_000 });
    await page.locator('.mention-menu .mention-item').first().click();
    const afterMention = await input.inputValue();
    assert(afterMention.includes('@'), `Expected mention insertion in composer, got "${afterMention}"`);

    // Switch to active running thread (`task-3`) and verify deterministic follow-up queuing
    await page.locator('.sidebar .session-row', { hasText: 'Hero icon spacing & contrast' }).click();
    await page.waitForSelector('.pill-stop', { timeout: 5_000 });
    await input.fill('Follow-up queued message');
    await input.press('Enter');
    await page.waitForSelector('.queue-strip .queue-row', { timeout: 5_000 });
    await page.locator('.pill-stop').click();

    // Dev channel indicator opens Settings -> General with isolated data directory
    await page.waitForSelector('.dev-pill', { timeout: 5_000 });
    await page.locator('.dev-pill').click();
    await page.waitForSelector('.ap-cust-tag.is-dev', { timeout: 5_000 });
    await page.keyboard.press('Escape');
    await page.waitForSelector('.ap-card', { state: 'detached', timeout: 5_000 });

    // Appearance modal + Dark mode switch (wait for document.startViewTransition) + zero overflow
    await page.locator('.footer-settings').click();
    await page.waitForSelector('.ap-card', { timeout: 5_000 });
    await page.locator('.ap-seg-btn', { hasText: 'Dark' }).click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark', undefined, { timeout: 5_000 });
    const darkOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    assert(!darkOverflow, 'Horizontal overflow detected in Dark mode');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.ap-card', { state: 'detached', timeout: 5_000 });

    // Multi-provider Usage popover
    await page.locator('.footer-usage').click();
    await page.waitForSelector('.usage-pop .usage-item', { timeout: 5_000 });
    const usageItems = await page.locator('.usage-pop .usage-item').count();
    assert(usageItems >= 3, `Expected 3 provider rows in Usage popover, got ${usageItems}`);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.usage-pop', { state: 'detached', timeout: 5_000 });

    // Spotlight Command Palette
    await page.locator('.sidebar-chrome .chrome-btn[aria-label="Search"]').click();
    await page.waitForSelector('.palette-box .palette-item', { timeout: 5_000 });
    await page.keyboard.press('Escape');
    await page.waitForSelector('.palette-box', { state: 'detached', timeout: 5_000 });

    // In-conversation Find bar (Ctrl/Cmd+F)
    await page.keyboard.press('Control+f');
    await page.waitForSelector('.find-bar .find-input', { timeout: 5_000 });
    await page.locator('.find-bar .find-input').fill('steps');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.find-bar', { state: 'detached', timeout: 5_000 });

    // Simulate a slow older page while switching away from a long conversation.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.evaluate(async () => {
      const { mockEngine } = await import('/src/lib/mockEngine.ts');
      const original = mockEngine.getMessages.bind(mockEngine);
      window.olderRequests = 0;
      mockEngine.getMessages = async (id, cursor, limit) => {
        if (id !== 'task-1') return original(id, cursor, limit);
        if (cursor === null) {
          const items = Array.from({ length: 5000 }, (_, i) => ({
            id: 'history-' + i, seq: i + 2, role: i % 2 ? 'assistant' : 'user',
            text: i === 4999 ? 'See /demo/report.md' : 'Message ' + i, created_at: Date.now(),
          }));
          return { items, next_cursor: 2, total_count: 5001 };
        }
        window.olderRequests++;
        return new Promise((resolve) => {
          window.releaseOlder = () => resolve({
            items: [{ id: 'stale', seq: 1, role: 'user', text: 'Stale page', created_at: 1 }],
            next_cursor: null, total_count: 5001,
          });
        });
      };
    });
    await page.locator('.sidebar .session-row', { hasText: 'Align pricing cards & grid' }).click();
    await page.locator('.viewport').getByText('report.md', { exact: false }).first().waitFor({ timeout: 5000 });
    assert(await page.locator('.viewport .row-wrap').count() < 40, 'Long history lost virtualization');
    await page.locator('[aria-label^="Toggle inspector"]').click();
    await page.locator('.insp-tab', { hasText: 'Artifacts' }).click();
    await page.locator('.insp-log-label', { hasText: 'report.md' }).waitFor({ timeout: 5000 });
    await page.locator('[aria-label^="Toggle inspector"]').click();
    await page.locator('.btn-older').evaluate((button) => { button.click(); button.click(); });
    await page.waitForFunction(() => window.olderRequests > 0);
    assert(await page.evaluate(() => window.olderRequests === 1), 'Duplicate older page request');
    await page.locator('.sidebar .session-row', { hasText: 'Hero icon spacing & contrast' }).click();
    await page.locator('.viewport').getByText('Align the hero brand', { exact: false }).waitFor({ timeout: 5000 });
    await page.evaluate(() => { window.releaseOlder(); return new Promise(requestAnimationFrame); });
    assert(!(await page.locator('.viewport').innerText()).includes('Stale page'), 'History leaked across threads');

    assert(pageErrors.length === 0, `Uncaught page errors:\n${pageErrors.join('\n')}`);
    assert(consoleErrors.length === 0, `Console errors:\n${consoleErrors.join('\n')}`);
    await ctx.close();
    console.log('E2E [1/2]: Interactive dev mock suite passed (0 pageerror, 0 console.error)');

    // -----------------------------------------------------------------------
    // 2. Production `dist/` bundle boot verification (tree-shaken, < 220 KB)
    // -----------------------------------------------------------------------
    const prodCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const prodPage = await prodCtx.newPage();
    const prodErrors = [];
    prodPage.on('pageerror', (err) => prodErrors.push(err.message || String(err)));

    await prodPage.goto(prevUrl, { waitUntil: 'networkidle' });
    await prodPage.waitForSelector('.shell .composer-input', { timeout: 10_000 });
    assert((await prodPage.locator('.dev-pill').count()) === 0, 'Production dist/ must not render DEV badge');
    assert(prodErrors.length === 0, `Production dist/ uncaught errors:\n${prodErrors.join('\n')}`);
    await prodCtx.close();
    console.log('E2E [2/2]: Production dist/ bundle boot passed (0 pageerror)');
  } finally {
    await browser?.close().catch(() => {});
    devSrv.proc.kill('SIGTERM');
    prevSrv.proc.kill('SIGTERM');
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
