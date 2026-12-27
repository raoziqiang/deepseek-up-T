import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { resolvePaths } from '../src/paths.mjs';

test('新版从安装目录选 Node，旧版回退到用户目录', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-runtime-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const install = path.join(root, 'app');
  for (const [key, value] of Object.entries({ DSH_HOME: home, DSH_UP_T_INSTALL_DIR: install })) {
    const old = process.env[key];
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
    process.env[key] = value;
  }
  const bin = 'dependencies/node/bin/node.exe';
  const local = path.join(home, 'dsh-runtimes/dsh-primary-runtime', bin);
  const packaged = path.join(install, 'resources/runtime/primary-runtime', bin);
  for (const file of [local, packaged]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'mock binary');
    assert.equal(resolvePaths().bundledNode, file);
  }
});
