const CHUNK = 256;

function checkEvents(events, from, to) {
  if (!Array.isArray(events) || events.length !== to - from) {
    throw new Error("Invalid event range");
  }
  for (let i = 0; i < events.length; i++) {
    if (events[i]?.seq !== from + i) throw new Error("Invalid event sequence");
  }
}

async function* backwards(session, upper) {
  const first = session.inheritedEventCount ?? 0;
  if (!Number.isSafeInteger(first) || first < 0 || first > upper) throw new Error("Invalid inherited prefix");
  for (let to = upper; to > first;) {
    const from = Math.max(first, to - CHUNK);
    const events = await session.readEvents(from, to);
    checkEvents(events, from, to);
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i];
      if (event.type === "turn/start" || event.type === "turn/end") yield event;
    }
    to = from;
  }
}

function boundaryTurn(event) {
  const turn = event.data?.turn;
  if (!Number.isInteger(turn)) throw new Error("Invalid turn boundary");
  return turn;
}

export async function recentTurns(session, limit = 8) {
  if (!Number.isInteger(limit) || limit < 0) throw new RangeError("Invalid limit");
  const upper = session.seq;
  if (!Number.isInteger(upper) || upper < 0) throw new Error("Invalid session.seq");

  if (limit === 0) return [];
  const result = [];
  const seen = new Set();
  for await (const event of backwards(session, upper)) {
    const turn = boundaryTurn(event);
    if (event.type !== "turn/end") continue;
    if (seen.has(turn)) throw new Error(`Duplicate end for turn ${turn}`);
    seen.add(turn);
    if (typeof event.data?.reason?.kind !== "string") throw new Error(`Invalid end for turn ${turn}`);
    result.push({ turn, reason: event.data.reason.kind, endedAt: event.time });
    if (result.length === limit) break;
  }
  return result;
}

export async function readTurn(session, turn) {
  if (!Number.isInteger(turn)) throw new TypeError("Invalid turn");
  const upper = session.seq;
  if (!Number.isInteger(upper) || upper < 0) throw new Error("Invalid session.seq");

  let end;
  let start;
  for await (const event of backwards(session, upper)) {
    if (boundaryTurn(event) !== turn) continue;
    if (event.type === "turn/end") {
      if (end) throw new Error(`Duplicate end for turn ${turn}`);
      end = event;
    } else {
      if (start) throw new Error(`Duplicate start for turn ${turn}`);
      start = event;
      if (end) break;
    }
  }
  if (!start || !end || start.seq >= end.seq) {
    throw new Error(`Missing or invalid boundaries for turn ${turn}`);
  }

  const events = await session.readEvents(start.seq, end.seq + 1);
  checkEvents(events, start.seq, end.seq + 1);
  if (events[0].type !== "turn/start" || boundaryTurn(events[0]) !== turn ||
      events.at(-1).type !== "turn/end" || boundaryTurn(events.at(-1)) !== turn) {
    throw new Error(`Invalid boundaries for turn ${turn}`);
  }
  for (let i = 1; i < events.length - 1; i++) {
    const event = events[i];
    if (event.type === "turn/start" || event.type === "turn/end" ||
        (Number.isInteger(event.data?.turn) && event.data.turn !== turn)) {
      throw new Error(`Unexpected turn boundary inside turn ${turn}`);
    }
  }
  return events;
}
