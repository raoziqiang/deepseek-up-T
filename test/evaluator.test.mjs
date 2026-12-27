// 离线契约测试。只用合成事件、内存凭据和本机回环服务。
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import { test } from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import vm from 'node:vm';
import evaluator from '../plugins/dsh-evaluator/lib/index.js';
import { buildRequest, classifyModels, normalizeBaseUrl, parseAnswers } from '../plugins/dsh-evaluator/lib/protocols.js';
import { createController } from '../plugins/dsh-evaluator/lib/controller.js';
import { createSettings, publicConfig } from '../plugins/dsh-evaluator/lib/settings.js';
import { createService, EvaluationError, QUESTIONS } from '../plugins/dsh-evaluator/lib/service.js';
import { redact, toState } from '../plugins/dsh-evaluator/lib/trajectory.js';
import { recentTurns, readTurn } from '../plugins/dsh-evaluator/lib/turn-window.js';

const decisions = {
  id: 'langchain/raven-1:free', name: 'LangChain: raven-1 (free)',
  context_length: 5000000, pricing: { prompt: '0', completion: '0' },
  architecture: { output_modalities: ['decisions'] }, endpoints: ['/api/v1/decisions'],
};
const baseUrl = 'https://openrouter.ai';
const config = { mode: 'manual', baseUrl, key: 'examplePrivateValue', model: decisions.id, protocol: 'decisions' };
const answers = {
  completed: { type: 'noul', noul: 0.125 }, tool_error: { noul: 1 },
  repeated: { noul: 0 }, loop: { type: 'refusal' }, tests_passed: { noul: 0.05 },
};
const expected = { completed: 0.125, tool_error: 1, repeated: 0, loop: null, tests_passed: 0.05 };
const text = value => [{ type: 'text', text: value }];
function round(turn, start = 0) {
  return [
    ['turn/start', { turn }],
    ['user/message', { source: { kind: 'user' }, content: text('修复程序异常并运行测试') }],
    ['user/message', { source: { kind: 'system-prompt' }, content: text('internal-guidance') }],
    ['tool/call', { turn, name: 'shell', arguments: JSON.stringify({ command: 'npm test', extra: 'hidden-field' }) }],
    ['tool/result', { turn, message: { isError: true, content: text('tests failed · ' + config.key) },
      error: { code: 'EXIT_1', reason: 'private-reason' }, meta: { raw: 'private-meta' } }],
    ['assistant/message', { turn, message: { content: [{ type: 'thinking', text: 'private-thought' }, ...text('仍需修复')] } }],
    ['turn/end', { turn, reason: { kind: 'completed' } }],
  ].map(([type, data], i) => ({ seq: start + i, type, data, time: 1000 + i + start }));
}
function sessionFor(events) {
  return {
    id: 'local-session', header: {}, inheritedEventCount: 0, get seq() { return events.length; },
    async readEvents(start = 0, end = events.length) { return events.slice(start, end); },
  };
}
function memoryStore() {
  const records = new Map([['other/key', { kind: 'grant', payload: { marker: true } }]]);
  return {
    records,
    async readRecord(name) { return records.get(name); },
    async modifyRecord(name, change) {
      const data = await change(records.get(name));
      records.set(name, data);
      return data;
    },
  };
}

test('OpenRouter、第三方前缀和本地接口规范化，拒绝含凭据的地址', () => {
  for (const suffix of ['', '/', '/api/v1/', '/api/v1/decisions', '/api/v1/models']) {
    assert.equal(normalizeBaseUrl(baseUrl + suffix), baseUrl + '/api/v1');
  }
  assert.equal(normalizeBaseUrl('https://example.org/gateway/v2/'), 'https://example.org/gateway/v2');
  assert.equal(normalizeBaseUrl('http://127.0.0.1:3030'), 'http://127.0.0.1:3030/v1');
  for (const bad of ['http://example.org', 'https://name:bad@example.org', 'https://example.org?query=yes', 'file:///tmp']) {
    assert.throws(() => normalizeBaseUrl(bad));
  }
});

test('合并按能力去重，兼容不识别筛选的服务，不按模型 ID 写死', () => {
  const mix = { id: 'test/mixed', architecture: { output_modalities: ['text', 'decisions'] },
    endpoints: ['/api/v1/responses', '/api/v1/decisions'] };
  const textRows = [{ id: 'only-chat', endpoints: ['/v1/chat/completions'] }, { id: 'generic' },
    { id: 'response', endpoints: ['/v1/responses'] }, mix];
  const found = classifyModels(textRows, [...textRows, decisions, { id: 'other/evaluator' }, { id: 'only-audio', output_modalities: ['audio'] }]);
  const byId = Object.fromEntries(found.map(m => [m.id, m.protocols]));
  assert.deepEqual(byId, {
    'only-chat': ['chat'], generic: ['chat', 'responses'], response: ['responses'],
    'test/mixed': ['responses', 'decisions'], [decisions.id]: ['decisions'], 'other/evaluator': ['decisions'],
  });
  assert.equal(found.length, 6);
  const m = found.find(x => x.id === decisions.id);
  assert.equal(m.contextLength, 5000000);
  assert.equal(m.pricing.prompt, '0');
});

test('不同协议的 POST 路径、载荷、拒答、零概率和部分无效结果', () => {
  const state = [{ role: 'user', content: '任务' }, { role: 'assistant', content: '答复' }];
  const json = JSON.stringify({ answers });
  const chat = buildRequest('chat', 'x', state, QUESTIONS);
  const responses = buildRequest('responses', 'y', state, QUESTIONS);
  assert.equal(chat.path, '/chat/completions');
  assert.deepEqual(JSON.parse(chat.body.messages[1].content).state, state);
  assert.equal(responses.path, '/responses');
  assert.deepEqual(JSON.parse(responses.body.input[1].content[0].text).state, state);
  assert.deepEqual(buildRequest('decisions', 'z', state, QUESTIONS),
    { path: '/decisions', body: { model: 'z', state, questions: QUESTIONS } });
  assert.deepEqual(parseAnswers('decisions', { answers }, QUESTIONS), expected);
  assert.deepEqual(parseAnswers('chat', { choices: [{ message: { content: json } }] }, QUESTIONS), expected);
  assert.deepEqual(parseAnswers('responses', { output: [{ type: 'message', content: [{ type: 'output_text', text: json }] }] }, QUESTIONS), expected);
  assert.throws(() => parseAnswers('chat', { choices: [{ message: { content: json, refusal: 'declined' } }] }, QUESTIONS));
  assert.throws(() => parseAnswers('responses', { status: 'incomplete', output_text: json }, QUESTIONS));
  for (const value of ['0.8', NaN, -1, 1.3, true, null, undefined]) {
    assert.throws(() => parseAnswers('decisions', { answers: { completed: { noul: value } } }, QUESTIONS));
  }
});

test('仅提取允许的事件字段，长记录保留任务、测试尾部和收尾消息', () => {
  const raw = [
    'Authorization: Bearer never-auth', 'Cookie: sid=never-cookie; csrf=never-csrf',
    '{"api_key":"never-key"}', 'TOKEN=never-env', '--password never-cli',
    'https://user:never-url@example.org/file?arg=never-query', 'never-email@example.org',
    'C:\\Users\\never-user\\path', '/home/never-home/files',
    '-----BEGIN PRIVATE KEY-----\nnever-private\n-----END PRIVATE KEY-----',
  ].join('\n');
  assert.doesNotMatch(redact(raw), /never-/);
  const events = round(1);
  const safe = JSON.stringify(toState(events, [config.key]));
  assert.match(safe, /npm test/);
  assert.match(safe, /isError=true/);
  assert.doesNotMatch(safe, /examplePrivateValue|internal-guidance|private-|hidden-field/);
  const long = [events[1], ...Array.from({ length: 60 }, (_, i) => ({
    ...events[4], seq: i + 2, data: { message: { content: text('tests ' + 'x'.repeat(5000) + ' exit ' + i) } },
  })), { ...events[5], seq: 70 }, { ...events[6], seq: 71 }];
  const clipped = toState(long).map(m => m.content).join('');
  assert.ok(clipped.length <= 48000);
  for (const value of ['修复程序异常', '记录已截断', 'exit 59', '仍需修复']) assert.ok(clipped.includes(value));
});

test('默认关闭，独立保存在宿主凭据服务，地址变更绝不转发旧密钥', async () => {
  const store = memoryStore();
  const settings = createSettings(store);
  assert.equal((await settings.read()).mode, 'off');
  const saved = await settings.save(config);
  assert.ok(publicConfig(saved).hasKey);
  assert.ok(!JSON.stringify(publicConfig(saved)).includes(config.key));
  assert.equal((await settings.connection({ baseUrl: baseUrl + '/api/v1' })).key, config.key);
  assert.equal((await settings.connection({ baseUrl: 'https://other.example' })).key, '');
  await assert.rejects(settings.save({ ...config, key: '', baseUrl: 'https://other.example' }));
  assert.equal((await createSettings(store).read()).key, config.key);
  await settings.save({ ...config, mode: 'off', key: '', clearKey: true });
  assert.equal(publicConfig(await settings.read()).hasKey, false);
  assert.deepEqual(store.records.get('other/key').payload, { marker: true });
});

test('目录单路失败仍可查询，拒绝泄露远端异常，超时可中止', async () => {
  const fetchImpl = async url => url.endsWith('/models')
    ? Response.json({ data: [{ id: 'generic' }] })
    : new Response('private-server-details', { status: 429 });
  const service = createService(fetchImpl);
  const catalog = await service.discover(config);
  assert.equal(catalog.models[0].id, 'generic');
  assert.equal(catalog.warnings.length, 1);
  await assert.rejects(service.evaluate(config, round(1)), err =>
    err instanceof EvaluationError && /429/.test(err.message) && !/private/.test(err.message));
  const waiting = createService((url, opts) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('never returned')), 1000);
    opts.signal.addEventListener('abort', () => { clearTimeout(timer); reject(opts.signal.reason); });
  }), 15);
  await assert.rejects(waiting.evaluate(config, round(1)), /超时/);
});

test('按日志边界读取最近八轮，保留无轮次编号的用户消息，拒绝混入继承和损坏记录', async () => {
  const history = Array.from({ length: 90 }, (_, i) => round(i, 7 * i)).flat();
  const session = sessionFor(history);
  session.inheritedEventCount = 7;
  const calls = [];
  session.readEvents = async (a, b) => {
    calls.push([a, b]);
    return history.slice(a, b);
  };
  const latest = await recentTurns(session);
  assert.deepEqual(latest.map(r => r.turn), [89, 88, 87, 86, 85, 84, 83, 82]);
  assert.equal(calls.length, 1);
  assert.ok(calls[0][0] > session.inheritedEventCount);
  const found = await readTurn(session, 53);
  assert.deepEqual(found, round(53, 7 * 53));
  assert.ok(calls.every(([from]) => from >= session.inheritedEventCount));
  await assert.rejects(readTurn(session, 0));
  const broken = round(2);
  broken[3].data.turn = 3;
  await assert.rejects(readTurn(sessionFor(broken), 2));
  await assert.rejects(readTurn(sessionFor(round(2).slice(0, -1)), 2));
});

test('客户端加载器保留原设置项，在任务评估页和模型页各注册一个入口', () => {
  const source = fs.readFileSync(new URL('../plugins/dsh-evaluator/lib/client.js', import.meta.url), 'utf8');
  const slots = new Map();
  const disposers = [];
  const ctx = {
    effect(init) { disposers.push(init()); },
    slots: {
      inject(name, register) { return register(); },
      register(info, view) {
        assert.equal(typeof view, 'function');
        slots.set(info.name, info);
        return () => slots.delete(info.name);
      },
    },
  };
  const loader = { load({ id, factory }) {
    assert.equal(id, 'dsh-evaluator');
    factory(name => {
      assert.equal(name, 'react');
      return {};
    }).apply(ctx);
  } };
  vm.runInNewContext(source, { window: { __ModuleLoader__: loader } });
  assert.equal(slots.get('settings.section').label(), '任务评估');
  assert.ok(slots.has('settings.models.footer'));
  disposers.forEach(dispose => dispose());
  assert.equal(slots.size, 0);
});

test('自动模式只处理新的主任务结束事件，不补发历史，失败与取消互相隔离', async () => {
  const events = round(0);
  const session = sessionFor(events);
  const child = { ...session, id: 'child', header: { origin: 'subagent' } };
  let mode = 'off';
  let calls = 0;
  let finish;
  let runningSignal;
  const controller = createController({
    sessions: { list: () => [session, child] }, getConfig: async () => ({ ...config, mode }),
    evaluate: async (settings, received, signal) => {
      calls++;
      assert.equal(received[0].type, 'turn/start');
      assert.equal(received.at(-1).type, 'turn/end');
      assert.equal(received[1].type, 'user/message');
      assert.equal(received.length, 7);
      runningSignal = signal;
      return new Promise(resolve => { finish = resolve; });
    },
  });
  const end = events.at(-1);
  assert.equal(controller.onEvent(session, end), undefined);
  await tick();
  assert.equal(calls, 0);
  mode = 'manual';
  controller.onEvent(session, end);
  await tick();
  assert.equal(calls, 0);
  mode = 'auto';
  assert.equal((await controller.list()).length, 1);
  await tick();
  assert.equal(calls, 0);
  controller.onEvent(child, end);
  controller.onEvent(session, events[3]);
  controller.onEvent({ ...session, inheritedEventCount: 7 }, end);
  await tick();
  assert.equal(calls, 0);
  events.push(...round(1, events.length));
  const next = events.at(-1);
  assert.equal(controller.onEvent(session, next), undefined);
  controller.onEvent(session, next);
  await tick();
  assert.equal(calls, 1);
  assert.equal((await controller.list())[0].running, true);
  controller.reset();
  assert.equal(runningSignal.aborted, true);
  finish({ answers: expected });
  await tick();
  assert.equal((await controller.list())[0].result, null);
  controller.dispose();
  controller.onEvent(session, next);
  await tick();
  assert.equal(calls, 1);
});

test('宿主路由通过本机模拟服务执行完整评估，失败不影响下一轮', async t => {
  const calls = [];
  let fail = false;
  const remote = http.createServer(async (req, res) => {
    const parts = [];
    for await (const chunk of req) parts.push(chunk);
    const body = Buffer.concat(parts).toString();
    calls.push({ method: req.method, path: req.url, auth: req.headers.authorization, body });
    if (fail) { res.writeHead(503); res.end('never-show-this'); return; }
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'chat-only' }] }));
    if (req.url === '/v1/models?output_modalities=decisions') return res.end(JSON.stringify({ data: [decisions] }));
    if (req.url === '/v1/responses') return res.end(JSON.stringify({ output_text: JSON.stringify({ answers }) }));
    if (req.url === '/v1/chat/completions') return res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ answers }) } }] }));
    res.end(JSON.stringify({ answers }));
  });
  remote.listen(0, '127.0.0.1');
  await once(remote, 'listening');
  t.after(() => remote.close());
  const endpoint = 'http://127.0.0.1:' + remote.address().port;
  const events = round(2);
  const session = sessionFor(events);
  let route, listener, cleanup;
  const context = {
    sessions: { list: () => [session] }, credentials: memoryStore(),
    webServer: { register(r) { route = r; return () => { route = null; }; } },
    on(name, fn) { assert.equal(name, 'session/event'); listener = fn; return () => { listener = null; }; },
    effect(init) { cleanup = init(); },
  };
  evaluator.apply({ inject(services, apply) { apply(context); } });
  t.after(() => cleanup());
  assert.equal(route.auth, 'required');
  const host = http.createServer((req, res) => route.handler(req, res, { principal: { kind: req.headers.testpeer || 'owner' } }));
  host.listen(0, '127.0.0.1');
  await once(host, 'listening');
  t.after(() => host.close());
  async function invoke(action, input = {}, headers = {}) {
    const response = await fetch('http://127.0.0.1:' + host.address().port + route.path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-dsh-evaluator': '1', ...headers },
      body: JSON.stringify({ action, ...input }),
    });
    return { status: response.status, data: await response.json() };
  }
  assert.equal((await invoke('status', {}, { testpeer: 'guest' })).status, 403);
  assert.equal((await invoke('status', {}, { 'x-dsh-evaluator': '' })).status, 403);
  assert.equal((await invoke('status', { value: 'x'.repeat(18000) })).status, 413);
  assert.equal((await invoke('status')).data.config.mode, 'off');
  assert.equal((await invoke('evaluate', { sessionId: session.id, turn: 2 })).status, 422);
  assert.equal(calls.length, 0);
  const catalog = await invoke('discover', { baseUrl: endpoint, key: '' });
  assert.equal(catalog.data.models.length, 2);
  const incompatible = await invoke('save', { ...config, baseUrl: endpoint, protocol: 'chat' });
  assert.equal(incompatible.status, 422);
  assert.equal((await invoke('status')).data.config.mode, 'off');
  assert.deepEqual(calls.map(c => c.path).sort(), ['/v1/models', '/v1/models?output_modalities=decisions']);
  const task = { sessionId: session.id, turn: 2 };
  for (const [protocol, path] of [['chat', '/v1/chat/completions'], ['responses', '/v1/responses'], ['decisions', '/v1/decisions']]) {
    const settings = { ...config, baseUrl: endpoint, protocol, model: protocol === 'decisions' ? decisions.id : 'text-example' };
    const saved = await invoke('save', settings);
    assert.equal(saved.status, 200);
    assert.equal(saved.data.config.hasKey, true);
    assert.ok(!JSON.stringify(saved.data).includes(config.key));
    const response = await invoke('evaluate', task);
    assert.equal(response.status, 200);
    assert.deepEqual(response.data.answers, expected);
    const last = calls.at(-1);
    assert.equal(last.path, path);
    assert.equal(last.auth, 'Bearer ' + config.key);
    assert.ok(!last.body.includes(config.key));
    assert.match(last.body, /修复程序异常/);
    assert.doesNotMatch(last.body, /internal-guidance|private-|hidden-field/);
  }
  const body = JSON.parse(calls.at(-1).body);
  assert.deepEqual((await invoke('status')).data.config.protocols, ['decisions']);
  assert.equal(body.model, decisions.id);
  assert.deepEqual(body.questions, QUESTIONS);
  assert.ok(!body.messages && !body.input);
  assert.equal(body.state[0].role, 'user');
  assert.deepEqual((await invoke('status')).data.tasks[0].result.answers, expected);
  await invoke('save', { ...config, baseUrl: endpoint, mode: 'auto', key: '' });
  fail = true;
  const count = calls.length;
  events.push(...round(3, events.length));
  assert.equal(listener(session, events.at(-1)), undefined);
  for (let i = 0; i < 50; i++) {
    if ((await invoke('status')).data.tasks[0].error) break;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  const failed = (await invoke('status')).data.tasks[0];
  assert.match(failed.error, /503/);
  assert.doesNotMatch(failed.error, /never-show-this/);
  assert.equal(calls.length, count + 1);
  fail = false;
  events.push(...round(4, events.length));
  listener(session, events.at(-1));
  for (let i = 0; i < 50; i++) {
    if ((await invoke('status')).data.tasks[0].result) break;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.deepEqual((await invoke('status')).data.tasks[0].result.answers, expected);
  assert.equal(calls.length, count + 2);
});
