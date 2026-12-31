#!/usr/bin/env bun
/**
 * macOS `.app` bundler for AirCursor dual-channel self-hosting:
 * - Release channel (`AirCursor.app`, `dev.aircursor.app`, `~/.air-cursor`)
 * - Dev channel (`AirCursor Dev.app`, `dev.aircursor.app.dev`, `~/.air-cursor-dev`)
 *
 * Uses staging + atomic directory swap so updating `/Applications/AirCursor.app`
 * never corrupts a running host instance.
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

export type BundleChannel = 'release' | 'dev';

export interface BundleSpec {
  channel: BundleChannel;
  displayName: string;
  bundleName: string;
  identifier: string;
  executable: string;
  defaultDest: string;
}

export const CHANNEL_SPECS: Record<BundleChannel, BundleSpec> = {
  release: {
    channel: 'release',
    displayName: 'AirCursor',
    bundleName: 'AirCursor',
    identifier: 'dev.aircursor.app',
    executable: 'air-cursor',
    defaultDest: '/Applications/AirCursor.app',
  },
  dev: {
    channel: 'dev',
    displayName: 'AirCursor Dev',
    bundleName: 'AirCursor Dev',
    identifier: 'dev.aircursor.app.dev',
    executable: 'air-cursor-dev',
    defaultDest: 'src-tauri/target/dev-bundle/AirCursor Dev.app',
  },
};

export interface InfoPlistInput {
  displayName: string;
  bundleName: string;
  identifier: string;
  executable: string;
  version: string;
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export function buildInfoPlist(input: InfoPlistInput): string {
  const esc = escapeXml;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDisplayName</key>
  <string>${esc(input.displayName)}</string>
  <key>CFBundleExecutable</key>
  <string>${esc(input.executable)}</string>
  <key>CFBundleIconFile</key>
  <string>icon</string>
  <key>CFBundleIdentifier</key>
  <string>${esc(input.identifier)}</string>
  <key>CFBundleName</key>
  <string>${esc(input.bundleName)}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${esc(input.version)}</string>
  <key>CFBundleVersion</key>
  <string>${esc(input.version)}</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
`;
}

export function readPackageVersion(repoRoot = process.cwd()): string {
  const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { version?: string };
  return pkg.version?.trim() || '0.1.0';
}

export interface AssembleOptions {
  destAppPath: string;
  binaryPath: string;
  iconIcnsPath: string;
  iconPngPath?: string;
  displayName: string;
  bundleName: string;
  identifier: string;
  executable: string;
  version: string;
  codesign?: boolean;
}

export function assembleMacAppBundle(opts: AssembleOptions): string {
  if (!existsSync(opts.binaryPath)) {
    throw new Error(`Compiled binary not found: ${opts.binaryPath}`);
  }
  if (!existsSync(opts.iconIcnsPath)) {
    throw new Error(`App icon not found: ${opts.iconIcnsPath}`);
  }

  const dest = resolve(opts.destAppPath);
  const parent = dirname(dest);
  const base = basename(dest);
  mkdirSync(parent, { recursive: true });

  const stamp = `${process.pid}-${Date.now()}`;
  const staging = join(parent, `.${base}.staging.${stamp}`);
  const backup = join(parent, `.${base}.old.${stamp}`);

  try {
    const macOsDir = join(staging, 'Contents', 'MacOS');
    const resDir = join(staging, 'Contents', 'Resources');
    mkdirSync(macOsDir, { recursive: true });
    mkdirSync(resDir, { recursive: true });

    const execTarget = join(macOsDir, opts.executable);
    copyFileSync(opts.binaryPath, execTarget);
    chmodSync(execTarget, 0o755);

    copyFileSync(opts.iconIcnsPath, join(resDir, 'icon.icns'));
    if (opts.iconPngPath && existsSync(opts.iconPngPath)) {
      copyFileSync(opts.iconPngPath, join(resDir, 'icon.png'));
    }

    writeFileSync(
      join(staging, 'Contents', 'Info.plist'),
      buildInfoPlist({
        displayName: opts.displayName,
        bundleName: opts.bundleName,
        identifier: opts.identifier,
        executable: opts.executable,
        version: opts.version,
      }),
      'utf8'
    );

    if (process.platform === 'darwin' && opts.codesign !== false) {
      const sign = spawnSync('codesign', ['--force', '--deep', '--sign', '-', staging], {
        stdio: 'pipe',
      });
      if (sign.status !== 0) {
        const stderr = sign.stderr?.toString().trim() || 'codesign failed';
        throw new Error(`Ad-hoc codesign failed: ${stderr}`);
      }
    }

    const hadExisting = existsSync(dest);
    if (hadExisting) {
      renameSync(dest, backup);
    }
    try {
      renameSync(staging, dest);
    } catch (swapErr) {
      if (hadExisting && existsSync(backup) && !existsSync(dest)) {
        renameSync(backup, dest);
      }
      throw swapErr;
    }

    if (hadExisting && existsSync(backup)) {
      rmSync(backup, { recursive: true, force: true });
    }

    if (process.platform === 'darwin') {
      spawnSync('xattr', ['-cr', dest], { stdio: 'ignore' });
    }

    return dest;
  } catch (err) {
    rmSync(staging, { recursive: true, force: true });
    throw err;
  }
}

function runOrThrow(cmd: string, args: string[], cwd: string) {
  const res = spawnSync(cmd, args, { cwd, stdio: 'inherit' });
  if (res.status !== 0) {
    throw new Error(`Command failed (${res.status ?? 'signal'}): ${cmd} ${args.join(' ')}`);
  }
}

function relaunchMacApp(identifier: string, appPath: string) {
  if (process.platform !== 'darwin') return;
  spawnSync(
    '/usr/bin/osascript',
    ['-e', `tell application id "${identifier}" to quit`],
    { stdio: 'ignore' }
  );
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    const running = spawnSync(
      '/usr/bin/osascript',
      ['-e', `application id "${identifier}" is running`],
      { encoding: 'utf8' }
    );
    if (running.stdout?.trim() === 'false') break;
    Bun.sleepSync(120);
  }
  runOrThrow('/usr/bin/open', ['-a', appPath], process.cwd());
}

function parseCliArgs(argv: string[]) {
  let channel: BundleChannel = 'release';
  let dest: string | null = null;
  let skipBuild = false;
  let relaunch = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--channel' && argv[i + 1]) {
      const next = argv[++i];
      if (next !== 'release' && next !== 'dev') {
        throw new Error(`Invalid --channel "${next}" (expected "release" or "dev")`);
      }
      channel = next;
    } else if (arg === '--dest' && argv[i + 1]) {
      dest = argv[++i];
    } else if (arg === '--skip-build') {
      skipBuild = true;
    } else if (arg === '--relaunch') {
      relaunch = true;
    } else if (arg === '-h' || arg === '--help') {
      console.log(
        [
          'Usage: bun run scripts/bundle-macos.ts [--channel release|dev] [--dest <path>] [--skip-build] [--relaunch]',
          '',
          'Defaults:',
          '  release -> /Applications/AirCursor.app      (dev.aircursor.app, ~/.air-cursor)',
          '  dev     -> src-tauri/target/dev-bundle/AirCursor Dev.app (dev.aircursor.app.dev, ~/.air-cursor-dev)',
        ].join('\n')
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { channel, dest, skipBuild, relaunch };
}

if (import.meta.main) {
  if (process.platform !== 'darwin') {
    console.error('bundle-macos.ts builds macOS .app bundles and requires macOS.');
    process.exit(1);
  }

  const root = resolve(dirname(import.meta.path), '..');
  const { channel, dest, skipBuild, relaunch } = parseCliArgs(process.argv.slice(2));
  const spec = CHANNEL_SPECS[channel];
  const version = readPackageVersion(root);

  if (!skipBuild) {
    if (channel === 'release') {
      console.log('[app:install] Building production frontend bundle...');
      runOrThrow('bun', ['run', 'build'], root);
      console.log('[app:install] Compiling Release Tauri binary (custom-protocol)...');
      runOrThrow(
        'cargo',
        [
          'build',
          '--manifest-path',
          'src-tauri/Cargo.toml',
          '--release',
          '--locked',
          '--features',
          'custom-protocol',
        ],
        root
      );
    } else {
      console.log('[app:bundle] Compiling Debug Tauri binary...');
      runOrThrow('cargo', ['build', '--manifest-path', 'src-tauri/Cargo.toml', '--locked'], root);
    }
  }

  const binaryPath = join(
    root,
    'src-tauri',
    'target',
    channel === 'release' ? 'release' : 'debug',
    'air-cursor'
  );
  const targetPath = dest ? resolve(root, dest) : resolve(root, spec.defaultDest);

  const installed = assembleMacAppBundle({
    destAppPath: targetPath,
    binaryPath,
    iconIcnsPath: join(root, 'src-tauri', 'icons', 'icon.icns'),
    iconPngPath: join(root, 'src-tauri', 'icons', 'icon.png'),
    displayName: spec.displayName,
    bundleName: spec.bundleName,
    identifier: spec.identifier,
    executable: spec.executable,
    version,
  });

  const dataDirHint = channel === 'release' ? '~/.air-cursor' : '~/.air-cursor-dev';
  console.log(`[app:install] Installed ${spec.displayName} v${version} -> ${installed}`);
  console.log(`[app:install] Bundle ID: ${spec.identifier} | Data dir: ${dataDirHint}`);

  if (relaunch) {
    console.log(`[app:install] Relaunching ${installed}...`);
    relaunchMacApp(spec.identifier, installed);
  } else if (channel === 'release') {
    console.log('[app:install] Quit and reopen AirCursor (or pass --relaunch) to run the new build.');
  }
}
