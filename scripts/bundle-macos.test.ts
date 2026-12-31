import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assembleMacAppBundle, buildInfoPlist, CHANNEL_SPECS } from './bundle-macos';

describe('macOS dual-channel bundler', () => {
  test('release and dev channels use distinct bundle identifiers, names, and executables', () => {
    expect(CHANNEL_SPECS.release.identifier).toBe('dev.aircursor.app');
    expect(CHANNEL_SPECS.dev.identifier).toBe('dev.aircursor.app.dev');
    expect(CHANNEL_SPECS.release.displayName).not.toBe(CHANNEL_SPECS.dev.displayName);
    expect(CHANNEL_SPECS.release.executable).not.toBe(CHANNEL_SPECS.dev.executable);
  });

  test('buildInfoPlist generates valid XML with escaped metadata', () => {
    const plist = buildInfoPlist({
      displayName: 'AirCursor Dev',
      bundleName: 'AirCursor Dev',
      identifier: 'dev.aircursor.app.dev',
      executable: 'air-cursor-dev',
      version: '0.1.0',
    });
    expect(plist).toContain('<key>CFBundleIdentifier</key>\n  <string>dev.aircursor.app.dev</string>');
    expect(plist).toContain('<key>CFBundleDisplayName</key>\n  <string>AirCursor Dev</string>');
    expect(plist).toContain('<key>CFBundleExecutable</key>\n  <string>air-cursor-dev</string>');
    expect(plist).toContain('<key>CFBundleShortVersionString</key>\n  <string>0.1.0</string>');

    const escaped = buildInfoPlist({
      displayName: 'A & <B>',
      bundleName: 'A & <B>',
      identifier: 'dev.test.app',
      executable: 'bin',
      version: '1.0.0',
    });
    expect(escaped).toContain('A &amp; &lt;B&gt;');
  });

  test('assembleMacAppBundle stages and atomically replaces an existing .app bundle without residue', () => {
    const root = mkdtempSync(join(tmpdir(), 'aircursor-bundle-test-'));
    try {
      const binV1 = join(root, 'bin-v1');
      const binV2 = join(root, 'bin-v2');
      const icon = join(root, 'icon.icns');
      const dest = join(root, 'AirCursor Dev.app');
      writeFileSync(binV1, '#!/bin/sh\necho v1\n');
      writeFileSync(binV2, '#!/bin/sh\necho v2\n');
      writeFileSync(icon, 'fake-icns');

      const out1 = assembleMacAppBundle({
        destAppPath: dest,
        binaryPath: binV1,
        iconIcnsPath: icon,
        displayName: 'AirCursor Dev',
        bundleName: 'AirCursor Dev',
        identifier: 'dev.aircursor.app.dev',
        executable: 'air-cursor-dev',
        version: '0.1.0',
        codesign: false,
        refreshIconCache: false,
      });
      expect(out1).toBe(dest);
      const execPath = join(dest, 'Contents', 'MacOS', 'air-cursor-dev');
      expect(readFileSync(execPath, 'utf8')).toContain('echo v1');
      expect(statSync(execPath).mode & 0o111).toBeGreaterThan(0);
      expect(readFileSync(join(dest, 'Contents', 'Info.plist'), 'utf8')).toContain('dev.aircursor.app.dev');
      expect(existsSync(join(dest, 'Contents', 'Resources', 'icon.icns'))).toBe(true);

      // Atomic replacement over an existing bundle with extra stale file inside
      mkdirSync(join(dest, 'Contents', 'Extra'), { recursive: true });
      writeFileSync(join(dest, 'Contents', 'Extra', 'stale.txt'), 'old');

      assembleMacAppBundle({
        destAppPath: dest,
        binaryPath: binV2,
        iconIcnsPath: icon,
        displayName: 'AirCursor Dev',
        bundleName: 'AirCursor Dev',
        identifier: 'dev.aircursor.app.dev',
        executable: 'air-cursor-dev',
        version: '0.1.0',
        codesign: false,
        refreshIconCache: false,
      });

      expect(readFileSync(execPath, 'utf8')).toContain('echo v2');
      expect(existsSync(join(dest, 'Contents', 'Extra', 'stale.txt'))).toBe(false);
      const leftover = readdirSync(root).filter((f) => f.includes('.staging.') || f.includes('.old.'));
      expect(leftover).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
