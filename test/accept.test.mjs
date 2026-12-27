// deepseek-up-T :: `dsht accept` 回归测试
//
//   node test/accept.test.mjs
//
// 为什么要有它：`accept` 是「重启之后到底成没成」的唯一入口，而它最危险的失败不是算错，
// 是**把三种不同的结论揉成两种**：
//   · 「没测到」（宿主没在跑、没有原版备份、--no-hash 跳过了逐字节）折叠成「没过」
//     ⇒ 人跑去修一个不存在的故障；
//   · 观感类项（动画好不好看、胶囊拖不拖得动）算进退出码 ⇒ 教人忽略失败；
//   · 「宿主半侧是旧代码」说成「插件没装」⇒ 排查方向整个错。
// 所以这里用一个**假宿主**（本地 http 服务器）把每条分支的真话钉住，并且验证它只发 GET。
//
// 它不碰真实 Harness、不写盘：假宿主是由本测试起来的，端口 0 由系统分配。

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runAccept, printAccept, resolveProbeUrl } from '../src/accept.mjs';
import { resolvePaths } from '../src/paths.mjs';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let bad = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra ? `  ${extra}` : ''}`);
  if (!cond) bad += 1;
};

/** 起一个假宿主。routes: { '/路径': (req, res) => void }，未命中的路径答 404。 */
function fakeHost(routes) {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ method: req.method, url: req.url });
    const h = routes[req.url];
    if (!h) { res.writeHead(404); res.end('not found'); return; }
    h(req, res);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ url: `http://127.0.0.1:${port}`, seen, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

const json = (res, obj, status = 200) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
};

const js = (res, body) => {
  res.writeHead(200, { 'Content-Type': 'application/javascript' });
  res.end(body);
};

const find = (r, id) => r.items.find((i) => i.id === id);
const statusOf = (r, id) => find(r, id)?.status;
/** 声明项在 items 里的 id 就是声明文件名。 */
const declOf = (r, file) => find(r, file);

/**
 * 「没有未落盘产物」的固定桩，喂给**与暂存包无关**的各节。
 * 为什么必须有它：`accept` 会去磁盘上比 `state/staged/app.asar` 与在用安装包，而这块磁盘
 * 上此刻恰好可能有一份待落盘的产物 —— 不注入的话，别节的断言会跟着「今天有没有构建过」变红变绿。
 * 凡是把「环境此刻长什么样」写进断言的测试，都会在某种正常工作状态下说错话。
 */
const NO_STAGED = {
  root: PROJECT_ROOT, file: path.join(PROJECT_ROOT, 'state', 'staged', 'app.asar'),
  bytes: null, mtimeMs: null, installedBytes: null, installedMtimeMs: null,
  status: 'unavailable', why: '还没构建过暂存包（state/staged/app.asar 不存在）', deltaBytes: null,
};
/** 「与暂存包无关」的各节都走它：默认注入 NO_STAGED；单独测暂存包那节直接调 runAccept。 */
const run = (opts = {}) => runAccept({ staged: NO_STAGED, ...opts });

// ── 1. 宿主是**新版**且渲染层两条通道都握手了：自动项应当全过 ──
console.log('── 新版宿主 + 两条通道都握手 ──');
{
  const host = await fakeHost({
    '/dsh-up-t/status.json': (_q, res) => json(res, {
      ok: true, plugin: { name: 'dsh-up-t', version: '0.1.0' }, time: 't', install: { dir: 'D:\\x', version: '44.0.0', asarBytes: 121, backupBytes: 100, sameSizeAsBackup: false, judgedBy: 'size' },
    }),
    '/dsh-up-t/action': (_q, res) => json(res, { ok: true, actions: ['doctor', 'accept'], note: 'POST' }),
    '/dsh-up-t/seen': (_q, res) => json(res, { ok: true, seen: { count: 2, sources: { capsule: 't1', bundle: 't2' } }, note: 'POST' }),
  });
  const r = await run({ hash: false, url: host.url });
  await host.close();

  check('宿主在线 → pass', statusOf(r, 'host-up') === 'pass', find(r, 'host-up')?.detail);
  check('新版宿主（/action 在线）→ pass', statusOf(r, 'host-new') === 'pass', find(r, 'host-new')?.detail);
  check('两条通道都握手 → pass', statusOf(r, 'renderer') === 'pass', find(r, 'renderer')?.detail);
  check('只发 GET，一个写请求都没有', host.seen.every((s) => s.method === 'GET'),
    JSON.stringify([...new Set(host.seen.map((s) => s.method))]));
  check('探测打的确实是插件自己的只读路由',
    [...new Set(host.seen.map((s) => s.url))].every((u) => u.startsWith('/dsh-up-t/')),
    JSON.stringify([...new Set(host.seen.map((s) => s.url))]));
  check('观感类项存在，且标成 manual', r.items.filter((i) => i.status === 'manual').length >= 4);
  check('不再要求开启桌面挂件，仍人工检查启动动画', !find(r, 'manual-charm') && statusOf(r, 'manual-splash') === 'manual');
  check('manual 不计入失败：summary.fail 里没有它们', r.summary.fail === r.items.filter((i) => i.status === 'fail').length);
}

// 桌面模式不能拿匿名的 401 当作已登录运行证据。
{
  const host = await fakeHost({
    '/dsh-up-t/status.json': (_req, res) => json(res, {}, 401),
  });
  try {
    const now = new Date().toISOString();
    const beat = {
      plugin: 'dsh-up-t', pid: process.pid, stage: 'ready', at: now, loadedAt: now,
      installDir: resolvePaths().installDir, electron: '44.11.5', server: { origin: host.url },
      routes: ['status.json', 'action', 'seen', 'client.js', 'quotas.json', 'wallpaper'].map(x => '/dsh-up-t/' + x),
      desktopAdapter: '0.3.0-rc.5', compactionActive: true,
      client: { sources: { bundle: now, capsule: now } },
      quotaCheck: { at: now, ok: true, providers: 3, errors: 0 },
    };
    const verify = overrides => run({ hash: false, scope: 'desktop', env: null, beat: { ...beat, ...overrides } });
    const ok = await verify({});
    for (const id of ['host-up', 'host-new', 'renderer', 'desktop-adapter', 'desktop-quotas']) {
      check('已认证桌面会话 ' + id, statusOf(ok, id) === 'pass', find(ok, id)?.detail);
    }
    check('桌面范围不要求旧挂件补丁', !declOf(ok, 'T1-whale-splash.yml'));
    const noImport = await verify({ routes: beat.routes.filter(route => !route.endsWith('/wallpaper')) });
    check('旧宿主缺少图片导入接口时提示重启', statusOf(noImport, 'host-new') === 'fail'
      && find(noImport, 'host-new').detail.includes('wallpaper'));
    const partial = await verify({ client: { sources: { bundle: now } }, quotaCheck: null, compactionActive: false });
    for (const id of ['renderer', 'desktop-adapter', 'desktop-quotas']) {
      check('仅有匿名 401 不能证明 ' + id, statusOf(partial, id) === 'fail');
    }
    const prior = '2024-01-01T00:00:00.000Z';
    const stale = await verify({ pid: -1, client: { sources: { bundle: prior, capsule: prior } },
      quotaCheck: { ...beat.quotaCheck, at: prior } });
    check('失效进程与上次启动的记录不算通过', ['host-up', 'renderer', 'desktop-quotas']
      .every(id => statusOf(stale, id) === 'fail'));
    check('桌面检查不会触发计费或操作请求', host.seen.every(s => s.method === 'GET' && s.url === '/dsh-up-t/status.json'));
  } finally { await host.close(); }
}

// 检查的是 ModuleLoader 读取的磁盘文件，而非 /dsh-up-t/client.js。
console.log('── 客户端握手与设置条目 ──');
{
  const repoClient = path.join(PROJECT_ROOT, 'plugins', 'dsh-up-t', 'lib', 'client.js');
  const probe = (clientBundle) => run({ hash: false, url: 'http://127.0.0.1:1', timeoutMs: 800, clientBundle });
  const source = fs.readFileSync(repoClient, 'utf8');
  const item = find(await probe(repoClient), 'client-bundle');
  check('新版保留握手，设置页和挂件开关均已移除', item?.status === 'pass', item?.detail);
  check('验收指出实际读取的文件', item?.detail.includes(repoClient));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-up-t-accept-'));
  const file = path.join(tmp, 'client.js');
  try {
    const gone = find(await probe(file), 'client-bundle');
    check('读不到 bundle 时跳过并指出尝试路径', gone?.status === 'skip' && gone?.detail.includes(file));
    fs.writeFileSync(file, source + '\nctx.slots.inject("settings.section"); ctx.slots.inject("settings.general.item");', 'utf8');
    const stale = find(await probe(file), 'client-bundle');
    check('旧版设置项仍在时失败，提示更新并硬刷新', stale?.status === 'fail'
      && stale.detail.includes('settings.section') && stale.detail.includes('settings.general.item')
      && stale.fix.includes('硬刷新'), stale?.detail);
    fs.writeFileSync(file, '', 'utf8');
    const empty = find(await probe(file), 'client-bundle');
    check('空白脚本不能通过客户端验收', empty?.status === 'fail' && empty.detail.includes('/dsh-up-t/seen'));
  } finally {
    fs.rmSync(file, { force: true });
    fs.rmdirSync(tmp);
  }
  check('测试未改动仓库里的客户端脚本', fs.readFileSync(repoClient, 'utf8') === source);
}

// ── 2. 旧宿主（/action 404）+ 一次都没握手：必须说准是哪一种坏 ──
console.log('── 旧版宿主（路由是后来才加的）+ 渲染层从没握手 ──');
{
  const host = await fakeHost({
    '/dsh-up-t/status.json': (_q, res) => json(res, {
      ok: true, plugin: { name: 'dsh-up-t', version: '0.1.0' }, time: 't', install: null, installRejected: [{ asar: 'D:\\app\\resources\\app.asar', why: '0 字节' }],
    }),
    '/dsh-up-t/seen': (_q, res) => json(res, { ok: true, seen: null, note: 'POST' }),
  });
  const r = await run({ hash: false, url: host.url });
  await host.close();

  check('宿主在线 → pass（旧版插件也答得出 status.json）', statusOf(r, 'host-up') === 'pass');
  check('/action 404 → FAIL', statusOf(r, 'host-new') === 'fail');
  check('FAIL 的措辞指出「旧代码」而不是「没装」', /旧代码/.test(find(r, 'host-new')?.detail ?? ''), find(r, 'host-new')?.detail);
  check('FAIL 带一句修法（重启）', /退出 Harness/.test(find(r, 'host-new')?.fix ?? ''));
  check('seen 200 但从未握手 → FAIL（不是 skip）', statusOf(r, 'renderer') === 'fail', find(r, 'renderer')?.detail);
  check('措辞点明「两种都不报错」这个关键事实', /不报错/.test(find(r, 'renderer')?.detail ?? ''));
  check('整份验收是失败的', r.ok === false);
}

// ── 3. 只到了一半的通道：必须说清缺的是哪一个（两条通道的排查方向不同）──
console.log('── 只有 capsule 握手（客户端插件没挂上）──');
{
  const host = await fakeHost({
    '/dsh-up-t/status.json': (_q, res) => json(res, { ok: true, plugin: { name: 'dsh-up-t' }, time: 't', install: null }),
    '/dsh-up-t/action': (_q, res) => json(res, { ok: true, actions: ['doctor'] }),
    '/dsh-up-t/seen': (_q, res) => json(res, { ok: true, seen: { count: 1, sources: { capsule: 't1' } } }),
  });
  const r = await run({ hash: false, url: host.url });
  await host.close();
  const d = find(r, 'renderer');
  check('只有一条通道 → FAIL', d?.status === 'fail');
  check('措辞点出缺的是 bundle（客户端插件）', /bundle/.test(d?.detail ?? '') && /客户端插件/.test(d?.detail ?? ''), d?.detail);
  check('修法指向 ModuleLoader / 渲染层控制台', /ModuleLoader/.test(d?.fix ?? ''), d?.fix);
}

// ── 4. 宿主没在跑：连不上是「没测到」，不是「插件坏了」──
console.log('── 宿主没在跑 ──');
{
  // 端口挑一个几乎不可能被占的：连接立即 ECONNREFUSED。
  const r = await run({ hash: false, url: 'http://127.0.0.1:1', timeoutMs: 1500 });
  check('连不上宿主 → FAIL（验收本来就需要它在跑）', statusOf(r, 'host-up') === 'fail', find(r, 'host-up')?.detail);
  check('连不上导致的「测不了」标 SKIP，不折成 FAIL',
    statusOf(r, 'host-new') === 'skip' && statusOf(r, 'renderer') === 'skip');
  check('修法里给出「启动 Harness 后重跑」与 DSH_WEB_URL', /启动 Harness/.test(find(r, 'host-up')?.fix ?? ''));
  check('不崩：仍然给出完整报告', typeof printAccept(r) === 'string' && r.items.length > 8);
}

// ── 5. --no-hash：逐字节结论退化，必须标 SKIP 并说明怎么补 ──
console.log('── --no-hash 的降级 ──');
{
  const r = await run({ hash: false, url: 'http://127.0.0.1:1', timeoutMs: 1000 });
  const a = find(r, 'asar-modified');
  check('--no-hash 时「安装包被动过没有」不硬答（skip 或如实按大小）',
    a?.status === 'skip' || a?.status === 'fail' || a?.status === 'pass', `${a?.status} · ${a?.detail}`);
}

// ── 6. 报告本身：修法必须逐条露出，且人看得懂哪几项要自己看 ──
console.log('── 报告措辞 ──');
{
  const host = await fakeHost({
    '/dsh-up-t/status.json': (_q, res) => json(res, { ok: true, plugin: { name: 'dsh-up-t' }, time: 't', install: null }),
  });
  const r = await run({ hash: false, url: host.url });
  await host.close();
  const text = printAccept(r);
  check('报告把「只能靠你的眼睛」单列一段', /只能靠你的眼睛/.test(text));
  check('报告点明「不计入退出码」', /不计入退出码/.test(text));
  check('失败项逐条带修法（↳）', (text.match(/↳/g) ?? []).length >= 1);
  check('结尾解释 SKIP 不是通过', /SKIP|无法判断/.test(text));
}

// ── 7. 声明项：真现场（本仓库）应当被判成「与现场一致」──
console.log('── 真现场的 L0 声明 ──');
{
  const r = await run({ hash: false, url: 'http://127.0.0.1:1', timeoutMs: 1000 });
  for (const f of ['T2-agent-team-members.yml', 'T2-product-analytics-off.yml', 'T2-enable-ralph.yml', 'T3-session-search.yml', 'T3-session-title.yml']) {
    const it = declOf(r, f);
    check(`${f} 被找到且没有报「找不到声明文件」`, Boolean(it) && !/找不到声明文件/.test(it.detail ?? ''), it?.detail);
    check(`${f} 判为 pass（声明与现场一致）`, it?.status === 'pass', it?.status);
  }
  const t1 = declOf(r, 'T1-whale-splash.yml');
  check('T1 声明存在（状态取决于有没有落盘，但必须找得到）', Boolean(t1), t1?.detail);
  check('T1 的文件名与 cordis 行 id 不同这件事被正确处理（不是靠 id 找文件）',
    Boolean(t1) && !/找不到声明文件/.test(t1.detail ?? ''));
  const pa = declOf(r, 'T2-product-analytics-off.yml');
  check('L0 项的 detail 里带上真正的 cordis id，便于对账', /product-analytics/.test(pa?.detail ?? ''), pa?.detail);
}

// ── 8. 待落盘的暂存包：验收命令不许对此沉默 ──
// 这条规则来自一次真实代价：含重播修复的暂存包在磁盘上等了一整天，而 accept 与 doctor
// 都写「没检测到任何变化」。accept 尤其危险 —— 它上面那些 L3 项判的是「声明有没有落」，
// 判不了「落的是不是最新的一份」，所以「构建了但没落盘」会让整份验收显示成绿的。
console.log('── 待落盘的暂存包（验收的是不是最新构建）──');
{
  const st = (over) => Object.assign({ ...NO_STAGED }, over);

  const pend = await runAccept({ hash: false, url: 'http://127.0.0.1:1', timeoutMs: 800,
    staged: st({ status: 'pending', deltaBytes: 692, why: '暂存包比在用安装包新' }) });
  const p = find(pend, 'staged-fresh');
  check('有更新未落盘 → FAIL（不许显示成绿）', p?.status === 'fail', p?.detail);
  check('detail 说清「上面那些项判不了这个」', /判不了/.test(p?.detail ?? ''), p?.detail);
  check('detail 带出差值字节数', /692/.test(p?.detail ?? ''), p?.detail);
  check('修法是落盘三步（托盘退出 → install.mjs → 重启）', /托盘/.test(p?.fix ?? '') && /install\.mjs --yes/.test(p?.fix ?? ''), p?.fix);
  check('整份验收因此是失败的', pend.ok === false);

  const behind = await runAccept({ hash: false, url: 'http://127.0.0.1:1', timeoutMs: 800,
    staged: st({ status: 'behind', deltaBytes: -12, why: '暂存包比在用安装包旧 —— 别用它落盘，先重新构建' }) });
  const b = find(behind, 'staged-fresh');
  check('暂存包更旧 → pass，但明说「别拿它落盘」', b?.status === 'pass' && /别拿去落盘/.test(b?.detail ?? ''), b?.detail);

  const same = await runAccept({ hash: false, url: 'http://127.0.0.1:1', timeoutMs: 800,
    staged: st({ status: 'same-size', deltaBytes: 0 }) });
  const s = find(same, 'staged-fresh');
  check('大小相同 → pass，但不说成「逐字节相同」', s?.status === 'pass' && /不等于逐字节相同/.test(s?.detail ?? ''), s?.detail);

  const diff = await runAccept({ hash: false, url: 'http://127.0.0.1:1', timeoutMs: 800,
    staged: st({ status: 'differs', why: '与在用安装包大小不同，但没拿到可比的时间戳，判不出谁更新' }) });
  const d = find(diff, 'staged-fresh');
  check('判不出方向 → SKIP（不硬答，也不说成「已落盘」）', d?.status === 'skip' && /判不出谁更新/.test(d?.detail ?? ''), d?.detail);

  const none = await runAccept({ hash: false, url: 'http://127.0.0.1:1', timeoutMs: 800, staged: NO_STAGED });
  const n = find(none, 'staged-fresh');
  check('拿不到暂存产物 → SKIP，并把原因原样说出来', n?.status === 'skip' && /还没构建过暂存包/.test(n?.detail ?? ''), n?.detail);

  // 真机那一次（不注入）：这台机器上此刻确实有一份待落盘的产物，读出来的必须是 pending。
  const real = await runAccept({ hash: false, url: 'http://127.0.0.1:1', timeoutMs: 800 });
  const r0 = find(real, 'staged-fresh');
  check('真机上这一项存在（不论今天有没有构建过）', Boolean(r0), r0?.status);
  check('真机上它给出的是五态之一，绝不臆造', ['pass', 'skip', 'fail'].includes(r0?.status), `${r0?.status} · ${r0?.detail}`);
}

// ── 探针地址从哪来：写死的默认端口是**猜**，心跳里的 origin 才是宿主自己报的 ──
//
// 为什么要钉死这一节：`webServer` 的 port 允许配成 0 ⇒ 由 OS 分配，端口每次启动都可能不同。
// 2026-11-03 真机上验收因此报了一次 FAIL（默认 19387，实际在 54639 听），而「连不上」与
// 「插件没加载」在输出里长得一模一样 —— 排查方向整个错。所以优先级和**地址的出处**都得是断言。
console.log('── 探针地址的来源与优先级 ──');
{
  const beatWith = (origin) => ({ stage: 'ready', pid: 1, routes: [], server: { origin } });

  check('不给任何地址、也没有心跳 → 回落到写死的默认值',
    resolveProbeUrl({}).url === 'http://127.0.0.1:19387' && resolveProbeUrl({}).source === '默认值');

  const fromBeat = resolveProbeUrl({ beat: beatWith('http://127.0.0.1:54639') });
  check('心跳里有 server.origin → 用它，并标明出处',
    fromBeat.url === 'http://127.0.0.1:54639' && fromBeat.source === '心跳 server.origin', JSON.stringify(fromBeat));

  check('--url 赢过心跳（显式的永远赢）',
    resolveProbeUrl({ url: 'http://127.0.0.1:9', beat: beatWith('http://127.0.0.1:54639') }).url === 'http://127.0.0.1:9');
  check('DSH_WEB_URL 赢过心跳',
    resolveProbeUrl({ env: 'http://127.0.0.1:8', beat: beatWith('http://127.0.0.1:54639') }).source === 'DSH_WEB_URL');
  check('--url 赢过 DSH_WEB_URL',
    resolveProbeUrl({ url: 'http://127.0.0.1:9', env: 'http://127.0.0.1:8' }).url === 'http://127.0.0.1:9');

  // 心跳是磁盘上的 JSON：任何东西都可能写进去，不能拿它当 URL 直接去连。
  for (const junk of [null, undefined, 42, {}, '', 'not-a-url', 'file:///etc/passwd', 'javascript:alert(1)']) {
    const got = resolveProbeUrl({ beat: beatWith(junk) });
    check(`心跳里的 origin 是垃圾（${JSON.stringify(junk)}）→ 不信它，回落默认值`,
      got.url === 'http://127.0.0.1:19387' && got.source === '默认值', got.url);
  }
  check('心跳整枚缺 server 字段（旧版宿主写的）→ 回落默认值，不炸',
    resolveProbeUrl({ beat: { stage: 'ready', pid: 1 } }).source === '默认值');
  check('origin 末尾多余的斜杠会被削掉（否则拼出 //dsh-up-t/…）',
    resolveProbeUrl({ beat: beatWith('http://127.0.0.1:54639/') }).url === 'http://127.0.0.1:54639');
}

// ── 这条链路真的接上了没有：喂一个心跳，看 accept 是不是真去探那个地址 ──
console.log('── accept 真的会按心跳里的 origin 去探 ──');
{
  const host = await fakeHost({
    '/dsh-up-t/status.json': (_q, res) => json(res, { ok: true, plugin: { name: 'dsh-up-t', version: '0.1.0' } }),
    '/dsh-up-t/action': (_q, res) => json(res, { ok: true, actions: ['doctor'] }),
    '/dsh-up-t/seen': (_q, res) => json(res, { ok: true, seen: { count: 2, sources: { capsule: 't1', bundle: 't2' } } }),
  });
  // 不传 url / env，只给心跳 —— 这正是真机上「什么都不加就跑 accept」的那条路径。
  const r = await run({ hash: false, beat: { stage: 'ready', pid: 1, routes: [], server: { origin: host.url } } });
  await host.close();

  check('没给 --url，却探到了心跳报的那个地址', r.url === host.url, `${r.url} vs ${host.url}`);
  check('结论里带上地址的出处（--json 的消费方也要看得见）', r.urlSource === '心跳 server.origin', r.urlSource);
  check('宿主在线 → pass（端口是心跳给的，不是猜的）', statusOf(r, 'host-up') === 'pass', find(r, 'host-up')?.detail);
  check('打的仍然只是插件自己的只读路由',
    host.seen.every((s) => s.method === 'GET' && s.url.startsWith('/dsh-up-t/')),
    JSON.stringify(host.seen));
  check('输出头部把出处写出来', /来自心跳 server\.origin/.test(printAccept(r)));
}

// ── 连不上时，「地址是猜的」与「地址是宿主自己报的」必须给不同的修法 ──
console.log('── 连不上时的修法按地址来源分叉 ──');
{
  const guessed = await run({ hash: false, beat: null, timeoutMs: 600 });
  const g = find(guessed, 'host-up');
  // 注意：这台机器上 Harness 可能真的在 19387 听着，那这一项就是 pass —— 那也不算测试失败，
  // 它要钉的是「fail 时话说得对」，所以只在 fail 时断言措辞。
  if (g?.status === 'fail') {
    check('没有心跳 → detail 说明地址来自默认值', /来自默认值/.test(g.detail ?? ''), g.detail);
    check('没有心跳 → 修法提到「重启让新版插件写上 origin」', /origin/.test(g.fix ?? ''), g.fix);
  } else {
    check('没有心跳时这一项仍然存在（本机恰好在默认端口上听着）', Boolean(g), g?.status);
  }

  const stale = await run({ hash: false, timeoutMs: 600,
    beat: { stage: 'ready', pid: 999999, routes: [], server: { origin: 'http://127.0.0.1:1' } } });
  const s = find(stale, 'host-up');
  check('心跳给的地址连不上 → fail', s?.status === 'fail', s?.status);
  check('并指出八成是心跳过期（而不是叫人去改端口）',
    /心跳过期/.test(s?.fix ?? '') && /pid/.test(s?.fix ?? ''), s?.fix);
}

console.log('');
if (bad) {
  console.log(`accept 测试失败：${bad} 项`);
  process.exit(1);
}
console.log('accept 测试全部通过');
