import { EvaluationError } from './service.js';
import { readTurn, recentTurns } from './turn-window.js';

export function createController({ sessions, getConfig, evaluate }) {
  const MAX_SESSIONS = 128;
  const MAX_TURNS = 8;
  const records = new Map();
  const controllers = new Set();
  let generation = 0;
  let disposed = false;

  const isMain = (session) => {
    const origin = session?.header?.origin;
    return origin !== "subagent" && origin !== "side";
  };
  const isInherited = (session, event) =>
    Number.isFinite(event?.seq) && event.seq < (session.inheritedEventCount ?? 0);

  function trim() {
    for (const [id, turns] of records) {
      if (records.size <= MAX_SESSIONS) break;
      if (![...turns.values()].some((r) => r.running)) records.delete(id);
    }
  }

  function getRecord(sessionId, turn) {
    let turns = records.get(sessionId);
    if (!turns) records.set(sessionId, (turns = new Map()));
    let record = turns.get(turn);
    if (!record) {
      record = { running: false };
      turns.set(turn, record);
      for (const [old, item] of turns) {
        if (turns.size <= MAX_TURNS) break;
        if (!item.running && old !== turn) turns.delete(old);
      }
      trim();
    }
    return record;
  }

  function clear() {
    generation++;
    for (const controller of controllers) controller.abort();
    controllers.clear();
    records.clear();
  }

  async function run(sessionId, turn, automatic = false) {
    const runGeneration = generation;
    if (disposed) return;
    const config = await getConfig();
    if (runGeneration !== generation || disposed) return;
    if (automatic && config.mode !== 'auto') return;
    if (config.mode === 'off') throw new EvaluationError('评估已关闭。');

    const live = sessions.list();
    const session = live.find((item) => item.id === sessionId && isMain(item));
    if (!session) throw new EvaluationError('会话已关闭，请刷新任务列表。');

    const record = getRecord(sessionId, turn);
    if (record.running) return record.promise;
    if (automatic && (record.result || record.error)) return record.result;

    const controller = new AbortController();
    controllers.add(controller);
    record.running = true;
    record.error = undefined;
    record.result = undefined;

    record.promise = (async () => {
      try {
        // user/message 没有 turn 字段，须从日志中截取完整的起止区间。
        const events = await readTurn(session, turn);
        if (controller.signal.aborted) return;
        const result = await evaluate(config, events, controller.signal);
        if (runGeneration === generation && !controller.signal.aborted) {
          record.result = result;
          return result;
        }
        return undefined;
      } catch (error) {
        if (runGeneration !== generation) return;
        const safe = error instanceof EvaluationError ? error : new EvaluationError('评估失败，请检查配置后重试。');
        record.error = safe.message;
        throw safe;
      } finally {
        controllers.delete(controller);
        record.running = false;
        delete record.promise;
      }
    })();
    return record.promise;
  }

  function onEvent(session, event) {
    if (
      disposed ||
      !isMain(session) ||
      event?.type !== "turn/end" ||
      isInherited(session, event) ||
      !Number.isSafeInteger(event.data?.turn)
    ) return;

    // Keep the event handler synchronous; evaluation runs in the background.
    void run(session.id, event.data.turn, true).catch(() => {});
  }

  async function list() {
    if (disposed || (await getConfig()).mode === 'off') return [];
    const live = sessions.list();
    const results = [];

    for (const session of live) {
      if (!isMain(session)) continue;
      try {
        for (const task of await recentTurns(session, MAX_TURNS)) {
          const record = records.get(session.id)?.get(task.turn);
          results.push({
            sessionId: session.id,
            ...task,
            result: record?.result ?? null,
            error: record?.error ?? null,
            running: record?.running ?? false,
          });
        }
      } catch {
        // A session read failure does not prevent listing other sessions.
      }
    }
    return results.sort((a, b) => b.endedAt - a.endedAt);
  }

  return {
    onEvent,
    list,
    run: (sessionId, turn) => run(sessionId, turn, false),
    reset: clear,
    dispose() {
      if (disposed) return;
      disposed = true;
      clear();
    }
  };
}
