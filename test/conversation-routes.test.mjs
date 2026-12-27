import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolvePaths } from '../src/paths.mjs';
import { readAsarEntry } from '../src/asar.mjs';
import { repairBudget } from '../plugins/dsh-up-t/lib/conversation-routes.js';

test('只恢复 Responses 的长历史工具请求预算，遵守显式上限', () => {
  const model = { provider: 'openai', id: 'gpt-6.2-sol', api: 'openai-responses', maxTokens: 4096 };
  const payload = {
    max_output_tokens: 16,
    input: [{ type: 'additional_tools', tools: [{ type: 'function' }] }],
  };

  const fixed = repairBudget(payload, model, 1000);
  assert.notStrictEqual(fixed, payload);
  assert.equal(fixed.max_output_tokens, 1000);
  assert.equal(payload.max_output_tokens, 16);
  assert.equal(repairBudget(payload, model, 8000).max_output_tokens, 4096);

  const rejected = [
    [payload, { ...model, id: 'other' }, 1000],
    [payload, { ...model, api: 'other' }, 1000],
    [payload, model, 200],
    [payload, model, 16],
    [payload, { ...model, provider: 'other' }, 1000],
    [{ ...payload, max_output_tokens: 17 }, model, 1000],
    [{ ...payload, tools: [{ type: 'function' }] }, model, 1000],
    [{ ...payload, input: [{ type: 'additional_tools', tools: [] }] }, model, 1000],
  ];

  for (const [p, m, limit] of rejected) {
    assert.strictEqual(repairBudget(p, m, limit), p);
  }
});

test('在桌面内置适配器中验证 Responses、主辅请求隔离与卸载', (t) => {
  const { asar, installDir } = resolvePaths();
  const exe = process.env.DSH_UP_T_ELECTRON || path.join(installDir, 'DeepSeek Harness.exe');
  if (!fs.existsSync(exe) || !fs.existsSync(asar)) return t.skip('未安装 Harness 桌面版');
  const meta = readAsarEntry(asar, 'dsh/node_modules/@deepseek-ai/dsh-llm-pi-ai/package.json');
  if (!meta || !['0.3.0-rc.4', '0.3.0-rc.5'].includes(JSON.parse(meta).version)) {
    return t.skip('宿主适配器版本不匹配');
  }
  const fixture = fileURLToPath(new URL('./fixtures/desktop-routes.mjs', import.meta.url));
  const result = spawnSync(exe, [fixture], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8', windowsHide: true, timeout: 30000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /desktop routing OK/);
});
