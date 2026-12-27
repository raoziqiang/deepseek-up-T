import { normalizeBaseUrl } from './protocols.js';
import { EvaluationError } from './service.js';

const DEFAULTS = Object.freeze({
  mode: 'off',
  baseUrl: 'https://openrouter.ai/api/v1',
  model: '',
  protocol: 'decisions',
  key: '',
});

const MODES = new Set(['off', 'manual', 'auto']);
const PROTOCOLS = new Set(['chat', 'responses', 'decisions']);
const SETTINGS_KEY = 'dsh-evaluator/settings';

function fail(message) {
  throw new EvaluationError(message);
}

function normalizeAddress(value) {
  if (typeof value !== 'string' || !value.trim()) {
    fail('API 地址无效');
  }

  try {
    return normalizeBaseUrl(value);
  } catch {
    fail('请填写 HTTPS 或本机 HTTP 地址，地址中不能包含凭据或查询参数。');
  }
}

function validateStored(record) {
  if (record == null) return { ...DEFAULTS };
  if (record.kind !== 'grant' || record.payload?.version !== 1) fail('设置格式无效');
  const { mode, baseUrl, model, protocol, key, protocols } = record.payload;
  if (!MODES.has(mode) || !PROTOCOLS.has(protocol) ||
      typeof model !== 'string' || typeof key !== 'string') {
    fail('设置格式无效');
  }
  const supported = Array.isArray(protocols) ? protocols.filter(p => PROTOCOLS.has(p)) : [];
  return { mode, baseUrl: normalizeAddress(baseUrl), model, protocol, key, protocols: supported };
}

function validateInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail('设置输入无效');
  }

  const allowed = new Set([
    'mode',
    'baseUrl',
    'model',
    'protocol',
    'key',
    'clearKey',
  ]);

  if (Object.keys(input).some((name) => !allowed.has(name))) {
    fail('设置输入无效');
  }
  if (
    !MODES.has(input.mode) ||
    !PROTOCOLS.has(input.protocol) ||
    typeof input.model !== 'string' ||
    typeof input.baseUrl !== 'string' ||
    (input.key !== undefined && typeof input.key !== 'string') ||
    (input.clearKey !== undefined && typeof input.clearKey !== 'boolean')
  ) {
    fail('设置输入无效');
  }

  return input;
}

export function createSettings(store) {
  if (
    !store ||
    typeof store.readRecord !== 'function' ||
    typeof store.modifyRecord !== 'function'
  ) {
    fail('设置存储不可用');
  }

  async function read() {
    try {
      return validateStored(await store.readRecord(SETTINGS_KEY));
    } catch (error) {
      if (error instanceof EvaluationError) throw error;
      fail('读取设置失败');
    }
  }

  function resolve(input, previous) {
    const baseUrl = normalizeAddress(input.baseUrl);

    const sameAddress = baseUrl === previous.baseUrl;
    const suppliedKey = input.key?.trim() ?? '';

    let key = '';
    if (!input.clearKey) {
      if (suppliedKey) key = suppliedKey;
      else if (sameAddress) key = previous.key;
    }

    const config = {
      mode: input.mode,
      baseUrl,
      model: input.model.trim(),
      protocol: input.protocol,
      key,
    };

    if (config.model.length > 512 || /[\r\n]/.test(config.model) || /[\r\n]/.test(config.key)) {
      fail('请检查模型 ID 和 API 密钥的格式。');
    }
    if (config.mode !== 'off' && !config.model) {
      fail('启用评估时必须填写模型');
    }
    if (config.mode !== 'off' && !config.key) {
      fail('启用评估时必须填写 API 密钥');
    }

    return config;
  }

  async function save(rawInput, catalog) {
    const input = validateInput(rawInput);

    try {
      const record = await store.modifyRecord(
        SETTINGS_KEY,
        async (current) => {
          const previous = validateStored(current);
          const config = resolve(input, previous);
          const known = catalog?.baseUrl === config.baseUrl && catalog.models.find(m => m.id === config.model);
          const sameModel = config.baseUrl === previous.baseUrl && config.model === previous.model;
          config.protocols = known?.protocols ?? (sameModel ? previous.protocols : null) ?? [];
          if (config.mode !== 'off' && config.protocols.length && !config.protocols.includes(config.protocol)) {
            fail('所选模型不支持此协议，请重新选择。');
          }

          return {
            kind: 'grant',
            payload: { version: 1, ...config },
          };
        },
      );

      return validateStored(record);
    } catch (error) {
      if (error instanceof EvaluationError) throw error;
      fail('保存设置失败');
    }
  }

  async function connection(input) {
    // 公开目录可以匿名发现。搜索不会保存草稿，也不会把旧密钥带到新服务。
    const previous = await read();
    const draft = validateInput({ ...DEFAULTS, baseUrl: previous.baseUrl, ...input, mode: 'off' });
    const { baseUrl, key } = resolve(draft, previous);
    return { baseUrl, key };
  }

  return { read, save, connection };
}

export function publicConfig(config) {
  return {
    mode: config.mode,
    baseUrl: config.baseUrl,
    model: config.model,
    protocol: config.protocol,
    protocols: config.protocols ?? [],
    hasKey: typeof config.key === 'string' && config.key.length > 0,
  };
}
