#!/usr/bin/env node
// AI Website Modifier — extension build driver (no dependencies).
// Runs the three entry bundles (background, content, popup/options pages)
// sequentially into dist/ (Chrome) or dist-firefox/ (Firefox).
// Usage: node scripts/build.mjs [--firefox] [--watch]
import { execFileSync, spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const browser = process.argv.includes('--firefox') ? 'firefox' : 'chrome';
const watch = process.argv.includes('--watch');
const outDir = browser === 'firefox' ? 'dist-firefox' : 'dist';
const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
const configs = ['vite.background.config.ts', 'vite.content.config.ts', 'vite.pages.config.ts', 'vite.offscreen.config.ts'];
const env = { ...process.env, AWM_BROWSER: browser };

if (!watch) {
  rmSync(path.join(root, outDir), { recursive: true, force: true });
  for (const config of configs) {
    console.log(`\n=== ${browser}: ${config} ===`);
    execFileSync(process.execPath, [viteBin, 'build', '-c', config], {
      cwd: root,
      env,
      stdio: 'inherit',
    });
  }
  console.log(`\nbuild ok -> ${outDir}/`);
} else {
  console.log(`watching (${browser}) — stop with Ctrl+C`);
  const children = configs.map((config) =>
    spawn(process.execPath, [viteBin, 'build', '--watch', '-c', config], {
      cwd: root,
      env,
      stdio: 'inherit',
    }),
  );
  const stop = () => children.forEach((c) => c.kill());
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
