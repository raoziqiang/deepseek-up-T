// Offline only. Usage: node vendor/route/diagnose-session.mjs <session.jsonl[.zstd]>
// Report only bounded routing metadata, never prompts, headers or error messages.
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import zlib from 'node:zlib';

function routeId(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(value)
      || /^(?:sk-|gh[pousr]_|github_pat_)|:\/\//i.test(value)) return undefined;
  return value;
}

function* readEvents(text) {
  for (const line of text.matchAll(/[^\r\n]+/g)) {
    if (line[0].trim()) yield JSON.parse(line[0]);
  }
}

export function diagnose(events) {
  const out = [];
  let turn, provider, model;
  for (const e of events) {
    const d = e?.data ?? {};
    if (e?.type === 'turn/start') {
      turn = Number.isSafeInteger(d.turn) && d.turn >= 0 ? d.turn : undefined;
      provider = model = undefined;
    } else if (e?.type === 'request/context') {
      provider = routeId(d.provider);
      model = routeId(d.model);
    } else if (e?.type === 'turn/end' && turn !== undefined && d.turn === turn) {
      const err = d.reason?.error;
      const status = Number(err?.status);
      const msg = typeof err?.message === 'string' ? err.message : '';
      if (status === 404 && msg.includes('unsupported_endpoint')) {
        out.push({ turn, provider, model, status: 404, code: 'unsupported_endpoint' });
      } else if (status === 413 && msg.includes('side_request_payload_too_large')) {
        const payload = Number(msg.match(/payload\s*~?([\d,]+)\s*tokens/i)?.[1]?.replaceAll(',', ''));
        const effective = Number(msg.match(/effective context window\s*([\d,]+)/i)?.[1]?.replaceAll(',', ''));
        out.push({
          turn, provider, model, status: 413, code: 'side_request_payload_too_large',
          ...(Number.isSafeInteger(payload) && payload > 0 && Number.isSafeInteger(effective) && effective > 0
            ? { inputTokens: payload, effectiveWindow: effective, excess: Math.max(0, payload - effective) }
            : {}),
        });
      }
      turn = provider = model = undefined;
    }
  }
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const file = process.argv[2];
    if (!file || process.argv.length !== 3 || !/\.jsonl(?:\.zstd)?$/.test(file)) {
      console.error('Usage: node vendor/route/diagnose-session.mjs <session.jsonl[.zstd]>');
      process.exitCode = 2;
    } else {
      if (file.endsWith('.zstd') && !zlib.zstdDecompressSync) throw new Error();
      const raw = fs.readFileSync(file);
      const text = file.endsWith('.zstd') ? zlib.zstdDecompressSync(raw).toString('utf8') : raw.toString('utf8');
      for (const result of diagnose(readEvents(text))) console.log(JSON.stringify(result));
    }
  } catch {
    console.error('无法读取会话。请检查文件格式和完整性，压缩日志需要支持 Zstd 的 Node.js（建议 24）。');
    process.exitCode = 1;
  }
}
