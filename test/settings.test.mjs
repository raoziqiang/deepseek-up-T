// dsh-up-t 不再向设置页插入条目。握手与独立的余额脚本不能依赖这些条目。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const src = readFileSync(new URL('../plugins/dsh-up-t/lib/client.js', import.meta.url), 'utf8');

function load(fetch) {
  const window = { __ModuleLoader__: { load(spec) { plugin = spec.factory(); } } };
  const touches = [];
  let plugin;
  Object.defineProperty(window, 'dshWhaleCharm', {
    get() { touches.push('charm'); },
  });
  const ctx = {
    effect: fn => fn(),
    slots: {
      inject(name, fn) { touches.push(name); return fn(); },
      register(entry) { touches.push(entry.id); },
    },
  };
  vm.runInNewContext(src, { window, fetch });
  plugin.apply(ctx);
  return touches;
}

test('加载时只向宿主握手，不注册管理页或挂件开关，不操作桌面挂件', () => {
  const calls = [];
  const touches = load(async (url, options) => { calls.push({ url, options }); });
  assert.deepEqual(touches, []);
  assert.equal(calls.length, 1);
  const [{ url, options }] = calls;
  assert.equal(url, '/dsh-up-t/seen');
  assert.equal(options.method, 'POST');
  assert.equal(options.headers['x-dsh-up-t'], '1');
  assert.equal(options.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(options.body), { via: 'bundle' });
});

test('离线或握手失败时不影响外壳启动', () => {
  assert.deepEqual(load(undefined), []);
  assert.deepEqual(load(() => { throw new Error('offline'); }), []);
  assert.deepEqual(load(async () => { throw new Error('offline'); }), []);
});
