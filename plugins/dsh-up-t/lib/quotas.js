// Quota lookups use the active Harness directory, never the dormant model catalog.
// Only explicit official deployments can reach the two fixed billing origins.
import { createHash } from 'node:crypto';
import { BALANCE_URL, MIN_REFRESH_MS, TIMEOUT_MS, parseBalance } from './balance.js';

const NAMES = new Map([
  ['deepseek-official', 'DeepSeek API'], ['deepseek', 'DeepSeek API'],
  ['deepseek-account', 'DeepSeek 账号'], ['openrouter', 'OpenRouter'],
  ['openai', 'OpenAI'], ['openai-codex', 'Codex'], ['jarves', 'Jarvis'], ['jarvis', 'Jarvis'],
]);
const TTL = 60_000;
const UNSUPPORTED = '该服务未提供可用的额度接口';
const OPENROUTER = 'https://openrouter.ai/api/v1';
const iso = t => new Date(t).toISOString();

function deployment(id, profile, env) {
  if (!profile || typeof profile !== 'object') return null;
  const native = id === 'deepseek-official' || id === 'deepseek';
  const base = profile.baseURL ?? (native ? env.DEEPSEEK_BASE_URL : undefined);
  let origin;
  if (base !== undefined) {
    try {
      const url = new URL(base);
      if (url.username || url.password || url.search || url.hash) return null;
      origin = url.origin;
    } catch { return null; }
  }
  if (origin === 'https://api.deepseek.com' || (!origin && native)) {
    if (profile.apiKeyEnv && profile.apiKeyEnv !== 'DEEPSEEK_API_KEY') return null;
    return { service: 'deepseek', ref: 'DEEPSEEK_API_KEY' };
  }
  if (origin === 'https://openrouter.ai' || (!origin && id === 'openrouter')) {
    if (profile.apiKeyEnv && profile.apiKeyEnv !== 'OPENROUTER_API_KEY') return null;
    return { service: 'openrouter', ref: 'OPENROUTER_API_KEY' };
  }
  return null;
}

function routes(ctx, env) {
  const llm = ctx.get('llm');
  const live = llm.listProviders();
  const directory = new Map(llm.listConfigurableProviders().map(d => [d.provider, d]));
  const settings = ctx.get('settings')?.describe({ redactSecrets: true }) ?? [];
  const sections = new Map(settings.map(s => [s.ns, s.value]));
  const rows = [];
  for (const { id } of live) {
    if (typeof id !== 'string' || !/^[a-z0-9_][\w.-]{0,79}$/i.test(id) || /^(sk-|gh[pousr]_|github_pat_)/i.test(id)) continue;
    const d = directory.get(id);
    const native = id === 'deepseek-official';
    const section = sections.get(d?.settingsNs ?? (native ? 'llm-deepseek' : 'llm-pi-ai'));
    const profile = (d?.settingsPath ?? (native ? [] : ['providers', id]))
      .reduce((v, k) => v && Object.hasOwn(v, k) ? v[k] : undefined, section);
    const target = deployment(id, profile, env);
    if (target && !native && profile.apiKeyEnv === undefined && /^[a-z][a-z0-9-]*$/.test(id)) {
      target.record = 'llm-pi-ai/' + id;
    }
    rows.push({ id, name: NAMES.get(id) ?? id, target });
  }
  return rows;
}

function amount(value) {
  if (typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value.trim())) value = Number(value);
  if (!Number.isFinite(value)) throw new Error('invalid amount');
  return value;
}

async function lookup(service, key, fetchImpl, signal, env) {
  async function read(url) {
    signal.throwIfAborted();
    const response = await fetchImpl(url, {
      method: 'GET', signal, redirect: 'error', credentials: 'omit',
      headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' },
    });
    if (!response.ok) throw Object.assign(new Error('quota lookup failed'), { status: response.status });
    return response.json();
  }

  if (service === 'deepseek') {
    const body = await read(BALANCE_URL);
    if (!Array.isArray(body?.balance_infos) || !body.balance_infos.length) throw new Error('invalid balance');
    const balances = body.balance_infos.map(row => {
      if (!['CNY', 'USD'].includes(row.currency)) throw new Error('invalid currency');
      return { label: '账户余额', remaining: amount(row.total_balance), unit: row.currency };
    });
    const { available, isLow, low, currency } = parseBalance(body, env);
    balances.sort((a, b) => Number(b.unit === currency) - Number(a.unit === currency));
    return { balances, available, isLow, low, status: available ? 'ok' : 'unavailable' };
  }
  // A key's cap is distinct from the account's purchased credits.
  const { data } = await read(OPENROUTER + '/key');
  if (data.limit_remaining != null) {
    return { status: 'ok', balances: [{ label: '密钥剩余额度', remaining: amount(data.limit_remaining), unit: 'USD',
      ...(data.limit == null ? {} : { total: amount(data.limit) }) }] };
  }
  if (data.limit !== null) throw new Error('missing key quota');
  try {
    const credits = (await read(OPENROUTER + '/credits')).data;
    const total = amount(credits.total_credits);
    return { status: 'ok', balances: [{ label: '账户余额', remaining: total - amount(credits.total_usage), total, unit: 'USD' }] };
  } catch (error) {
    if (error.status === 403) return { status: 'unsupported', balances: [], message: '密钥未设限，当前权限无法读取账户余额' };
    throw error;
  }
}

async function bounded(ms, run) {
  const ctrl = new AbortController();
  let timer;
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => { ctrl.abort(); reject(ctrl.signal.reason); }, ms);
    });
    return await Promise.race([run(ctrl.signal), timeout]);
  } finally { clearTimeout(timer); }
}

// Resolve only the credential the configured route uses. In particular, never
// replace a stored grant or a failed record read with a different account.
async function account({ id, name, target }, credentials, env, refs, signal) {
  const empty = { id, name, balances: [], updatedAt: null };
  const unsupported = { ...empty, status: 'unsupported', message: UNSUPPORTED };
  if (!target) return { row: unsupported };
  const { record, service, ref } = target;
  let value;
  if (record && credentials?.readRecord) {
    const saved = await credentials.readRecord(record);
    signal.throwIfAborted();
    if (saved != null) {
      if (saved.kind !== 'api-key' || !saved.key?.trim()) return { row: unsupported };
      value = saved.key;
    }
  }
  if (value === undefined) {
    if (!refs.has(ref)) refs.set(ref, credentials ? credentials.resolve(ref) : { value: env[ref] });
    value = (await refs.get(ref))?.value;
  }
  if (typeof value !== 'string' || !value.trim()) {
    return { row: { ...empty, status: 'unconfigured', message: '尚未配置 API 密钥' } };
  }
  const key = value.trim();
  const identity = service + ':' + createHash('sha256').update(key).digest('hex');
  return { row: empty, service, key, identity };
}

export function createQuotaService(ctx, {
  env = process.env, now = Date.now, fetchImpl = globalThis.fetch, timeoutMs = TIMEOUT_MS,
} = {}) {
  const cache = new Map();
  let inflight;

  async function query({ row: empty, service, key, identity }, force, startedAt) {
    if (!identity) return empty;
    const previous = cache.get(identity);
    const age = startedAt - previous?.at;
    if (age >= 0 && age < (force ? MIN_REFRESH_MS : TTL)) return { ...empty, ...previous.result };
    let result;
    try {
      const data = await bounded(timeoutMs, signal => lookup(service, key, fetchImpl, signal, env));
      result = { ...data, updatedAt: data.balances.length ? iso(now()) : null };
    } catch (err) {
      const message = err?.name === 'AbortError' ? '额度查询超时' : err?.status === 429 ? '查询过于频繁，请稍后重试' : '额度查询失败';
      result = previous?.result.updatedAt
        ? { ...previous.result, status: 'stale', message }
        : { status: 'error', message };
    }
    // A poll at t+60s must not reuse t's result just because the network took time.
    cache.set(identity, { at: startedAt, result });
    return { ...empty, ...result };
  }

  async function load(force) {
    const startedAt = now();
    const refs = new Map();
    const credentials = ctx.get('credentials');
    const accounts = await Promise.all(routes(ctx, env).map(async route => {
      try {
        return await bounded(timeoutMs, signal => account(route, credentials, env, refs, signal));
      } catch {
        return { row: { id: route.id, name: route.name, balances: [], updatedAt: null,
          status: 'error', message: '暂时无法读取账户配置' } };
      }
    }));
    const unique = new Map();
    for (const entry of accounts) {
      const id = entry.row.id;
      const group = entry.identity ?? 'route:' + id;
      if (!unique.has(group) || id === 'deepseek-official' || id === 'openrouter') unique.set(group, entry);
    }
    for (const identity of cache.keys()) if (!unique.has(identity)) cache.delete(identity);
    const providers = await Promise.all([...unique.values()].map(entry => query(entry, force, startedAt)));
    const updatedAt = providers.map(p => p.updatedAt).filter(Boolean).sort().at(-1) ?? null;
    return { providers, updatedAt };
  }

  return {
    get({ force = false } = {}) {
      if (!inflight) inflight = load(force).finally(() => { inflight = null; });
      return inflight;
    },
  };
}
