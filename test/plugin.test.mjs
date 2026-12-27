// deepseek-up-T :: dsh-up-t 插件的离线单测
//
// 为什么要有它：插件的真实运行环境是 DSH 宿主进程，而**宿主的注入表是启动时一次性收集的**——
// 这意味着「行没赶上收集」这类失败是**静默**的（装好了却什么都不出现，还不报错）。
// 这类 bug 在真机上很难复现，所以必须在离线把 apply() 的行为钉死：
//   · 注册的是内联 `script` 行，**绝不能**是 `script-src`（后者 404 会让整个应用起不来）
//   · 行文本里带 onerror 吞错
//   · 重复触发注入表不会重复推同一条
//   · webServer 就绪后注册了 client.js 与 status.json 两条精确路由
//   · 两个 handler 真的能产出可用的响应
//   · 清理路径不抛
//
//   node test/plugin.test.mjs

import assert from 'node:assert/strict';
import path from 'node:path';
import { readFileSync, existsSync, rmSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN = path.resolve(HERE, '..', 'plugins', 'dsh-up-t');

const CLIENT_PATH = '/dsh-up-t/client.js';
const STATUS_PATH = '/dsh-up-t/status.json';
const ACTION_PATH = '/dsh-up-t/action';
const SEEN_PATH = '/dsh-up-t/seen';
const BALANCE_PATH = '/dsh-up-t/balance.json';
const WALLPAPER_PATH = '/dsh-up-t/wallpaper';
const ALL_ROUTES = [CLIENT_PATH, STATUS_PATH, ACTION_PATH, SEEN_PATH, BALANCE_PATH, '/dsh-up-t/quotas.json', WALLPAPER_PATH];

const results = [];
function check(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
  } catch (err) {
    results.push({ name, ok: false, err });
  }
}

/** 处理请求的那几条路径是异步的（读 body、跑子进程），所以要有异步版。 */
async function checkAsync(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (err) {
    results.push({ name, ok: false, err });
  }
}

/** 假的 IncomingMessage：只实现路由真正用到的那几样。 */
function makeReq({ method = 'POST', headers = {}, body = '' } = {}) {
  const listeners = { data: [], end: [], error: [] };
  let resumed = false;
  let destroyed = false;
  const req = {
    method,
    headers,
    resumed: false,
    destroyed: false,
    destroy() { destroyed = true; req.destroyed = true; },
    // 真实 IncomingMessage 一定有 resume()：守卫拒掉一个带 body 的 POST 时靠它把流排空，
    // 否则连接不会被复用。假件漏了它，会让「403 守卫」看起来返回 500（被 try/catch 吞掉）。
    resume() { resumed = true; req.resumed = true; return req; },
    on(event, cb) { (listeners[event] ??= []).push(cb); return req; },
  };
  // 真实的 req 是流：注册完监听器之后才会推数据，且是异步的。
  queueMicrotask(() => {
    if (destroyed) return;
    if (!resumed) for (const cb of listeners.data) cb(Buffer.from(body, 'utf8'));
    for (const cb of listeners.end) cb();
  });
  return req;
}

// ── 假的宿主侧服务 ────────────────────────────────────────────────

function makeRes() {
  return {
    statusCode: null,
    headers: null,
    body: null,
    writeHead(code, headers) { this.statusCode = code; this.headers = headers; },
    end(body) { this.body = body; },
  };
}

function makeHarness() {
  const state = {
    injectHandlers: [],
    rootEffects: [],
    injectCalls: [],
    pendingInject: [],
    routes: [],
    tapIndexFns: [],
    ctxEffects: [],
  };

  const root = {
    on(event, cb) { state.injectHandlers.push({ event, cb }); return () => {}; },
    effect(fn) { state.rootEffects.push(fn); return () => {}; },
    inject(deps, cb) {
      state.injectCalls.push({ deps, cb });
      state.pendingInject.push(cb);
      return () => {};
    },
  };

  const ctx = {
    webServer: {
      register(route) { state.routes.push(route); return () => {}; },
      tapIndex(fn) { state.tapIndexFns.push(fn); return () => {}; },
      // 监听事实：真实服务有这四样（见 dsh-host-webserver 的 README）。端口允许配成 0 ⇒
      // 由 OS 分配，所以插件必须把**实际**监听处记进心跳，外面才探得到。
      host: '127.0.0.1',
      port: 54639,
      protocol: 'http:',
      getOrigin() { return 'http://127.0.0.1:54639'; },
    },
    effect(fn) { state.ctxEffects.push(fn); return () => {}; },
  };

  // 真实 Cordis 会在依赖就绪后调用 inject 的回调；这里手动模拟那个时刻。
  const settle = () => {
    const pending = state.pendingInject.splice(0);
    for (const cb of pending) cb(ctx);
  };

  return { state, root, ctx, settle };
}

const mod = await import(new URL(`file:///${path.join(PLUGIN, 'lib', 'index.js').replace(/\\/g, '/')}`).href);
const plugin = mod.default;

// 宿主可能正跑着、且在它自己 apply() 时已经把心跳写进了 .runtime/heartbeat.json。
// 下面这些用例会把这枚文件反复覆写成「测试进程的心跳」，而宿主只在加载时写一次、
// 没有别的重写路径 —— 所以必须在动它之前把宿主的那一份原样存下来，结尾写回。
// （老版清理直接 rmSync 整个 .runtime：跑一次测试套件，宿主的心跳就没了，
// `dsht accept` 的「插件写过心跳」从此 SKIP 到下一次重启为止 —— 修的就是这个。）
const hostHeartbeat = existsSync(mod.heartbeatPath)
  ? readFileSync(mod.heartbeatPath)
  : null;

check('默认导出带 name 与 apply', () => {
  assert.equal(typeof plugin, 'object');
  assert.equal(plugin.name, 'dsh-up-t');
  assert.equal(typeof plugin.apply, 'function');
});

const { state, root, ctx, settle } = makeHarness();
plugin.apply(root);

// ── ⓪ 心跳 ──────────────────────────────────────────────────────
//
// 心跳是「这个插件到底被加载并执行了没有」的**唯一文件级证据**：宿主侧的失败路径
// 全都是静默的（没重启 → 什么都没发生；客户端脚本 404 → 开关里少一页），
// 所以 doctor 只能靠这枚文件回答「重启有没有把我的插件装进去」。
// 它必须真的落盘、是合法 JSON、且 pid 就是加载它的那个进程。

check('apply() 第一件事就是写心跳（不依赖任何服务，所以不会被后续失败吞掉）', () => {
  assert.equal(mod.heartbeatPath, path.join(PLUGIN, '.runtime', 'heartbeat.json'));
  assert.ok(existsSync(mod.heartbeatPath), `心跳文件不存在：${mod.heartbeatPath}`);
});

check('心跳是合法 JSON，且带 plugin / version / pid / at', () => {
  const beat = JSON.parse(readFileSync(mod.heartbeatPath, 'utf8'));
  assert.equal(beat.plugin, 'dsh-up-t');
  assert.equal(beat.version, JSON.parse(readFileSync(path.join(PLUGIN, 'package.json'), 'utf8')).version);
  assert.equal(beat.pid, process.pid, 'pid 必须是写它的那个进程，否则 doctor 的存活判断没有意义');
  assert.ok(Number.isFinite(Date.parse(beat.at)), `at 不是可解析的时间：${beat.at}`);
});

check('心跳绝不抛异常：写不进去也要返回 ok=false 而不是让 apply() 炸掉', () => {
  const res = mod.writeHeartbeat();
  assert.equal(typeof res, 'object');
  assert.equal(res.ok, true);
  assert.equal(res.file, mod.heartbeatPath);
});

// ── ① 注入行 ────────────────────────────────────────────────────

check('apply() 立刻注册了 webserver/index-inject（不等待任何服务）', () => {
  assert.equal(state.injectHandlers.length, 1);
  assert.equal(state.injectHandlers[0].event, 'webserver/index-inject');
});

check('对象级没有 inject —— 它会把 apply() 推迟到服务就绪之后，让行赶不上一次性收集', () => {
  assert.equal(plugin.inject, undefined);
});

function fireInject() {
  const table = [];
  state.injectHandlers[0].cb(table);
  return table;
}

check('推的是内联 script 行，不是 script-src（script-src 加载失败会拒绝 boot，整个应用起不来）', () => {
  const table = fireInject();
  assert.equal(table.length, 1);
  assert.equal(table[0].kind, 'script');
  assert.equal(typeof table[0].text, 'string');
  assert.ok(!table.some((r) => r.kind === 'script-src'), '不得出现 script-src 行');
});

check('行文本自己建 <script src=…>、吞掉 onerror、且带幂等标记', () => {
  const row = fireInject()[0];
  assert.ok(row.text.includes(`s.src="${CLIENT_PATH}"`), '行文本必须指向 client.js');
  assert.ok(row.text.includes('s.onerror=function(){}'), '必须吞掉 onerror');
  assert.ok(row.text.includes('__DSH_UP_T_LOADED__'), '必须有幂等标记');
  assert.ok(!row.text.includes('await'), '不得出现 await（渲染层对 script 行不做异步等待）');
});

check('重复触发注入表不会重复推同一条', () => {
  const table = [];
  state.injectHandlers[0].cb(table);
  state.injectHandlers[0].cb(table);
  state.injectHandlers[0].cb(table);
  assert.equal(table.length, 1);
});

check('表里已经有同目标的（旧写法留下的）行时不重复推', () => {
  const table = [{ kind: 'script', text: `var s="/x";s.src="${CLIENT_PATH}"` }];
  state.injectHandlers[0].cb(table);
  assert.equal(table.length, 1);
  const table2 = [{ kind: 'script-src', src: CLIENT_PATH }];
  state.injectHandlers[0].cb(table2);
  assert.equal(table2.length, 1);
});

// ── ② 服务就绪之后 ──────────────────────────────────────────────

check('root.inject 只依赖 webServer', () => {
  assert.equal(state.injectCalls.length, 1);
  assert.deepEqual(state.injectCalls[0].deps, ['webServer']);
});

// 模拟「依赖就绪」那一刻：真实宿主在这里才调用回调。
check('依赖就绪前就已经注册了注入行（这是桌面端能看到挂件的唯一原因）', () => {
  assert.equal(state.injectHandlers.length, 1);
  assert.equal(state.routes.length, 0, '此时还不该有路由 —— 服务没就绪');
  settle();
});

check('依赖就绪后注册了包括图片导入的七条精确路由', () => {
  assert.equal(state.routes.length, 7);
  const byPath = Object.fromEntries(state.routes.map((r) => [r.path, r]));
  assert.deepEqual(Object.keys(byPath).sort(), ALL_ROUTES.slice().sort());
  for (const r of state.routes) {
    assert.equal(r.kind, 'exact');
    assert.equal(typeof r.handler, 'function');
  }
});

check('依赖就绪后心跳推进到 ready，并记下路由与完整的 trail', () => {
  const beat = JSON.parse(readFileSync(mod.heartbeatPath, 'utf8'));
  assert.equal(beat.stage, 'ready');
  assert.deepEqual(beat.routes, ALL_ROUTES);
  assert.deepEqual(beat.trail.map((s) => s.stage), ['apply', 'ready'], 'trail 要能看出它走过哪两步');
  assert.equal(beat.loadedAt, beat.trail[0].at, 'loadedAt 必须钉在第一枚心跳的时刻，不能随 ready 一起被改写');
  assert.ok(beat.at >= beat.loadedAt, `at(${beat.at}) 不该早于 loadedAt(${beat.loadedAt})`);
});

// ── 监听事实：外面要靠它才知道该探哪个端口 ─────────────────────
//
// 为什么这几条必须有测试盯着：`webServer` 的 port 允许配成 0 ⇒ 由 OS 分配，端口每次启动都可能
// 不同。不记进心跳，`dsht accept` 就只能猜一个写死的默认端口，猜错时报的是「连不上」——
// 与「插件没加载」在输出里长得一模一样。2026-11-03 真机上就为此误判过一次。

check('ready 心跳记下宿主这次在哪听（host / port / protocol / origin）', () => {
  const beat = JSON.parse(readFileSync(mod.heartbeatPath, 'utf8'));
  assert.deepEqual(beat.server, {
    host: '127.0.0.1', port: 54639, protocol: 'http:', origin: 'http://127.0.0.1:54639',
  });
});

check('origin 是 accept 直接拿去用的那一条，必须是可拼接的根 URL（无尾斜杠）', () => {
  const beat = JSON.parse(readFileSync(mod.heartbeatPath, 'utf8'));
  assert.ok(/^https?:\/\/[^/]+$/.test(beat.server.origin), `不是干净的根 URL：${beat.server.origin}`);
});

// 这是从宿主 README 读来的契约，不是猜的：「getOrigin() 在端口绑定之前、或监听没有 URL 形式时
// 会抛」。心跳绝不该因此整枚丢掉 —— 丢了的话 accept 连 stage 都读不到，退化得比没有这个功能更糟。
check('getOrigin() 抛错时：origin 为 null，其余事实照记，且不抛', () => {
  const facts = mod.readServerFacts({
    host: '127.0.0.1', port: 0, protocol: 'http:',
    getOrigin() { throw new Error('listener is not bound yet'); },
  });
  assert.deepEqual(facts, { host: '127.0.0.1', port: 0, protocol: 'http:', origin: null });
});

check('webServer 整个缺席 / 字段缺失也不抛，一律记成 null（绝不编一个地址出来）', () => {
  assert.deepEqual(mod.readServerFacts(undefined),
    { host: null, port: null, protocol: null, origin: null });
  assert.deepEqual(mod.readServerFacts({}),
    { host: null, port: null, protocol: null, origin: null });
  // 旧宿主可能压根没有 getOrigin 这个方法（可选调用，不能炸）。
  assert.deepEqual(mod.readServerFacts({ host: '::1', port: 1, protocol: 'https:' }),
    { host: '::1', port: 1, protocol: 'https:', origin: null });
});

// 「加载了」和「能用」是两件事。只写 apply 的那种形状，正是「界面里什么都没有、也没有报错」的
// 静默失败 —— doctor 与设置页靠 stage 把这一种和「压根没加载」分开。
check('只走到 apply 的心跳形状 = 加载了但依赖没就绪（doctor 据此报警）', () => {
  mod.writeHeartbeat('apply');
  const beat = JSON.parse(readFileSync(mod.heartbeatPath, 'utf8'));
  assert.equal(beat.stage, 'apply');
  assert.equal(beat.routes, undefined, '没走到 ready 就不该声称注册了路由');
  assert.deepEqual(beat.trail.map((s) => s.stage), ['apply'], '新的 apply 要丢掉上一次生命周期的 trail');
  assert.equal(beat.loadedAt, beat.at, '只有一步时 loadedAt 就是它自己');
  mod.writeHeartbeat('ready', { routes: ALL_ROUTES }); // 还原，后面还要用
});

check('注册了 tapIndex（Web 形态用；桌面端靠注入行）', () => {
  assert.equal(state.tapIndexFns.length, 1);
  const html = state.tapIndexFns[0]('<html><body>hi</body></html>');
  assert.ok(html.includes(`<script defer src="${CLIENT_PATH}"></script>`));
  assert.ok(html.indexOf('</body>') > html.indexOf(CLIENT_PATH), '标签必须在 </body> 之前');
  const again = state.tapIndexFns[0](html);
  assert.equal(again, html, 'tapIndex 必须幂等');
});

check('client.js 路由返回 200 + JS 且内容非空', () => {
  const route = state.routes.find((r) => r.path === CLIENT_PATH);
  const res = makeRes();
  route.handler({ url: CLIENT_PATH }, res);
  assert.equal(res.statusCode, 200);
  assert.match(res.headers['Content-Type'], /javascript/);
  assert.ok(Buffer.isBuffer(res.body));
  const text = res.body.toString('utf8');
  assert.ok(text.length > 500, '客户端脚本不该是空的');
  assert.ok(text.includes('__DSH_UP_T_CLIENT__'), '必须是经典脚本 IIFE 形态');
  assert.ok(!/^\s*import\s/m.test(text), '不得含 ESM import（CSP 不允许）');
  // 胶囊也要握手：注入行没被收集时，它是**唯一**能替渲染层说话的证人（而且它和客户端 bundle
  // 是两条独立的投递通道，分开记才分得清「胶囊在、设置页不在」和反过来）。
  assert.ok(text.includes("'/dsh-up-t/seen'"), '胶囊必须向 /dsh-up-t/seen 握手');
  assert.ok(text.includes("via: 'capsule'"), '两条通道要靠 via 区分');
});

check('status.json 路由返回可解析的 JSON，且字段齐备', () => {
  const route = state.routes.find((r) => r.path === STATUS_PATH);
  const res = makeRes();
  route.handler({ url: STATUS_PATH }, res);
  assert.equal(res.statusCode, 200);
  assert.match(res.headers['Content-Type'], /application\/json/);
  const j = JSON.parse(res.body.toString('utf8'));
  assert.equal(j.ok, true);
  assert.equal(j.plugin.name, 'dsh-up-t');
  assert.equal(typeof j.plugin.version, 'string');
  assert.equal(typeof j.time, 'string');
  if (j.install) {
    assert.equal(j.install.judgedBy, 'size', '只允许按大小判定，不得声称逐字节结论');
    assert.equal(typeof j.install.dir, 'string');
    assert.ok([true, false, null].includes(j.install.sameSizeAsBackup));
  }
  // 暂存产物必须**一直**在 status.json 里：界面靠它说「待落盘」，而这一格缺失时
  // 界面只能表现为「一切正常」—— 那正是这条链要修的病。
  assert.ok(j.staged && typeof j.staged === 'object', 'status.json 必须带 staged 事实');
  assert.equal(typeof j.staged.file, 'string', '要说清比的是哪一份文件');
  // 测试进程里没有 Electron 的 resourcesPath ⇒ 拿不到在用安装包 ⇒ 必须是 unavailable。
  // 「拿不到」在这里绝不能变成 pending：把没证据说成「待落盘」会让人去落一个不该落的包。
  assert.equal(j.staged.status, 'unavailable');
  assert.equal(typeof j.staged.why, 'string');
  assert.ok(j.staged.why.length > 0, '说不清为什么拿不到，这一格就没有意义');
  assert.equal(j.staged.deltaBytes, null, '两侧没凑齐时不许给差值');
});

// ── 暂存产物：把「待落盘」变成一条可核对的判定 ──────────────────────
//
// 这一段守的是一条**真实代价**：一份含修复的暂存包在磁盘上等了一整天没落盘，而当时界面上
// 一个字都不说 —— 打开设置页全是「一切正常」，人只能以为改动已经生效。
//
// 判定表被刻意做成纯函数（`stagedVerdict`）就是为了这里：五个状态直接喂数字，不用去改真文件。
// 用真文件造「0 字节的暂存包」意味着测试中途一死就留下一个被改过的 121 MB 产物。

check('stagedVerdict：五个状态各自说各自的话，不把「拿不到」说成「有改动」', () => {
  const v = mod.stagedVerdict;
  // 0 字节 / 读不到：不是「有改动」的证据（与 findInstall 那条教训同源）
  assert.equal(v({ bytes: 0, mtimeMs: 9, installedBytes: 5, installedMtimeMs: 1 }).status, 'unavailable');
  assert.equal(v({ bytes: null, mtimeMs: 9, installedBytes: 5, installedMtimeMs: 1 }).status, 'unavailable');
  // 拿不到在用安装包的大小：同样不许猜方向
  assert.equal(v({ bytes: 121422676, mtimeMs: 9, installedBytes: null, installedMtimeMs: 1 }).status, 'unavailable');
  assert.match(v({ bytes: 10, mtimeMs: 9, installedBytes: null, installedMtimeMs: 1 }).why, /没拿到在用安装包的大小/);
  // 大小相同：只说大小相同（这是个 121 MB 的文件，这里刻意不算 sha256）
  const same = v({ bytes: 10, mtimeMs: 9, installedBytes: 10, installedMtimeMs: 1 });
  assert.equal(same.status, 'same-size');
  assert.equal(same.deltaBytes, 0);
  assert.match(same.why, /不等于逐字节相同/);
  // 暂存更新 ⇒ 待落盘（唯一要人动手的那一态）
  const pending = v({ bytes: 121422676, mtimeMs: 200, installedBytes: 121421984, installedMtimeMs: 100 });
  assert.equal(pending.status, 'pending');
  assert.equal(pending.deltaBytes, 692, '差多少字节要能报出来');
  // 暂存更旧 ⇒ 提醒别拿它落盘（「更新」的反面不是「没事」，是「先重新构建」）
  assert.equal(v({ bytes: 121300000, mtimeMs: 1, installedBytes: 121421984, installedMtimeMs: 100 }).status, 'behind');
  assert.match(v({ bytes: 1, mtimeMs: 1, installedBytes: 2, installedMtimeMs: 100 }).why, /先重新构建/);
  // 大小不同但没有可比的时间戳 ⇒ differs，不许硬猜成 pending
  const unknown = v({ bytes: 11, mtimeMs: null, installedBytes: 10, installedMtimeMs: 100 });
  assert.equal(unknown.status, 'differs');
  assert.equal(unknown.deltaBytes, 1);
  assert.match(unknown.why, /判不出谁更新/);
});

check('stagedFacts：在这台机器上真的找到了项目根与暂存包', () => {
  // 这条不是「测环境」：它钉的是**路径推导**。插件是通过 junction 装进 profile 的，
  // 一旦 realpath 那一步失效，项目根就会变成 ...\node_modules，而表现是「什么都拿不到」却不报错。
  const root = mod.findProjectRoot();
  assert.equal(root, path.resolve(HERE, '..'), '项目根必须解析到仓库根（junction 的 realpath 必须生效）');
  const facts = mod.stagedFacts({ asar: null, asarBytes: null });
  assert.equal(facts.file, path.join(root, 'state', 'staged', 'app.asar'));
  if (existsSync(facts.file)) {
    assert.ok(facts.bytes > 0, '暂存包存在时大小必须 > 0');
    assert.equal(facts.status, 'unavailable', '没有「在用安装包」可比 ⇒ 必须是 unavailable');
    assert.match(facts.why, /没拿到在用安装包的大小/);
  } else {
    assert.equal(facts.status, 'unavailable');
    assert.match(facts.why, /还没构建过暂存包/);
  }
});

// 心跳的对外面：status.json 必须把**磁盘上**的心跳原样带出来。
// 这一条必须放在服务就绪之后 —— 它走的是真实路由，不是直接调 collectStatus。
check('status.json 把磁盘上的心跳原样带出来，且写失败时显式暴露', () => {
  const route = state.routes.find((r) => r.path === STATUS_PATH);
  const res = makeRes();
  route.handler({ url: STATUS_PATH }, res);
  const status = JSON.parse(res.body.toString('utf8'));
  assert.equal(status.heartbeatWriteError, null, '心跳写失败必须显式暴露，不能静默');
  assert.equal(status.heartbeatFile, mod.heartbeatPath);
  assert.equal(status.heartbeat?.pid, process.pid, 'status 里的心跳必须来自磁盘，而不是内存里的变量');
});

/** 把路由的响应体当 JSON 读。握手那一段也用得到，所以定义必须在这两段之前。 */
const actionJson = (res) => JSON.parse(res.body.toString('utf8'));

await checkAsync('背景导入只有所有者发出的显式 POST 可以调用，拒绝内网地址', async () => {
  const route = state.routes.find(r => r.path === WALLPAPER_PATH);
  assert.equal(route.auth, 'required');
  const invoke = async (kind, method = 'POST', headers = { 'x-dsh-up-t': '1' }) => {
    const body = JSON.stringify({ url: 'https://127.0.0.1/hidden?private=data' });
    const res = makeRes();
    await route.handler(makeReq({ method, body, headers }), res, { principal: { kind } });
    assert.equal(res.headers['Cache-Control'], 'no-store');
    assert.doesNotMatch(String(res.body), /127\.0|private/);
    return res.statusCode;
  };
  assert.equal(await invoke('guest'), 403);
  assert.equal(await invoke('owner', 'POST', {}), 403);
  assert.equal(await invoke('owner', 'GET'), 405);
  assert.equal(await invoke('owner'), 400);
});

await checkAsync('额度路由只接受所有者 GET，心跳仅记录汇总状态', async () => {
  const route = state.routes.find(r => r.path === '/dsh-up-t/quotas.json');
  assert.equal(route.auth, 'required');
  const request = async (kind, method = 'GET') => {
    const res = makeRes();
    await route.handler({ url: route.path, method }, res, kind && { principal: { kind } });
    return res;
  };
  assert.equal((await request()).statusCode, 403);
  assert.equal((await request('guest')).statusCode, 403);
  assert.equal((await request('owner', 'POST')).statusCode, 405);
  ctx.get = name => name === 'llm' ? {
    listProviders: () => [{ id: 'test-account' }], listConfigurableProviders: () => [],
  } : undefined;
  try {
    const res = await request('owner');
    assert.equal(res.statusCode, 200);
    assert.equal(actionJson(res).providers[0].status, 'unsupported');
    const beat = JSON.parse(readFileSync(mod.heartbeatPath, 'utf8'));
    assert.equal(beat.quotaCheck.providers, 1);
    assert.equal(beat.quotaCheck.errors, 0);
    assert.equal(beat.quotaCheck.ok, true);
    assert.doesNotMatch(JSON.stringify(beat.quotaCheck), /test-account|balances|remaining|apiKey/);
  } finally { delete ctx.get; }
});

// ── 握手通道（/dsh-up-t/seen）──────────────────────────────────────
//
// 这是「界面里出现了吗」这条链上**最后一段静默区**：宿主知道自己注册了路由（心跳的 ready），
// 但不知道浏览器有没有真的把脚本跑起来 —— 注入行可能没被收集、bundle 可能在渲染层抛错，
// 两种都不报错。所以让渲染层自己 POST 一句「我到了」，并把两条投递通道分开记。

/** 打一次 seen 路由并等它给出响应。 */
async function driveSeen(req) {
  const route = state.routes.find((r) => r.path === SEEN_PATH);
  assert.ok(route, 'seen 路由必须已注册');
  const res = makeRes();
  route.handler(req, res);
  for (let i = 0; i < 4000 && res.statusCode === null; i += 1) {
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.notEqual(res.statusCode, null, '路由没有给出任何响应');
  return res;
}

await checkAsync('seen 路由：GET 只读（还没人握手时 seen 为 null，永不记录）', async () => {
  const res = await driveSeen(makeReq({ method: 'GET' }));
  assert.equal(res.statusCode, 200);
  const j = actionJson(res);
  assert.equal(j.ok, true);
  assert.equal(j.seen, null, 'GET 绝不能凭空造出一次握手');
});

await checkAsync('seen 路由：缺 x-dsh-up-t 头一律 403（别的网页不能伪造握手）', async () => {
  const res = await driveSeen(makeReq({ method: 'POST', body: JSON.stringify({ via: 'bundle' }) }));
  assert.equal(res.statusCode, 403);
  assert.equal(actionJson(res).ok, false);
});

await checkAsync('seen 路由：握手落进内存与磁盘心跳，且两条通道分开记', async () => {
  const res = await driveSeen(makeReq({
    method: 'POST',
    headers: { 'x-dsh-up-t': '1' },
    body: JSON.stringify({ via: 'capsule' }),
  }));
  assert.equal(res.statusCode, 200);
  const seen = actionJson(res).seen;
  assert.ok(Number.isFinite(Date.parse(seen.at)), '握手必须带时间戳');
  assert.equal(seen.count, 1);
  assert.deepEqual(Object.keys(seen.sources), ['capsule']);

  // 磁盘上的那一份才是 doctor 的证据（doctor 只读文件）。
  const beat = JSON.parse(readFileSync(mod.heartbeatPath, 'utf8'));
  assert.equal(beat.client.count, 1);
  assert.ok(beat.client.sources.capsule, '磁盘心跳里必须能看出是哪条通道握的手');
  assert.equal(beat.client.sources.bundle, undefined, 'bundle 还没握过手，就不能凭空记上');

  // 第二条通道：同一份记录里应当出现两个来源。
  await driveSeen(makeReq({
    method: 'POST',
    headers: { 'x-dsh-up-t': '1' },
    body: JSON.stringify({ via: 'bundle' }),
  }));
  const beat2 = JSON.parse(readFileSync(mod.heartbeatPath, 'utf8'));
  assert.equal(beat2.client.count, 2);
  assert.deepEqual(Object.keys(beat2.client.sources).sort(), ['bundle', 'capsule']);

  // status.json 也要带出来（设置页显示的就是它）。
  const statusRes = makeRes();
  state.routes.find((r) => r.path === STATUS_PATH).handler({ url: STATUS_PATH }, statusRes);
  const status = actionJson(statusRes);
  assert.equal(status.clientSeen.count, 2, 'status 必须带上当前的握手状态');
});

// ── 操作通道（/dsh-up-t/action）────────────────────────────────────
//
// 这一段守的是「按钮点了会发生什么」。它的失败模式同样是静默的：路由没注册、守卫漏了、
// 或者 spawn 那一层根本跑不起来 —— 界面上只会看到一个转圈然后什么都没有。
// 所以这里既断言守卫（403/405/400），也**真的 spawn 一次**。

/** 打一次 action 路由并等它给出响应。 */
async function driveAction(req) {
  const route = state.routes.find((r) => r.path === ACTION_PATH);
  assert.ok(route, 'action 路由必须已注册');
  const res = makeRes();
  route.handler(req, res);
  for (let i = 0; i < 4000 && res.statusCode === null; i += 1) {
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.notEqual(res.statusCode, null, '路由没有给出任何响应');
  return res;
}

await checkAsync('action 路由：GET 无头也答一句（好让人用浏览器确认路由活着）', async () => {
  const res = await driveAction(makeReq({ method: 'GET' }));
  assert.equal(res.statusCode, 200);
  const j = actionJson(res);
  assert.equal(j.ok, true);
  assert.ok(Array.isArray(j.actions) && j.actions.length > 0);
  assert.ok(j.actions.includes('doctor') && j.actions.includes('snapshotCreate'));
  // 验收是重启之后要用的那一个，而且**只读**：它不该被标成写盘类（否则界面会先弹一次确认，
  // 而「确认要验收吗」这种问题会教人习惯性点掉确认框 —— 那个习惯迟早会点掉一个真的写操作）。
  assert.ok(j.actions.includes('accept'), '重启后验收必须挂在界面上');
  assert.equal(mod.ACTIONS.accept.writes, false, 'accept 只读，不得标成写盘类');
  assert.deepEqual(Array.from(mod.ACTIONS.accept.argv({})), ['accept', '--json']);
});

await checkAsync('action 路由：specs 表完整，且写盘类操作都标了 writes（界面据此二次确认）', async () => {
  const res = await driveAction(makeReq({ method: 'GET' }));
  const specs = actionJson(res).specs;
  assert.ok(Array.isArray(specs) && specs.length > 0, 'GET 必须带上界面要用的 specs');
  for (const s of specs) {
    assert.ok(typeof s.name === 'string' && s.name.length > 0, '每个 spec 都要有 name');
    assert.ok(typeof s.label === 'string' && s.label.length > 0, `${s.name} 缺 label`);
    assert.ok(typeof s.hint === 'string' && s.hint.length > 0, `${s.name} 缺 hint（界面拿它当按钮 title）`);
    assert.equal(typeof s.writes, 'boolean', `${s.name} 的 writes 必须是布尔`);
  }
  const byName = Object.fromEntries(specs.map((s) => [s.name, s]));
  for (const name of ['doctor', 'upgrade', 'precheck', 'snapshotList', 'snapshotCreate', 'upgradeStage', 'accept']) {
    assert.ok(byName[name], `specs 里缺 ${name}`);
    assert.equal(mod.ACTIONS[name].json, true, `${name} 要有机器可读结果，设置页才能给出简明结论`);
  }
  assert.equal(byName.doctor.writes, false);
  assert.equal(byName.upgrade.writes, false);
  assert.equal(byName.snapshotList.writes, false);
  assert.equal(byName.precheck.writes, true, 'precheck 会写探针家，必须二次确认');
  assert.equal(byName.snapshotCreate.writes, true);
  assert.equal(byName.upgradeStage.writes, true, '重打会写 state/staged/，必须二次确认');
});

await checkAsync('action 路由：缺少 x-dsh-up-t 头一律 403（别的网页不能悄悄让本机跑命令）', async () => {
  const res = await driveAction(makeReq({ method: 'POST', body: JSON.stringify({ action: 'doctor' }) }));
  assert.equal(res.statusCode, 403);
  assert.match(actionJson(res).error, /x-dsh-up-t/);
});

await checkAsync('action 路由：GET 永远只列动作、绝不执行（写盘操作不能靠 GET 触发）', async () => {
  const res = await driveAction(makeReq({
    method: 'GET',
    headers: { 'x-dsh-up-t': '1' },
    body: JSON.stringify({ action: 'snapshotCreate' }),
  }));
  assert.equal(res.statusCode, 200);
  const j = actionJson(res);
  assert.equal(j.ok, true);
  assert.ok(Array.isArray(j.actions) && j.actions.length > 0);
  assert.equal(j.stdout, undefined, 'GET 不得返回任何命令输出');
  assert.equal(j.code, undefined);
});

await checkAsync('action 路由：GET/POST 之外的方法一律 405', async () => {
  const res = await driveAction(makeReq({ method: 'PUT', headers: { 'x-dsh-up-t': '1' } }));
  assert.equal(res.statusCode, 405);
  assert.match(actionJson(res).error, /POST/);
});

await checkAsync('action 路由：头对了但 body 不是 JSON 时 400', async () => {
  const res = await driveAction(makeReq({ method: 'POST', headers: { 'x-dsh-up-t': '1' }, body: '{oops' }));
  assert.equal(res.statusCode, 400);
  assert.match(actionJson(res).error, /JSON/);
});

await checkAsync('action 路由：不在白名单里的 action 返回 400 并附上白名单', async () => {
  const res = await driveAction(makeReq({
    method: 'POST',
    headers: { 'x-dsh-up-t': '1' },
    body: JSON.stringify({ action: 'rm -rf /' }),
  }));
  assert.equal(res.statusCode, 400);
  const j = actionJson(res);
  assert.equal(j.ok, false);
  assert.ok(Array.isArray(j.actions) && j.actions.includes('doctor'));
});

await checkAsync('runAction 真能把命令跑起来（顺带钉住「spawn 这一路走得通」）', async () => {
  if (!mod.findProjectRoot()) {
    console.log('  （跳过：找不到项目根，操作按钮在这个形态下不可用）');
    return;
  }
  const r = await mod.runAction('snapshotList');
  assert.equal(r.ok, true, `命令应当成功：${r.stderr || r.error || ''}`);
  assert.equal(r.code, 0);
  assert.equal(r.writes, false);
  assert.ok(r.ms >= 0);
  assert.ok(typeof r.stdout === 'string' && r.stdout.length > 0, 'stdout 不该是空的');
  assert.ok(Array.isArray(r.json?.items), '快照列表应该返回 JSON 条目');
  assert.match(r.display, /快照列表：共/);
  // 仓库布局是 deepseek-up-T/deepseek-up-t；findProjectRoot 必须落到带 src/cli.mjs 的那一层。
  assert.equal(path.normalize(r.root), path.normalize(path.resolve(HERE, '..')));
});

check('Electron 操作必须用独立 Node，不能退回会误读 ASAR 的 Electron 可执行文件', () => {
  const bundled = 'C:\\dsh\\node.exe';
  assert.equal(mod.chooseActionNode({ electron: false, current: 'C:\\node.exe', bundled, exists: () => false }), 'C:\\node.exe');
  assert.equal(mod.chooseActionNode({ electron: true, current: 'C:\\Harness.exe', bundled, exists: () => true }), bundled);
  assert.throws(() => mod.chooseActionNode({ electron: true, current: 'C:\\Harness.exe', bundled, exists: () => false }), /找不到 DSH 自带的独立 Node/);
});

check('按钮结果把体检和升级报告压成结论，并保留真实失败原因', () => {
  const doctor = mod.actionSummary('doctor', {
    summary: { total: 2, error: 1, warn: 0 },
    checks: [{ ok: false, level: 'error', id: 'app.asar', detail: '读不到', hint: '检查安装目录' }],
  });
  assert.match(doctor, /2 项，1 错误/);
  assert.match(doctor, /app.asar：读不到/);
  assert.match(doctor, /建议：检查安装目录/);
  const upgrade = mod.actionSummary('upgradeStage', {
    verdict: 'unchanged', needsReapply: [], neverApplied: [], stale: [], l0Drift: [],
    staged: { attempted: false, ok: true, reason: '没有需要重打的声明' },
  });
  assert.match(upgrade, /没有检测到升级/);
  assert.match(upgrade, /没有执行重打：没有需要重打的声明/);
});

check('验收、预检和快照摘要保留关键结论及失败修法', () => {
  const accept = mod.actionSummary('accept', {
    summary: { pass: 2, fail: 1, skip: 0, manual: 1 },
    items: [
      { status: 'fail', name: '宿主路由', detail: '连不上', fix: '启动 Harness' },
      { status: 'manual', name: '启动动画' },
    ],
  });
  assert.match(accept, /1 失败/);
  assert.match(accept, /修法：启动 Harness/);
  assert.match(accept, /需目视确认：启动动画/);
  const precheck = mod.actionSummary('precheck', {
    ok: false, entries: 201, problems: [{ kind: 'config', text: '缺少配置' }], notes: [],
    diff: { added: [], removed: [], changed: [], reordered: false }, saved: false,
  });
  assert.match(precheck, /201 个条目，1 个问题/);
  assert.match(precheck, /缺少配置/);
  assert.match(precheck, /未更新预检基线/);
  assert.match(mod.actionSummary('snapshotList', { items: [{ id: 'snap-1' }] }), /共 1 份[\s\S]*snap-1/);
  assert.match(mod.actionSummary('snapshotCreate', {
    id: 'snap-2', dir: 'D:\\snap-2', meta: { files: [{ present: true }], asar: { sha256: 'abc' } },
  }), /snap-2[\s\S]*1 个配置文件/);
});



// ── ③ 清理 ──────────────────────────────────────────────────────

check('两条清理路径都可调用且不抛', () => {
  for (const fn of state.rootEffects) {
    const dispose = fn();
    assert.equal(typeof dispose, 'function');
    dispose();
  }
  for (const fn of state.ctxEffects) {
    const dispose = fn();
    assert.equal(typeof dispose, 'function');
    dispose();
  }
});

// ── ④ 客户端 bundle（lib/client.js）────────────────────────────────
const CLIENT_SRC = readFileSync(path.join(PLUGIN, 'lib', 'client.js'), 'utf8');

check('客户端插件仍用经典脚本注册，且不再依赖设置页槽位', () => {
  let bundle;
  const window = { __ModuleLoader__: { load(spec) { bundle = spec; } } };
  vm.runInNewContext(CLIENT_SRC, { window });
  assert.equal(bundle.id, 'dsh-up-t');
  const client = bundle.factory();
  assert.equal(client[Symbol.toStringTag], 'Module');
  assert.equal(typeof client.apply, 'function');
  assert.deepEqual(Array.from(client.inject), []);
});

check('没有 __ModuleLoader__ 时静默退出、不抛错', () => {
  vm.runInNewContext(CLIENT_SRC, { window: {} });
});

check('findInstall：0 字节的 app.asar 是「拿不到」，不是「大小不同」——必须被否掉并记下理由', () => {
  // 来源：运行中的旧版实例报过 install.asarBytes: 0，而磁盘上那份是 121MB，
  // 于是设置页得出「已被改造」。0 字节不是证据，它只是坏掉的一条线索。
  const root = mkdtempSync(path.join(tmpdir(), 'dsht-install-'));
  try {
    const real = path.join(root, 'real');
    const decoy = path.join(root, 'decoy');
    mkdirSync(path.join(decoy, 'resources'), { recursive: true });
    mkdirSync(path.join(real, 'resources'), { recursive: true });
    writeFileSync(path.join(decoy, 'resources', 'app.asar'), '');
    writeFileSync(path.join(real, 'resources', 'app.asar'), 'x'.repeat(64));
    writeFileSync(path.join(real, 'version'), '44.0.0\n');

    const resourcesPath = path.join(decoy, 'resources');
    const execPath = path.join(real, 'DeepSeek Harness.exe');
    // 换成别的路径跑一次，跑完**恢复成原样**（原本没有这个属性就删掉）——
    // 测试不许给进程留下状态，否则后面的断言会在一个被改过的世界里通过。
    const withPaths = (r, e, fn) => {
      const prevR = Object.getOwnPropertyDescriptor(process, 'resourcesPath');
      const prevE = Object.getOwnPropertyDescriptor(process, 'execPath');
      Object.defineProperty(process, 'resourcesPath', { value: r, configurable: true });
      Object.defineProperty(process, 'execPath', { value: e, configurable: true });
      try { return fn(); } finally {
        if (prevR) Object.defineProperty(process, 'resourcesPath', prevR); else delete process.resourcesPath;
        if (prevE) Object.defineProperty(process, 'execPath', prevE); else delete process.execPath;
      }
    };

    // 第一条线索（resourcesPath）指向 0 字节的那份：必须跳过它，落到真正有内容的那份。
    const inst = withPaths(resourcesPath, execPath, () => mod.findInstall());
    assert.equal(inst.installDir, real, '必须跳过 0 字节的候选，去找真正的那一份');
    assert.equal(inst.asarBytes, 64, '带回来的必须是真实大小，而不是 0');
    assert.equal(inst.rejected.length, 1, '被否掉的候选要留下来当解释');
    assert.equal(inst.rejected[0].dir, decoy);
    assert.equal(inst.rejected[0].why, '0 字节');
    assert.ok(inst.rejected[0].asar.endsWith(path.join('resources', 'app.asar')));

    // 两条线索指向同一个根时不许在 rejected 里出现两遍（Electron 下这两条线索常常相同）。
    writeFileSync(path.join(decoy, 'resources', 'app.asar'), 'y'.repeat(8));
    const same = withPaths(
      path.join(decoy, 'resources'),
      path.join(decoy, 'DeepSeek Harness.exe'),
      () => mod.findInstall(),
    );
    assert.equal(same.rejected.length, 0, '候选根要去重，否则同一个根会被否掉两次');
    assert.equal(same.asarBytes, 8);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


check('package.json 声明了 dsh.client.platform=web 且导出 ./client', () => {
  const pkg = JSON.parse(readFileSync(path.join(PLUGIN, 'package.json'), 'utf8'));
  assert.equal(pkg.dsh.client.platform, 'web');
  assert.equal(pkg.exports['./client'].default, './lib/client.js');
  assert.equal(pkg.exports['.'].default, './lib/index.js');
});

// ── 汇总 ────────────────────────────────────────────────────────

// 必须清理：这枚心跳的 pid 是测试进程，测试一退出它就变成「来自已退出进程」，
// 留着会让下一次 `dsht doctor` 报 WARN。测试不许给真实环境留状态。
// 但「清理」≠「抹掉宿主的证据」：跑测试之前宿主可能已经写了自己的心跳（pid 是宿主的、
// 还活着）—— 那份要在结尾**原样写回**。宿主没写过（文件本来就不存在）才整个 .runtime
// 抹掉，语义与「不给真实环境留状态」一致。
try {
  if (hostHeartbeat !== null) {
    mkdirSync(path.dirname(mod.heartbeatPath), { recursive: true });
    writeFileSync(mod.heartbeatPath, hostHeartbeat);
  } else {
    rmSync(path.dirname(mod.heartbeatPath), { recursive: true, force: true });
  }
} catch { /* 忽略 */ }

const failed = results.filter((r) => !r.ok);
for (const r of results) {
  console.log(`${r.ok ? '  ok  ' : ' FAIL '} ${r.name}`);
  if (!r.ok) console.log(`        ${r.err?.message ?? r.err}`);
}
console.log('');
if (failed.length) {
  console.log(`插件单测失败：${failed.length}/${results.length}`);
  process.exit(1);
}
console.log(`插件单测通过：${results.length}/${results.length} 项`);
