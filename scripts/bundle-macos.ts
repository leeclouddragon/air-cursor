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
  statSync,
  utimesSync,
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
  refreshIconCache?: boolean;
  refreshDockOnIconChange?: boolean;
}

const LSREGISTER =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

function filesEqual(a: string, b: string): boolean {
  if (!existsSync(a) || !existsSync(b)) return false;
  try {
    return readFileSync(a).equals(readFileSync(b));
  } catch {
    return false;
  }
}

export function refreshMacIconCache(appPath: string, restartDock = false) {
  if (process.platform !== 'darwin') return;
  const now = new Date();
  for (const p of [
    appPath,
    join(appPath, 'Contents', 'Info.plist'),
    join(appPath, 'Contents', 'Resources', 'icon.icns'),
  ]) {
    if (existsSync(p)) {
      try {
        utimesSync(p, now, now);
      } catch {
        // ignore
      }
    }
  }
  if (existsSync(LSREGISTER)) {
    spawnSync(LSREGISTER, ['-f', appPath], { stdio: 'ignore' });
  }
  if (restartDock) {
    spawnSync('/usr/bin/killall', ['Dock'], { stdio: 'ignore' });
  }
}

const DEV_ICON_SWIFT = `
import AppKit
import Foundation

let args = CommandLine.arguments
guard args.count >= 3 else { exit(2) }
let srcPath = args[1]
let dstPath = args[2]

guard let srcImg = NSImage(contentsOfFile: srcPath),
      let srcCg = srcImg.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
  fputs("Failed to load source icon\\n", stderr)
  exit(1)
}

let size = 1024
let colorSpace = CGColorSpaceCreateDeviceRGB()
guard let ctx = CGContext(
  data: nil,
  width: size,
  height: size,
  bitsPerComponent: 8,
  bytesPerRow: 0,
  space: colorSpace,
  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
) else { exit(1) }

ctx.interpolationQuality = .high
// Draw the full base icon (keeps macOS HIG drop shadow and 824x824 squircle plate)
ctx.draw(srcCg, in: CGRect(x: 0, y: 0, width: size, height: size))

// Clip overlay strictly to the 824x824 HIG squircle (x=100, y=100, rx=185.4)
let plate = CGRect(x: 100, y: 100, width: 824, height: 824)
let squircle = CGPath(roundedRect: plate, cornerWidth: 185.4, cornerHeight: 185.4, transform: nil)

// Subtle amber inner border around the white squircle plate (under the bottom band)
ctx.saveGState()
ctx.addPath(squircle)
ctx.clip()
ctx.addPath(squircle)
ctx.setStrokeColor(CGColor(srgbRed: 0.851, green: 0.467, blue: 0.024, alpha: 0.45))
ctx.setLineWidth(18)
ctx.strokePath()

// Crisp amber bottom band (y=100..294 in CG bottom-left coordinates)
let bandTop: CGFloat = 294.0
let bandRect = CGRect(x: 100, y: 100, width: 824, height: bandTop - 100)
let colors = [
  CGColor(srgbRed: 0.706, green: 0.325, blue: 0.035, alpha: 1.0),
  CGColor(srgbRed: 0.851, green: 0.467, blue: 0.024, alpha: 1.0),
] as CFArray
if let grad = CGGradient(colorsSpace: colorSpace, colors: colors, locations: [0.0, 1.0]) {
  ctx.saveGState()
  ctx.clip(to: bandRect)
  ctx.drawLinearGradient(
    grad,
    start: CGPoint(x: 512, y: 100),
    end: CGPoint(x: 512, y: bandTop),
    options: []
  )
  ctx.restoreGState()
}
// Subtle top separator hairline along the ribbon edge
ctx.setFillColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.25))
ctx.fill(CGRect(x: 100, y: bandTop - 3, width: 824, height: 3))

// Crisp bold "DEV" label centered inside the amber band
let nsCtx = NSGraphicsContext(cgContext: ctx, flipped: false)
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = nsCtx
let font = NSFont.systemFont(ofSize: 128, weight: .heavy)
let attrs: [NSAttributedString.Key: Any] = [
  .font: font,
  .foregroundColor: NSColor.white,
  .kern: 12.0,
]
let text = NSAttributedString(string: "DEV", attributes: attrs)
let textSize = text.size()
let tx = (CGFloat(size) - textSize.width) / 2.0 + 4.0
let ty = 100.0 + (bandTop - 100.0 - textSize.height) / 2.0 + 2.0
text.draw(at: NSPoint(x: tx, y: ty))
NSGraphicsContext.restoreGraphicsState()

ctx.restoreGState()

guard let outCg = ctx.makeImage() else { exit(1) }
let rep = NSBitmapImageRep(cgImage: outCg)
guard let pngData = rep.representation(using: .png, properties: [:]) else { exit(1) }
try pngData.write(to: URL(fileURLWithPath: dstPath))
`;

export function ensureDevIcons(
  srcPngPath: string,
  cacheDir: string
): { icnsPath: string; pngPath: string } | null {
  if (process.platform !== 'darwin' || !existsSync(srcPngPath)) return null;
  mkdirSync(cacheDir, { recursive: true });
  const pngPath = join(cacheDir, 'dev-icon.png');
  const icnsPath = join(cacheDir, 'dev-icon.icns');
  const stampPath = join(cacheDir, 'dev-icon.stamp');

  const srcStat = statSync(srcPngPath);
  const stamp = `v2:${srcStat.size}:${Math.floor(srcStat.mtimeMs)}`;
  if (
    existsSync(pngPath) &&
    existsSync(icnsPath) &&
    existsSync(stampPath) &&
    readFileSync(stampPath, 'utf8').trim() === stamp
  ) {
    return { icnsPath, pngPath };
  }

  const swiftFile = join(cacheDir, 'render-dev-icon.swift');
  writeFileSync(swiftFile, DEV_ICON_SWIFT, 'utf8');
  const render = spawnSync('/usr/bin/swift', [swiftFile, srcPngPath, pngPath], {
    stdio: 'pipe',
  });
  rmSync(swiftFile, { force: true });
  if (render.status !== 0 || !existsSync(pngPath)) {
    return null;
  }

  const iconset = join(cacheDir, `AirCursorDev-${process.pid}.iconset`);
  rmSync(iconset, { recursive: true, force: true });
  mkdirSync(iconset, { recursive: true });
  try {
    const sizes: Array<[number, string]> = [
      [16, 'icon_16x16.png'],
      [32, 'icon_16x16@2x.png'],
      [32, 'icon_32x32.png'],
      [64, 'icon_32x32@2x.png'],
      [128, 'icon_128x128.png'],
      [256, 'icon_128x128@2x.png'],
      [256, 'icon_256x256.png'],
      [512, 'icon_256x256@2x.png'],
      [512, 'icon_512x512.png'],
    ];
    for (const [px, name] of sizes) {
      const res = spawnSync('/usr/bin/sips', ['-z', String(px), String(px), pngPath, '--out', join(iconset, name)], {
        stdio: 'ignore',
      });
      if (res.status !== 0) return null;
    }
    copyFileSync(pngPath, join(iconset, 'icon_512x512@2x.png'));

    const pack = spawnSync('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', icnsPath], {
      stdio: 'pipe',
    });
    if (pack.status !== 0 || !existsSync(icnsPath)) return null;
    writeFileSync(stampPath, stamp, 'utf8');
    return { icnsPath, pngPath };
  } finally {
    rmSync(iconset, { recursive: true, force: true });
  }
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

  const oldIcns = join(dest, 'Contents', 'Resources', 'icon.icns');
  const iconChanged = !filesEqual(oldIcns, opts.iconIcnsPath);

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
      if (opts.refreshIconCache !== false) {
        refreshMacIconCache(dest, Boolean(opts.refreshDockOnIconChange && iconChanged));
      }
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
  const baseIcns = join(root, 'src-tauri', 'icons', 'icon.icns');
  const basePng = join(root, 'src-tauri', 'icons', 'icon.png');
  const devIcons =
    channel === 'dev'
      ? ensureDevIcons(basePng, join(root, 'src-tauri', 'target', 'dev-bundle', 'icons'))
      : null;

  const installed = assembleMacAppBundle({
    destAppPath: targetPath,
    binaryPath,
    iconIcnsPath: devIcons?.icnsPath ?? baseIcns,
    iconPngPath: devIcons?.pngPath ?? basePng,
    displayName: spec.displayName,
    bundleName: spec.bundleName,
    identifier: spec.identifier,
    executable: spec.executable,
    version,
    refreshDockOnIconChange: channel === 'release',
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
