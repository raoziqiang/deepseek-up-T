// Run with the installed Electron in Node mode. No live host, profile, or API key.
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { setImmediate as tick } from 'node:timers/promises';
import { installDesktopRoutes } from '../../plugins/dsh-up-t/lib/conversation-routes.js';

const require = createRequire(import.meta.url);
const host = path.join(process.resourcesPath, 'app.asar/dsh/node_modules/@deepseek-ai');
const { Context } = require(path.join(host, 'cordis'));
const llm = require(path.join(host, 'dsh-llm/lib/index.js'));
const pi = require(path.join(host, 'dsh-llm-pi-ai/lib/index.js'));
const root = new Context();
const service = new llm.LlmRuntime(root);
const synthetic = { apiKeyEnv: 'SYNTHETIC_ONLY' };
const jarves = {
  ...synthetic, api: 'openai-completions', baseURL: 'https://jarvisai.to/v1',
  models: [{ id: 'gpt-6.1-sol' }, { id: 'gpt-6.3-astra' }],
};
pi.apply(root, pi.Config({ providers: {
  jarves,
  other: { ...jarves, baseURL: 'http://127.0.0.1:1/v1' },
  // Exercise both explicit call limits and pi-ai's catalog default.
  openai: { ...synthetic, models: [{ id: 'gpt-6.2-sol', contextWindow: 272000 }] },
} }));
const adapter = service.registration('openai').adapter;
adapter.config.resolveApiKey = async () => 'sk-synthetic-offline';
const original = adapter.streamWithSnapshot;

const sent = [];
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body);
  sent.push({ endpoint: new URL(url).pathname, body });
  if (!body.input) return new Response('{"error":{"message":"unsupported_endpoint"}}', { status: 404 });
  const item = { id: 'msg_1', type: 'message', role: 'assistant', status: 'in_progress', content: [] };
  const part = { type: 'output_text', text: '', annotations: [] };
  const done = { ...item, status: 'completed', content: [{ ...part, text: 'OK' }] };
  const ref = { item_id: item.id, output_index: 0, content_index: 0 };
  const response = { id: 'resp_1', model: body.model, status: 'in_progress', output: [] };
  const events = [
    { type: 'response.created', response },
    { type: 'response.output_item.added', output_index: 0, item },
    { type: 'response.content_part.added', ...ref, part },
    { type: 'response.output_text.delta', ...ref, delta: 'OK' },
    { type: 'response.content_part.done', ...ref, part: done.content[0] },
    { type: 'response.output_item.done', output_index: 0, item: done },
    { type: 'response.completed', response: { ...response, status: 'completed', output: [done],
      usage: { input_tokens: 3, output_tokens: 1, total_tokens: 4 } } },
  ];
  return new Response(events.map(e => 'event: ' + e.type + '\ndata: ' + JSON.stringify(e) + '\n\n').join(''),
    { headers: { 'content-type': 'text/event-stream' } });
};

const longText = 'test '.repeat(335000);
async function send({ provider = 'openai', model = 'gpt-6.2-sol', purpose, primary = true,
  text = longText, limit = 128000 } = {}) {
  const config = { provider, model, ...(limit === null ? {} : { maxTokens: limit }) };
  const request = Object.freeze({
    ...config, sessionId: 'offline', purpose,
    messages: [{ id: 'u', role: 'user', content: [{ type: 'text', text }] }],
    tools: [{ name: 'sample', description: 'sample', parameters: { type: 'object', properties: {} } }],
  });
  if (primary) llm.markAgentLoopRequest(request);
  const prepared = await service.prepareCall(config);
  let reason;
  for await (const chunk of prepared.stream(request)) {
    if (chunk.type === 'finish') reason = chunk.reason.kind;
  }
  return reason;
}

globalThis.__BILI_DSH_COMPACTION_VERDICT__ = 'active';
await send();
assert.equal(sent.pop().body.max_output_tokens, 16, 'reproduce the host clamp');
const plugin = root.plugin({ name: 'route-test', apply: installDesktopRoutes });
await tick();
for (const model of ['gpt-6.1-sol', 'gpt-6.3-astra']) {
  assert.equal(await send({ provider: 'jarves', model, text: 'test' }), 'stop');
  const { endpoint, body } = sent.pop();
  assert.equal(endpoint, '/v1/responses');
  assert.ok(body.input && !body.messages);
  assert.equal(body.tools[0].name, 'sample');
}
await send({ provider: 'other', model: 'gpt-6.1-sol', text: 'test' });
assert.equal(sent.pop().endpoint, '/v1/chat/completions');
assert.equal(await send({ provider: 'jarves', model: 'gpt-6.1-sol', purpose: 'session-title',
  text: 'title', limit: 96 }), 'stop');
const title = sent.pop();
assert.equal(title.endpoint, '/v1/responses');
assert.equal(title.body.max_output_tokens, 96);
const results = await Promise.all([send(), send({ purpose: 'session-title' }), send({ primary: false })]);
assert.deepEqual(results, ['stop', 'stop', 'stop']);
assert.deepEqual(sent.splice(0).map(x => x.body.max_output_tokens).sort((a, b) => a - b), [16, 16, 128000]);
for (const [limit, expected] of [[null, 128000], [4096, 4096], [16, 16], [96, 16]]) {
  await send({ limit });
  assert.equal(sent.pop().body.max_output_tokens, expected, 'long primary request, limit=' + limit);
}
await send({ purpose: 'session-title', limit: null });
assert.equal(sent.pop().body.max_output_tokens, 16);
globalThis.__BILI_DSH_COMPACTION_VERDICT__ = 'inactive';
for (const limit of [128000, null]) {
  await send({ limit });
  assert.equal(sent.pop().body.max_output_tokens, 16);
}
await plugin.dispose();
await tick();
assert.equal(adapter.streamWithSnapshot, original);
console.log('desktop routing OK');
