import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { diagnose } from '../vendor/route/diagnose-session.mjs';

test('命令行读取普通和压缩会话，损坏的输入不会回显原文或路径', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh route #'));
  t.after(() => fs.rmdirSync(dir));
  const cli = fileURLToPath(new URL('../vendor/route/diagnose-session.mjs', import.meta.url));
  const text = [
    { type: 'turn/start', data: { turn: 0 } },
    { type: 'turn/end', data: { turn: 0, reason: { error: {
      status: 404, message: 'unsupported_endpoint private-detail',
    } } } },
  ].map(e => JSON.stringify(e)).join('\r\n');
  function run(data, suffix) {
    const file = path.join(dir, 'private-detail.jsonl' + suffix);
    fs.writeFileSync(file, data);
    try {
      return spawnSync(process.execPath, [cli, file], { encoding: 'utf8', windowsHide: true });
    } finally {
      fs.unlinkSync(file);
    }
  }
  const plain = run(text, '');
  assert.equal(plain.status, 0);
  assert.deepEqual(JSON.parse(plain.stdout), { turn: 0, status: 404, code: 'unsupported_endpoint' });
  if (zlib.zstdCompressSync) {
    const compressed = run(zlib.zstdCompressSync(Buffer.from(text)), '.zstd');
    assert.equal(compressed.status, 0);
    assert.equal(compressed.stdout, plain.stdout);
  }
  const broken = run(text + '\nprivate-detail', '');
  assert.equal(broken.status, 1);
  assert.equal(broken.stdout, '');
  assert.doesNotMatch(broken.stderr, /private-detail/);
});

test('只报告轮次结束时匹配的错误，并隔离轮次模型', () => {
  const events = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'request/context', data: { provider: 'a', model: 'm1', contextWindow: 10 } },
    { type: 'turn/end', data: { turn: 1, reason: { error: { status: 413, message: 'side_request_payload_too_large: payload ~343634 tokens reaches the effective context window 271984' } } } },
    { type: 'turn/start', data: { turn: 2 } },
    { type: 'turn/end', data: { turn: 2, reason: { error: { status: 404, message: 'unsupported_endpoint' } } } },
  ];
  assert.deepEqual(diagnose(events), [
    { turn: 1, provider: 'a', model: 'm1', status: 413, code: 'side_request_payload_too_large', inputTokens: 343634, effectiveWindow: 271984, excess: 71650 },
    { turn: 2, provider: undefined, model: undefined, status: 404, code: 'unsupported_endpoint' },
  ]);
});

test('同一轮只计结束事件，不返回原始错误、消息、鉴权信息或无关 HTTP 错误', () => {
  const error = { status: 404, message: 'unsupported_endpoint: private-detail' };
  const events = [
    { type: 'turn/start', data: { turn: 14 } },
    { type: 'user/message', data: { content: 'private-detail' } },
    { type: 'request/context', data: { provider: 'jarves', model: 'gpt-6.3-astra' } },
    { type: 'assistant/attempt', data: { turn: 14, error } },
    { type: 'turn/end', data: { turn: 14, reason: { error } } },
    { type: 'turn/end', data: { turn: 14, reason: { error } } },
    { type: 'turn/start', data: { turn: 15 } },
    { type: 'turn/end', data: { turn: 15, reason: { error: { status: 404, message: 'not found' } } } },
    { type: 'turn/start', data: { turn: 17 } },
    { type: 'request/context', data: { provider: 'https://private.invalid', model: 'sk-fake-test' } },
    { type: 'turn/end', data: { turn: 17, reason: { error: {
      status: 413, message: 'side_request_payload_too_large without numbers',
    } } } },
  ];
  assert.deepEqual(diagnose(events), [
    { turn: 14, provider: 'jarves', model: 'gpt-6.3-astra', status: 404, code: 'unsupported_endpoint' },
    { turn: 17, provider: undefined, model: undefined, status: 413, code: 'side_request_payload_too_large' },
  ]);
});
