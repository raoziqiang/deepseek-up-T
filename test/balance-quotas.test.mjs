import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createQuotaService } from '../plugins/dsh-up-t/lib/quotas.js';

const ok = body => ({ ok: true, status: 200, json: async () => body });
const reply = () => ok({ balance_infos: [{ currency: 'CNY', total_balance: '0.00' }] });
function setup(fetchImpl, profiles = {}, opts = {}) {
  const refs = [];
  const providers = { 'deepseek-official': {}, ...profiles };
  const services = {
    llm: {
      listProviders: () => Object.keys(providers).map(id => ({ id, name: 'not public' })),
      listConfigurableProviders: () => [
        { provider: 'deepseek-official', settingsNs: 'llm-deepseek', settingsPath: [] },
        ...Object.keys(profiles).filter(id => id !== 'deepseek-official')
          .map(id => ({ provider: id, settingsNs: 'llm-pi-ai', settingsPath: ['providers', id] })),
      ],
    },
    settings: { describe({ redactSecrets }) {
      assert.equal(redactSecrets, true);
      return [{ ns: 'llm-deepseek', value: providers['deepseek-official'] }, { ns: 'llm-pi-ai', value: { providers: profiles } }];
    } },
    credentials: { resolve: async (ref) => { refs.push(ref); return { value: 'fake-private-' + ref }; } },
  };
  const service = createQuotaService({ get: name => services[name] }, { env: {}, fetchImpl, ...opts });
  return { ...service, refs, services };
}

test('仅查询官方同源账户，每个账户一次；保留不支持的供应商', async () => {
  const urls = [];
  const svc = setup(async (url, init) => {
    urls.push(url);
    assert.equal(init.redirect, 'error');
    assert.equal(init.method, 'GET');
    if (url.includes('deepseek')) return reply();
    return ok({ data: { limit_remaining: 6.5, limit: 10, label: 'fake-private' } });
  }, {
    openrouter: { apiKeyEnv: 'OPENROUTER_API_KEY' },
    alias: { baseURL: 'https://openrouter.ai/api/v1' },
    jarves: { baseURL: 'https://jarvisai.to/v1' }, openai: {},
  });
  const [answer, same] = await Promise.all([svc.get(), svc.get({ force: true })]);
  assert.deepEqual(answer, same);
  assert.deepEqual(urls, ['https://api.deepseek.com/user/balance', 'https://openrouter.ai/api/v1/key']);
  assert.deepEqual(svc.refs, ['DEEPSEEK_API_KEY', 'OPENROUTER_API_KEY']);
  assert.deepEqual(answer.providers.map(p => p.status), ['ok', 'ok', 'unsupported', 'unsupported']);
  assert.equal(answer.providers[0].balances[0].remaining, 0);
  assert.equal(answer.providers[1].balances[0].remaining, 6.5);
  assert.doesNotMatch(JSON.stringify(answer), /fake-private|apiKey|not public|https:/);
});

test('自定义端点或非同一用途凭据均不读取密钥', async () => {
  const svc = setup(() => assert.fail(), {
    'deepseek-official': { baseURL: 'https://api.deepseek.com.invalid' },
    openrouter: { baseURL: 'http://openrouter.ai' },
    alias: { baseURL: 'https://openrouter.ai', apiKeyEnv: 'OTHER' },
  });
  assert.ok((await svc.get()).providers.every(p => p.status === 'unsupported'));
  assert.deepEqual(svc.refs, []);
});

test('OpenRouter 未设密钥上限时按账户余额计算，未授权不显示虚构余额', async () => {
  for (const allowed of [true, false]) {
    const svc = setup(async url => {
      if (url.includes('deepseek')) return reply();
      if (url.endsWith('/key')) return ok({ data: { limit: null, limit_remaining: null } });
      assert.equal(url, 'https://openrouter.ai/api/v1/credits');
      return allowed ? ok({ data: { total_credits: 20, total_usage: 7 } }) : { ok: false, status: 403 };
    }, { openrouter: {} });
    const row = (await svc.get()).providers[1];
    assert.equal(row.status, allowed ? 'ok' : 'unsupported');
    assert.equal(row.balances[0]?.remaining, allowed ? 13 : undefined);
  }
});

test('失败保留最近一次结果，手动刷新限速，密钥变更不能复用旧值', async () => {
  let time = 0, calls = 0;
  const svc = setup(async () => {
    if (++calls === 1) return reply();
    throw new Error('fake-private');
  }, {}, { now: () => time });
  const read = async force => (await svc.get({ force })).providers[0];
  const first = await read();
  time = 9999;
  assert.deepEqual(await read(true), first);
  time = 10_000;
  assert.deepEqual(await read(), first);
  const stale = await read(true);
  assert.equal(calls, 2);
  assert.equal(stale.status, 'stale');
  assert.equal(stale.updatedAt, first.updatedAt);
  assert.doesNotMatch(JSON.stringify(stale), /fake-private/);
  svc.services.credentials.resolve = async () => ({ value: 'different' });
  assert.equal((await read()).status, 'error');
  svc.services.credentials.resolve = async () => undefined;
  assert.equal((await read()).status, 'unconfigured');
});

test('响应正文超时中止，坏数据不会当成零余额', async () => {
  let signal;
  const svc = setup(async (_, init) => {
    signal = init.signal;
    return { ok: true, json: () => new Promise(() => {}) };
  }, {}, { timeoutMs: 20 });
  assert.equal((await svc.get()).providers[0].status, 'error');
  assert.ok(signal.aborted);
  const bad = setup(() => ok({ balance_infos: [{ currency: 'USD', total_balance: null }] }));
  assert.equal((await bad.get()).providers[0].status, 'error');
});

test('跟随 pi-ai 账户，显式引用优先，未指定引用时优先保存的密钥，换号不复用缓存', async () => {
  const profiles = { openrouter: {} };
  const seen = [];
  const svc = setup(async (url, init) => {
    if (url.includes('deepseek')) return reply();
    seen.push(init.headers.Authorization);
    return ok({ data: { limit_remaining: seen.length, limit: 10 } });
  }, profiles);
  let record = { kind: 'api-key', key: 'stored-A' };
  svc.services.credentials.readRecord = async name => {
    assert.equal(name, 'llm-pi-ai/openrouter');
    return record;
  };
  const read = async () => (await svc.get()).providers[1];
  assert.equal((await read()).balances[0].remaining, 1);
  assert.deepEqual(seen, ['Bearer stored-A']);
  assert.deepEqual(svc.refs, ['DEEPSEEK_API_KEY']);
  record.key = 'stored-B';
  assert.equal((await read()).balances[0].remaining, 2);
  profiles.openrouter.apiKeyEnv = 'OPENROUTER_API_KEY';
  assert.equal((await read()).balances[0].remaining, 3);
  assert.deepEqual(seen, ['Bearer stored-A', 'Bearer stored-B', 'Bearer fake-private-OPENROUTER_API_KEY']);
  delete profiles.openrouter.apiKeyEnv;
  record = { kind: 'oauth', payload: { access: 'unsupported-private' } };
  assert.equal((await read()).status, 'unsupported');
  svc.services.credentials.readRecord = async () => { throw new Error('private failure'); };
  assert.equal((await read()).status, 'error');
  assert.equal(seen.length, 3);
  assert.doesNotMatch(JSON.stringify(await svc.get()), /stored-|private|apiKey/);
});

test('多条官方路由按实际账户合并，失效的同源账户不会冒用另一条的额度', async () => {
  const keys = [];
  const svc = setup(async (url, init) => {
    if (url.includes('deepseek')) return reply();
    keys.push(init.headers.Authorization);
    return ok({ data: { limit_remaining: 42, limit: 100 } });
  }, { openrouter: {}, office: { baseURL: 'https://openrouter.ai/api/v1' },
    backup: { baseURL: 'https://openrouter.ai/api/v1' } });
  svc.services.credentials.readRecord = async id => ({
    kind: 'api-key', key: id === 'llm-pi-ai/office' ? 'second' : 'first',
  });
  const answer = await svc.get();
  assert.deepEqual(answer.providers.map(p => p.id), ['deepseek-official', 'openrouter', 'office']);
  assert.deepEqual(keys.sort(), ['Bearer first', 'Bearer second']);
  assert.doesNotMatch(JSON.stringify(answer), /first|second|Bearer/);
});

test('每分钟轮询不因响应耗时跳过一轮，命中缓存时保留实际读数时间', async () => {
  let t = 0, calls = 0;
  const svc = setup(async () => { t += 500; calls++; return reply(); }, {}, { now: () => t });
  for (const base of [0, 60_000, 120_000, 180_000]) {
    t = base;
    const result = await svc.get();
    assert.equal(result.updatedAt, new Date(base + 500).toISOString());
    t += 1500;
    assert.equal((await svc.get()).updatedAt, result.updatedAt);
  }
  assert.equal(calls, 4);
});

test('DeepSeek 低余额、余额不足与网络失败分别保留，优先显示人民币', async () => {
  let t = 0, available = true, fail = false;
  const svc = setup(async () => {
    if (fail) throw new Error('offline');
    return ok({ is_available: available, balance_infos: [
      { currency: 'USD', total_balance: '90.00' }, { currency: 'CNY', total_balance: '12.00' },
    ] });
  }, {}, { now: () => t, env: { DSH_UP_T_BALANCE_LOW: '12' } });
  const read = async () => (await svc.get()).providers[0];
  const low = await read();
  assert.equal(low.balances[0].unit, 'CNY');
  assert.equal(low.isLow, true);
  assert.equal(low.available, true);
  assert.equal(low.low, 12);
  available = false;
  t += 60_000;
  const empty = await read();
  assert.equal(empty.available, false);
  assert.equal(empty.status, 'unavailable');
  fail = true;
  t += 60_000;
  const stale = await read();
  assert.equal(stale.status, 'stale');
  assert.equal(stale.available, false);
  assert.equal(stale.updatedAt, empty.updatedAt);
});
