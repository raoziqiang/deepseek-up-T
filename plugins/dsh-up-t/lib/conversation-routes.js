// Harness 44.11.5. Only the desktop's own dsh-llm shares the agent loop WeakSet.
// Keep the adapter's shared catalog, other providers and global fetch untouched.
import { AsyncLocalStorage } from 'node:async_hooks';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);

function scopedStream(scope, value, next) {
  const stream = scope.run(value, next);
  return {
    [Symbol.asyncIterator]() {
      const iterator = scope.run(value, () => stream[Symbol.asyncIterator]());
      const wrapped = { [Symbol.asyncIterator]() { return this; } };
      for (const method of ['next', 'return', 'throw']) {
        if (typeof iterator[method] === 'function') {
          wrapped[method] = (...args) => scope.run(value, () => iterator[method](...args));
        }
      }
      return wrapped;
    },
  };
}

function mainTurn(ctx, request, isAgentLoopRequest) {
  if (!request.sessionId || request.purpose != null || !isAgentLoopRequest(request)) return false;
  const header = ctx.get('sessions')?.get?.(request.sessionId)?.header;
  return header?.origin !== 'subagent' && header?.origin !== 'side' && !(header?.delegationDepth > 0);
}

function fixSnapshot(snapshot, request, main, { responses, createModels }) {
  const { provider, model } = request;
  const source = snapshot.models;
  const info = source.getModel(provider, model);
  if (!info) return snapshot;

  // Changing the path alone would still send a Chat Completions payload.
  if (provider === 'jarves' && info.api === 'openai-completions'
      && /^https:\/\/jarvisai\.to\/v1\/?$/.test(info.baseUrl)) {
    const target = { ...info, api: 'openai-responses', compat: undefined };
    // Keep pi-ai's transcript normalization (including tools), auth and streaming.
    const models = createModels({
      credentials: source.credentials, authContext: source.authContext, identity: source.identity,
    });
    models.setProvider({
      ...source.getProvider(provider),
      getModels: () => [target],
      stream: (...args) => responses.stream(...args),
      streamSimple: (...args) => responses.streamSimple(...args),
    });
    return { ...snapshot, models };
  }

  if (!main || provider !== 'openai' || model !== 'gpt-6.2-sol'
      || info.api !== 'openai-responses' || !info.compat?.supportsAdditionalTools
      || globalThis.__BILI_DSH_COMPACTION_VERDICT__ !== 'active') return snapshot;

  return { ...snapshot, models: {
    getModel: (p, id) => source.getModel(p, id),
    streamSimple(descriptor, context, options) {
      const before = options.onPayload;
      // Match pi-ai's pre-clamp default. The payload's 16 is already the
      // clamped value and cannot tell an omitted limit from an explicit one.
      const max = options.maxTokens ?? descriptor.maxTokens;
      return source.streamSimple(descriptor, context, {
        ...options,
        async onPayload(payload, target) {
          const prepared = await before?.(payload, target) ?? payload;
          return repairBudget(prepared, target, max);
        },
      });
    },
  } };
}

// Pi-ai clamps output against the uncompressed transcript. In Responses, tools
// can live entirely in input. Bili then mistakes the minimum output for a
// utility call and skips the compression that would have freed the space.
export function repairBudget(payload, model, requestedMax) {
  const hasNoTopTools =
    payload?.tools === undefined ||
    (Array.isArray(payload.tools) && payload.tools.length === 0);
  const hasAdditionalTools = Array.isArray(payload?.input) &&
    payload.input.some(x =>
      x?.type === 'additional_tools' &&
      Array.isArray(x.tools) && x.tools.length > 0
    );

  if (
    model?.provider !== 'openai' || model.id !== 'gpt-6.2-sol' ||
    model?.api !== 'openai-responses' ||
    !Number.isSafeInteger(requestedMax) || requestedMax <= 200 ||
    !Number.isSafeInteger(model.maxTokens) || model.maxTokens <= 200 ||
    payload?.max_output_tokens !== 16 ||
    !hasNoTopTools || !hasAdditionalTools
  ) return payload;

  return {
    ...payload,
    max_output_tokens: Math.min(model.maxTokens, requestedMax),
  };
}

export function installRoutes(ctx, deps) {
  const { isAgentLoopRequest, PiAiAdapter } = deps;
  const scope = new AsyncLocalStorage();
  const installed = new Map();

  function attach(adapter) {
    if (!(adapter instanceof PiAiAdapter) || installed.has(adapter)
        || typeof adapter.streamWithSnapshot !== 'function') return;
    const original = adapter.streamWithSnapshot;
    const descriptor = Object.getOwnPropertyDescriptor(adapter, 'streamWithSnapshot');
    function dispatch(request, snapshot) {
      const current = scope.getStore();
      if (current && current.sessionId === request.sessionId && current.provider === request.provider
          && current.model === request.model && (current.provider === 'jarves' || request.purpose == null)) {
        snapshot = fixSnapshot(snapshot, request, current.main, deps);
      }
      return original.call(this, request, snapshot);
    }
    adapter.streamWithSnapshot = dispatch;
    installed.set(adapter, () => {
      if (adapter.streamWithSnapshot !== dispatch) return;
      if (descriptor) Object.defineProperty(adapter, 'streamWithSnapshot', descriptor);
      else delete adapter.streamWithSnapshot;
    });
  }

  ctx.on('llm/stream', (request, next) => {
    const { provider, model, sessionId } = request;
    let state;
    if (provider === 'jarves' || (provider === 'openai' && model === 'gpt-6.2-sol')) {
      try {
        const main = mainTurn(ctx, request, isAgentLoopRequest);
        if (provider === 'jarves' || main) {
          attach(ctx.llm.registration(provider).adapter);
          state = { provider, model, sessionId, main };
        }
      } catch {
        // Unknown hosts/registrations keep their original dispatch and diagnostics.
      }
    }
    // Explicitly clear an outer main scope for nested title/review requests.
    return state || scope.getStore() ? scopedStream(scope, state, next) : next();
  });
  ctx.effect(() => () => {
    for (const restore of installed.values()) restore();
    installed.clear();
    scope.disable();
  });
}

export function installDesktopRoutes(root, options) {
  if (!process.resourcesPath || !process.versions.electron) return;
  const modules = path.join(process.resourcesPath, 'app.asar', 'dsh', 'node_modules');
  const deepseek = path.join(modules, '@deepseek-ai');
  try {
    // streamWithSnapshot is internal. Do not assume compatibility on upgrades.
    const version = require(path.join(deepseek, 'dsh-llm-pi-ai/package.json')).version;
    if (!['0.3.0-rc.4', '0.3.0-rc.5'].includes(version)) return;
    const { isAgentLoopRequest } = require(path.join(deepseek, 'dsh-llm/lib/index.js'));
    const { PiAiAdapter } = require(path.join(deepseek, 'dsh-llm-pi-ai/lib/index.js'));
    const { openAIResponsesApi } = require(path.join(modules, '@earendil-works/pi-ai/dist/api/openai-responses.lazy.js'));
    const { createModels } = require(path.join(modules, '@earendil-works/pi-ai/dist/models.js'));
    const deps = { PiAiAdapter, isAgentLoopRequest, createModels, responses: openAIResponsesApi() };
    root.inject(['llm'], ctx => {
      installRoutes(ctx, deps);
      options?.onInstalled?.(version);
      ctx.effect(() => () => options?.onInstalled?.(null));
    });
  } catch {
    root.logger?.warn?.('dsh-up-t: 当前宿主不支持对话路由修复，保留原有配置。');
  }
}
