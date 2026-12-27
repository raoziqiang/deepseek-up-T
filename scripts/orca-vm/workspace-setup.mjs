#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    cwd: ROOT,
    stdio: 'inherit',
    windowsHide: true,
    ...opts,
  });
  if (res.error) {
    console.error(`[setup] Failed to start ${cmd}: ${res.error.message}`);
    process.exit(1);
  }
  if (res.status !== 0) {
    console.error(`[setup] Command failed (${res.status}): ${cmd} ${args.join(' ')}`);
    process.exit(res.status ?? 1);
  }
}

const major = Number(process.versions.node.split('.')[0]);
if (!Number.isFinite(major) || major < 20) {
  console.error(`[setup] Node.js >= 20 is required (found ${process.versions.node}).`);
  process.exit(1);
}

console.log(`[setup] Node.js v${process.versions.node} in ${ROOT}`);

// Avoid Windows MAX_PATH issues on deep paths while remaining a harmless setting on Linux/macOS.
run('git', ['config', 'core.longpaths', 'true']);

// Install root npm dependencies only if package.json declares any.
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const hasDeps =
  Object.keys(pkg.dependencies || {}).length > 0 ||
  Object.keys(pkg.devDependencies || {}).length > 0 ||
  Object.keys(pkg.optionalDependencies || {}).length > 0;

if (hasDeps) {
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  run(npmCmd, ['install']);
} else {
  console.log('[setup] Zero npm dependencies in package.json; skipping npm install.');
}

// Verify cross-platform project CLI and memory lint check cleanly.
run(process.execPath, ['src/cli.mjs', 'memory', 'lint']);
console.log('[setup] Workspace setup complete.');
