#!/usr/bin/env bun
/**
 * Live-reloading Dev desktop runner (`bun run dev:app`).
 * Runs `AirCursor Dev` side-by-side with Release `/Applications/AirCursor.app`:
 * - Frontend changes (`src/`): instant Vite HMR over http://localhost:1420
 * - Backend changes (`src-tauri/`): debounced `cargo build` + restart ONLY this Dev child PID
 * - Isolated macOS bundle ID (`dev.aircursor.app.dev`) and data dir (`~/.air-cursor-dev`)
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { type FSWatcher, watch } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { assembleMacAppBundle, CHANNEL_SPECS, ensureDevIcons, readPackageVersion } from './bundle-macos';

const ROOT = resolve(dirname(import.meta.path), '..');
const DEV_PORT = 1420;
const DEV_URL = `http://localhost:${DEV_PORT}`;
const DEV_DATA_DIR = process.env.AIRCURSOR_DATA_DIR?.trim() || join(homedir(), '.air-cursor-dev');
const SPEC = CHANNEL_SPECS.dev;

let viteChild: ChildProcess | null = null;
let appChild: ChildProcess | null = null;
let watchers: FSWatcher[] = [];
let shuttingDown = false;
let rebuilding = false;
let rebuildQueued = false;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;

function log(msg: string) {
  console.log(`[dev:app] ${msg}`);
}

function logErr(msg: string) {
  console.error(`[dev:app] ${msg}`);
}

function spawnAsync(cmd: string, args: string[], cwd: string): Promise<number> {
  return new Promise((resolveCode, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', (code) => resolveCode(code ?? 1));
  });
}

async function stopChild(child: ChildProcess | null, label: string): Promise<void> {
  if (!child || child.exitCode !== null || child.killed) return;
  await new Promise<void>((done) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      done();
    };
    const killTimer = setTimeout(() => {
      if (child.exitCode === null) {
        log(`Force stopping ${label} (pid ${child.pid ?? '?'})`);
        try {
          child.kill('SIGKILL');
        } catch {
          // already exited
        }
      }
      finish();
    }, 1500);
    child.once('exit', () => {
      clearTimeout(killTimer);
      finish();
    });
    try {
      child.kill('SIGTERM');
    } catch {
      clearTimeout(killTimer);
      finish();
    }
  });
}

async function waitForViteReady(proc: ChildProcess): Promise<void> {
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(
        `Vite exited early with code ${proc.exitCode}. Check if port ${DEV_PORT} is already in use.`
      );
    }
    try {
      const res = await fetch(DEV_URL);
      if (res.ok) return;
    } catch {
      // waiting for server
    }
    await Bun.sleep(150);
  }
  throw new Error(`Timed out waiting for Vite at ${DEV_URL}`);
}

async function buildDebugRust(): Promise<boolean> {
  log('Compiling Debug Tauri backend...');
  const code = await spawnAsync(
    'cargo',
    ['build', '--manifest-path', 'src-tauri/Cargo.toml', '--locked'],
    ROOT
  );
  if (code !== 0) {
    logErr(`Rust build failed (exit ${code}). Keeping current AirCursor Dev window alive.`);
    return false;
  }
  return true;
}

function resolveDevExecutable(): string {
  const binaryPath = join(ROOT, 'src-tauri', 'target', 'debug', 'air-cursor');
  if (process.platform !== 'darwin') return binaryPath;

  const baseIcns = join(ROOT, 'src-tauri', 'icons', 'icon.icns');
  const basePng = join(ROOT, 'src-tauri', 'icons', 'icon.png');
  const devIcons = ensureDevIcons(basePng, join(ROOT, 'src-tauri', 'target', 'dev-bundle', 'icons'));

  const bundlePath = assembleMacAppBundle({
    destAppPath: resolve(ROOT, SPEC.defaultDest),
    binaryPath,
    iconIcnsPath: devIcons?.icnsPath ?? baseIcns,
    iconPngPath: devIcons?.pngPath ?? basePng,
    displayName: SPEC.displayName,
    bundleName: SPEC.bundleName,
    identifier: SPEC.identifier,
    executable: SPEC.executable,
    version: readPackageVersion(ROOT),
  });
  return join(bundlePath, 'Contents', 'MacOS', SPEC.executable);
}

async function launchDevApp(): Promise<void> {
  await stopChild(appChild, 'AirCursor Dev');
  appChild = null;
  if (shuttingDown) return;

  const executable = resolveDevExecutable();
  log(`Launching AirCursor Dev (${SPEC.identifier}) | data: ${DEV_DATA_DIR}`);
  const child = spawn(executable, [], {
    cwd: ROOT,
    stdio: 'inherit',
    env: {
      ...process.env,
      AIRCURSOR_CHANNEL: 'dev',
      AIRCURSOR_DATA_DIR: DEV_DATA_DIR,
    },
  });
  appChild = child;
  child.once('exit', (code, signal) => {
    if (appChild === child) {
      appChild = null;
      if (!shuttingDown && !rebuilding) {
        log(`AirCursor Dev closed (${signal ?? `code ${code ?? 0}`}). Watching for Rust edits...`);
      }
    }
  });
}

async function rebuildAndRestart() {
  if (shuttingDown) return;
  if (rebuilding) {
    rebuildQueued = true;
    return;
  }
  rebuilding = true;
  try {
    do {
      rebuildQueued = false;
      const ok = await buildDebugRust();
      if (ok && !shuttingDown) {
        await launchDevApp();
      }
    } while (rebuildQueued && !shuttingDown);
  } finally {
    rebuilding = false;
  }
}

function scheduleRustRebuild(changed: string) {
  if (shuttingDown) return;
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    log(`Rust change detected (${changed}) — rebuilding AirCursor Dev...`);
    void rebuildAndRestart();
  }, 300);
}

function startRustWatchers() {
  const srcWatcher = watch(join(ROOT, 'src-tauri', 'src'), { recursive: true }, (_event, filename) => {
    const name = filename?.toString() ?? '';
    if (name.endsWith('.rs')) scheduleRustRebuild(`src-tauri/src/${name}`);
  });
  watchers.push(srcWatcher);

  const rootWatcher = watch(join(ROOT, 'src-tauri'), (_event, filename) => {
    const name = filename?.toString() ?? '';
    if (name === 'Cargo.toml' || name === 'Cargo.lock' || name === 'tauri.conf.json') {
      scheduleRustRebuild(`src-tauri/${name}`);
    }
  });
  watchers.push(rootWatcher);
}

async function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (debounceTimer) clearTimeout(debounceTimer);
  for (const w of watchers) {
    try {
      w.close();
    } catch {
      // ignore
    }
  }
  watchers = [];
  log('Shutting down AirCursor Dev and Vite...');
  await Promise.all([stopChild(appChild, 'AirCursor Dev'), stopChild(viteChild, 'Vite')]);
  process.exit(exitCode);
}

process.on('SIGINT', () => void shutdown(0));
process.on('SIGTERM', () => void shutdown(0));

async function main() {
  log(`Starting Vite HMR server on ${DEV_URL}...`);
  viteChild = spawn('bun', ['run', 'dev', '--', '--host', 'localhost', '--port', String(DEV_PORT), '--strictPort'], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  viteChild.once('exit', (code) => {
    if (!shuttingDown) {
      logErr(`Vite dev server stopped unexpectedly (code ${code ?? 1}).`);
      void shutdown(1);
    }
  });

  await waitForViteReady(viteChild);
  log(`Vite ready at ${DEV_URL} (frontend edits update live via HMR).`);

  const ok = await buildDebugRust();
  if (!ok) {
    await shutdown(1);
    return;
  }
  await launchDevApp();
  startRustWatchers();
  log('Ready. Release /Applications/AirCursor.app stays untouched; press Ctrl+C to stop Dev.');
}

main().catch((err) => {
  logErr(err instanceof Error ? err.message : String(err));
  void shutdown(1);
});
