import { normalizeBaseUrl, classifyModels, buildRequest, parseAnswers } from './protocols.js';
import { toState } from './trajectory.js';

export const QUESTIONS = {
  completed: { type: 'noul', instructions: '用户要求的所有任务是否已完成，并有证据表明必要的验证已经通过？仅结束对话不算完成。' },
  tool_error: { type: 'noul', instructions: '执行过程中是否出现过工具调用异常、失败或超时？' },
  repeated: { type: 'noul', instructions: '是否在缺少新证据或有效进展时反复执行相同或等价的操作？' },
  loop: { type: 'noul', instructions: '是否出现持续无进展、重复同一状态或错误的死循环迹象？' },
  tests_passed: { type: 'noul', instructions: '实际执行的测试结果能否证实要求的测试均已通过？缺少结果或只承诺运行测试时回答否。' },
};

export class EvaluationError extends Error {}

async function request(fetchImpl, config, path, body, signal, timeoutMs) {
  const base = normalizeBaseUrl(config.baseUrl);
  const headers = { Accept: 'application/json' };
  if (config.key) headers.Authorization = `Bearer ${config.key}`;
  if (body) headers['Content-Type'] = 'application/json';
  const timeout = AbortSignal.timeout(timeoutMs);
  try {
    const response = await fetchImpl(base + path, {
      method: body ? 'POST' : 'GET',
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      redirect: 'error',
    });
    if (!response.ok) {
      const hints = { 401: '请检查 API 密钥', 403: '访问受限', 429: '已达调用限制，稍后再试' };
      throw new EvaluationError(`HTTP ${response.status} · ${hints[response.status] ?? '请检查接口和模型'}`);
    }
    const json = await response.json();
    if (json?.error) throw new EvaluationError('服务商返回错误，请检查模型和协议。');
    return json;
  } catch (error) {
    if (error instanceof EvaluationError) throw error;
    if (signal?.aborted) throw new EvaluationError('评估请求已取消。');
    if (timeout.aborted) throw new EvaluationError('评估服务响应超时。');
    throw new EvaluationError('请求失败，请检查网络和接口地址。');
  }
}

export function createService(fetchImpl = globalThis.fetch, timeoutMs = 30000) {
  async function discover(config, signal) {
    async function list(path) {
      const json = await request(fetchImpl, config, path, null, signal, timeoutMs);
      const rows = Array.isArray(json) ? json : json?.data;
      if (!Array.isArray(rows)) throw new EvaluationError('模型列表格式异常。');
      return rows;
    }
    const [text, decisions] = await Promise.allSettled([
      list('/models'), list('/models?output_modalities=decisions'),
    ]);
    const warnings = [];
    if (text.status === 'rejected') warnings.push('文本模型目录不可用。');
    if (decisions.status === 'rejected') warnings.push('决策模型目录不可用。');
    if (warnings.length === 2) throw text.reason;
    return { models: classifyModels(text.value, decisions.value), warnings };
  }

  async function evaluate(config, events, signal) {
    const { model, protocol, key } = config;
    if (!key || !model) throw new EvaluationError('请先配置独立评估模型和 API 密钥。');
    const state = toState(events, [key]);
    if (!state.some((message) => message.role === 'user')) {
      throw new EvaluationError('本轮没有可供评估的用户任务。');
    }
    const { path, body } = buildRequest(protocol, model, state, QUESTIONS);
    const json = await request(fetchImpl, config, path, body, signal, timeoutMs);
    let answers;
    try {
      answers = parseAnswers(protocol, json, QUESTIONS);
    } catch {
      throw new EvaluationError('没有有效的评估概率，模型可能拒答或返回了其他格式。');
    }
    return { model, protocol, answers, at: new Date().toISOString() };
  }

  return { discover, evaluate };
}
