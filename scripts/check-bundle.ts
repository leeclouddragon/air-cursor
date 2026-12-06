#!/usr/bin/env bun
/**
 * Shared production bundle budget verifier (`bun run scripts/check-bundle.ts`).
 * Single source of truth used by both local `bun run verify` and GitHub Actions CI.
 */
import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const LIMIT_BYTES = 225_280; // 220 KB raw JS ceiling
const distAssets = join(process.cwd(), 'dist', 'assets');
const files = readdirSync(distAssets);

let totalJs = 0;
let gzipJs = 0;
let totalCss = 0;
let gzipCss = 0;

for (const file of files) {
  const buf = readFileSync(join(distAssets, file));
  if (file.endsWith('.js')) {
    totalJs += buf.length;
    gzipJs += gzipSync(buf).length;
  } else if (file.endsWith('.css')) {
    totalCss += buf.length;
    gzipCss += gzipSync(buf).length;
  }
}

const kb = (b: number) => `${(b / 1024).toFixed(1)} KB`;
const remaining = LIMIT_BYTES - totalJs;

const summary = [
  '### Frontend Bundle Telemetry',
  '',
  '| Metric | Value | Budget |',
  '| :--- | ---: | ---: |',
  `| Raw JS | ${totalJs} B (${kb(totalJs)}) | <= 220.0 KB (${LIMIT_BYTES} B) |`,
  `| Gzip JS | ${gzipJs} B (${kb(gzipJs)}) | — |`,
  `| Raw CSS | ${totalCss} B (${kb(totalCss)}) | — |`,
  `| Gzip CSS | ${gzipCss} B (${kb(gzipCss)}) | — |`,
  `| JS Headroom | ${remaining} B (${kb(remaining)}) | — |`,
  '',
].join('\n');

if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
}

console.log(
  `bundle-gate: raw JS ${totalJs} B (${kb(totalJs)}) / ${LIMIT_BYTES} B limit | gzip JS ${kb(gzipJs)} | raw CSS ${kb(totalCss)} | headroom ${kb(remaining)}`
);

if (totalJs === 0) {
  console.error('bundle-gate: dist/assets/*.js is empty — did you run `bun run build`?');
  process.exit(1);
}

if (totalJs > LIMIT_BYTES) {
  console.error(
    `bundle-gate: Frontend JS exceeded 220 KB budget (${totalJs} bytes > ${LIMIT_BYTES} bytes). Keep dependencies minimal.`
  );
  process.exit(1);
}
