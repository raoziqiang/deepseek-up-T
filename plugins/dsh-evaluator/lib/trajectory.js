const ITEM_LIMIT = 4000;
const TOTAL_LIMIT = 48000;
const TRUNCATION_MARK = "…[记录已截断]…";

export function redact(text, secrets = []) {
  let result = String(text ?? "");

  for (const secret of secrets) {
    if (typeof secret === "string" && secret.length > 0) {
      result = result.replaceAll(secret, "[REDACTED]");
    }
  }

  return result
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/gi, "[REDACTED PRIVATE KEY]")
    .replace(/\b(?:set-cookie|cookie|authorization|proxy-authorization)\s*:\s*[^\r\n]+/gi, "[REDACTED HEADER]")
    .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "[REDACTED AUTH]")
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9_-]{16,})\b/g, "[REDACTED TOKEN]")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[REDACTED TOKEN]")
    .replace(/((?:authorization|cookie|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd|secret|token|密钥|密码|令牌)["']?\s*[:=：]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, "$1[REDACTED]")
    .replace(/(--?(?:api[-_]?key|token|password|secret|user)\s+)(?:"[^"]*"|'[^']*'|\S+)/gi, "$1[REDACTED]")
    .replace(/\b([a-z][\w+.-]{0,20}:\/\/)[^/@\s]+@/gi, "$1[REDACTED]@")
    .replace(/([?&][^=&#\s]+)=([^&#\s]*)/g, "$1=[REDACTED]")
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[REDACTED EMAIL]")
    .replace(/(^|[\s"'(])(?:\/home\/|\/Users\/|\/user\/)[^/\s"'()]+/g, "$1[REDACTED PATH]")
    .replace(/\b[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"'()]+/gi, "[REDACTED PATH]")
    .replace(/(^|[\s"'(])~\/[^/\s"'()]*/g, "$1[REDACTED PATH]");
}

function textParts(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter(item => item && item.type === "text" && typeof item.text === "string")
    .map(item => item.text)
    .join("\n");
}

function commandSummary(args) {
  let value = args;

  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return "";
    }
  }

  if (!value || typeof value !== "object") return "";

  const parts = [];
  const add = candidate => {
    if (typeof candidate === "string") parts.push(candidate);
    else if (Array.isArray(candidate)) {
      for (const entry of candidate) {
        if (typeof entry === "string") parts.push(entry);
        else if (entry && typeof entry === "object" && typeof entry.command === "string") {
          parts.push(entry.command);
        }
      }
    }
  };

  add(value.command);
  add(value.cmd);
  add(value.commands);
  return parts.join("\n");
}

function bounded(value, secrets) {
  const safe = redact(value, secrets);
  if (safe.length <= ITEM_LIMIT) return safe;
  // 工具通常把测试汇总和退出码写在结尾。
  const half = Math.floor((ITEM_LIMIT - TRUNCATION_MARK.length) / 2);
  return safe.slice(0, half) + TRUNCATION_MARK + safe.slice(-half);
}

export function toState(events, secrets = []) {
  if (!Array.isArray(events)) return [];

  const ordered = events
    .map((event, index) => ({ event, index }))
    .filter(({ event }) => event && typeof event === "object")
    .sort((a, b) => {
      const x = a.event.seq;
      const y = b.event.seq;
      return Number.isFinite(x) && Number.isFinite(y) ? x - y || a.index - b.index : a.index - b.index;
    });

  const candidates = [];

  for (const { event } of ordered) {
    const data = event.data && typeof event.data === "object" ? event.data : {};
    let role;
    let content;
    let kind;

    if (event.type === "user/message") {
      // Harness 也把技能正文和文件变更通知包装成 user/message。
      if (data.source?.kind && data.source.kind !== "user") continue;
      role = "user";
      content = textParts(data.content);
      kind = "user";
    } else if (event.type === "assistant/message") {
      role = "assistant";
      content = textParts(data.message?.content);
      kind = "message";
    } else if (event.type === "tool/call") {
      role = "tool";
      const name = typeof data.name === "string" ? data.name : "";
      const command = commandSummary(data.arguments);
      content = `call ${name}${command ? `: ${command}` : ""}`;
      kind = "call";
    } else if (event.type === "tool/result") {
      role = "tool";
      const details = [];
      if (typeof data.message?.isError === "boolean") details.push(`isError=${data.message.isError}`);
      if (data.error && typeof data.error.code === "string") details.push(`error.code=${data.error.code}`);
      const body = textParts(data.message?.content);
      if (body) details.push(body);
      content = details.join("\n");
      kind = "result";
    } else if (event.type === "turn/end") {
      role = "assistant";
      content = typeof data.reason?.kind === "string" ? `turn/end: ${data.reason.kind}` : "";
      kind = "end";
    } else {
      continue;
    }

    if (!content) continue;
    candidates.push({
      role,
      content: bounded(content, secrets),
      kind,
      isTest: kind === "result" && /\b(?:tests?|pass(?:ed)?|fail(?:ed)?|specs?)\b|测试|通过|失败/i.test(content)
    });
  }

  if (!candidates.length) return [];

  // 先预留任务、最后答复和测试结论，再从尾部补齐工具调用上下文。
  const chosen = new Set();
  let remaining = TOTAL_LIMIT - TRUNCATION_MARK.length;
  function keep(index) {
    if (index < 0 || chosen.has(index) || chosen.size >= 160) return;
    const size = candidates[index].content.length;
    if (size > remaining) return;
    chosen.add(index);
    remaining -= size;
  }
  keep(candidates.findIndex(item => item.kind === "user"));
  keep(candidates.findLastIndex(item => item.kind === "message"));
  keep(candidates.findLastIndex(item => item.isTest));
  for (let i = candidates.length - 1; i >= 0; i--) keep(i);
  const output = [];
  let previous = -1;
  let marked = false;
  for (const index of [...chosen].sort((a, b) => a - b)) {
    const { role, content } = candidates[index];
    const gap = !marked && index > previous + 1;
    output.push({ role, content: gap ? TRUNCATION_MARK + content : content });
    marked ||= gap;
    previous = index;
  }
  return output;
}
