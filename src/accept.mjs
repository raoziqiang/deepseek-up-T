// deepseek-up-T :: dsht accept —— 落盘改完、重启之后，把要验收的东西一条命令问完
//
// 为什么要有它：改造落盘之后要核对的东西分散在四处 —— L3 声明（安装包层）、L0 声明（profile 层）、
// 运行中的宿主（路由到底活着没有）、渲染层（脚本到底跑起来没有）。人手里只有一张从记忆里抄来的
// 清单，而最容易漏的恰恰是**不报错**的那一类：插件装好了却什么都没出现、注入行没被收集、
// 客户端 bundle 在渲染层加载失败 —— 这几种在界面上长得一模一样。
// 把清单变成命令，就有了固定的判据和固定的顺序。
//
// 三条边界（都写进输出，不许含糊）：
// 1. **只读**。不写盘、不改状态、不留快照。验收本身不该改变被验收的东西。
// 2. **只验事实，不验观感**。「鲸鱼动画好不好看」「胶囊拖不拖得动」只有人知道，
//    这类项标成 MANUAL，**且不计入退出码** —— 把需要人眼的项算成失败，等于教人忽略失败。
// 3. **「没测到」与「没过」是两个结论**。宿主没在跑、没有原版备份、`--no-hash` 跳过了逐字节比对，
//    这些一律标 SKIP 并说明原因，绝不折成 FAIL，也绝不折成 PASS。

import http from 'node:http';
import path from 'node:path';
import { readFileSync, statSync } from 'node:fs';
import { resolvePaths } from './paths.mjs';
import { runDoctor } from './doctor.mjs';
import { runUpgradeCheck } from './upgrade.mjs';
import { stagedFacts } from './staged.mjs';

const DEFAULT_URL = 'http://127.0.0.1:19387';

/**
 * 探针地址从哪来。
 *
 * 为什么不能只有一个写死的默认值：`webServer` 的 `port` 允许配成 0 ⇒ 由 OS 分配，
 * 于是端口**每次启动 Harness 都可能不同**。写死 19387 时，端口一变这一项就报「连不上」——
 * 而「连不上」和「插件没加载」在输出里长得一模一样，排查方向整个错（2026-11-03 真实踩过：
 * 同一次验收换个 `--url` 就从 FAIL 变 OK）。插件在 ready 心跳里记了自己在哪听，所以这里读它。
 *
 * 优先级（显式的永远赢，自动推断只是兜底）：
 *   `--url` > `$DSH_WEB_URL` > 心跳里的 `server.origin` > 写死的默认值
 *
 * 心跳可能是**上一个已退出进程**留下的，那么 origin 也是过期的 —— 这不比猜默认端口更糟，
 * 而且 `source` 会把「这个地址是哪来的」写进输出，读的人自己判断得了。
 *
 * 完整记录见 plugins/dsh-up-t/README.md 的「`server`：宿主这次到底在哪听」。
 */
export function resolveProbeUrl({ url = null, env = null, beat = null } = {}) {
  if (url) return { url, source: '--url' };
  if (env) return { url: env, source: 'DSH_WEB_URL' };
  const origin = beat?.server?.origin;
  // 只接受字符串形式的 origin：心跳是磁盘上的 JSON，任何东西都可能写进去。
  if (typeof origin === 'string' && /^https?:\/\//.test(origin)) {
    return { url: origin.replace(/\/+$/, ''), source: '心跳 server.origin' };
  }
  return { url: DEFAULT_URL, source: '默认值' };
}

/** 只读探针。任何失败都变成一条事实，绝不抛。 */
function probe(url, route, { timeoutMs = 4000 } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };
    let req;
    try {
      req = http.get(`${url}${route}`, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('error', (err) => done({ ok: false, error: String(err?.message ?? err) }));
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8').slice(0, 64 * 1024);
          let json = null;
          try { json = JSON.parse(body); } catch { /* 不是 JSON 也允许：路由可能答别的 */ }
          done({ ok: true, status: res.statusCode, json, body });
        });
      });
    } catch (err) {
      done({ ok: false, error: String(err?.message ?? err) });
      return;
    }
    req.setTimeout(timeoutMs, () => { req.destroy(new Error(`超时（${timeoutMs}ms）`)); });
    req.on('error', (err) => done({ ok: false, error: String(err?.code ? `${err.code}` : (err?.message ?? err)) }));
  });
}

const item = (id, name, status, detail, fix = null) => ({ id, name, status, detail, fix });

/** 声明项：applied 才算过；drift / absent 各给各的修法。
 *  匹配用**声明文件名**：L0 的 `id` 是 cordis 行 id（`tool-ralph`、`product-analytics`…），
 *  和文件名不是一回事，拿 id 去找会得到「找不到声明文件」这种假失败。 */
function declItem(r, { file, name, fixMissing, layer }) {
  const abs = r.patches.find((d) => d.layer === layer && path.basename(d.file ?? '') === file)
    ?? r.patches.find((d) => d.id === file);
  if (!abs) return item(file, name, 'fail', `找不到声明文件（patches/${file}）`, '声明文件被删了或改名了，检查 patches/。');
  const p = abs;
  if (p.error) return item(file, name, 'fail', p.error, '先修声明文件的语法。');
  if (p.state === 'applied') return item(file, name, 'pass', `${p.layer} 声明 ${file} 与现场一致（${p.id}）`);
  if (p.layer === 'L0' && p.state === 'drift') {
    const why = [
      '声明与当前配置存在差异',
      ...p.differences,
      ...(p.declConfig ?? []).map((l) => `声明 ${l}`),
      ...(p.liveConfig ?? []).map((l) => `现场 ${l}`),
    ].join('\n');
    return item(file, name, 'fail', why, '核对当前版本的包名和配置字段，更新对应声明或 profile 配置。');
  }
  if (p.state === 'partial') {
    return item(file, name, 'fail', `安装包里只落了一部分（缺 ${(p.missingInserts ?? []).join(', ') || '若干条目'}）`,
      '重新构建并落盘（Harness 要先完全退出）。');
  }
  if (p.state === 'unknown') {
    return item(file, name, 'skip', '无法判断（没有原版备份可比）', '原版备份 app.asar.whale-backup 不在，无法判断安装包被动过没有。');
  }
  return item(file, name, 'fail', '尚未落盘 —— 不是被升级覆盖，而是从来没做过', fixMissing);
}

// Desktop uses an authenticated WebView. A plain GET can verify its access
// policy, but only this process's recorded callbacks can verify the client.
async function addDesktopChecks(items, P, beat, url, timeoutMs, bundles) {
  const check = (id, name, passed, detail, fix) =>
    items.push(item(id, name, passed ? 'pass' : 'fail', detail, passed ? null : fix));
  const loaded = Date.parse(beat?.loadedAt);
  const current = value => Date.parse(value) >= loaded && Date.parse(value) <= Date.now();
  let alive = false;
  if (Number.isSafeInteger(beat?.pid) && beat.pid > 0) {
    try { process.kill(beat.pid, 0); alive = true; } catch { /* No confirmed live process. */ }
  }
  const sameHost = alive && beat?.stage === 'ready' && beat.plugin === 'dsh-up-t' && beat.electron
    && beat.installDir === P.installDir && current(beat.at)
    && /^http:\/\/127\.0\.0\.1:\d+$/.test(url) && url === beat.server?.origin;
  const status = sameHost ? await probe(url, '/dsh-up-t/status.json', { timeoutMs }) : null;
  const online = sameHost && status?.status === 401;
  check('host-up', '本机桌面进程与匿名访问限制', online,
    sameHost ? `PID ${beat.pid}，匿名 GET 返回 ${status?.status ?? status?.error}` : '未确认当前安装目录的桌面进程和监听地址',
    '启动桌面端后重试，确认插件心跳指向本次进程，状态接口应拒绝匿名访问。');
  const routes = Array.isArray(beat?.routes) ? beat.routes : [];
  const missing = ['client.js', 'status.json', 'seen', 'action', 'quotas.json', 'wallpaper']
    .filter(name => !routes.includes('/dsh-up-t/' + name));
  check('host-new', '宿主注册桌面插件路由', online && !missing.length,
    missing.length ? '缺少 ' + missing.join(', ') : `心跳记录了 ${routes.length} 条路由`,
    '检查 dsh-up-t 的加载状态与版本。');
  const required = ['dshmarket', 'dsh-better-sidebar', 'billion-context', 'dsh-up-t', 'dsh-whale-splash', 'dsh-evaluator'];
  const absent = required.filter(name => !bundles.includes(name));
  check('desktop-bundles', '桌面插件登记', !absent.length,
    absent.length ? '缺少 ' + absent.join(', ') : '市场、侧栏、压缩、额度、开场、评估均已登记',
    '检查 desktop 的 package.json 并运行 precheck。');
  const sources = beat?.client?.sources;
  const seen = ['bundle', 'capsule'].filter(key => current(sources?.[key]));
  check('renderer', '本次启动的渲染层握手', online && seen.length === 2,
    seen.join(' + ') || '没有本次握手记录', '等待主窗口加载，检查客户端插件及注入脚本。');
  check('desktop-adapter', '桌面对话路由与压缩', online && !!beat?.desktopAdapter && beat.compactionActive === true,
    `适配器 ${beat?.desktopAdapter ?? '未挂载'}，长上下文压缩${beat?.compactionActive ? '已接管' : '未接管'}`,
    '核对内置适配器版本与 billion-context 的状态。');
  const q = beat?.quotaCheck;
  const delivered = online && current(q?.at) && q.ok && q.providers > 0 && q.errors === 0;
  check('desktop-quotas', '本次启动的所有者额度请求', delivered,
    current(q?.at) && q.ok ? `${q.providers} 个接口，${q.errors} 个查询异常，${q.at}` : '未检测到本次成功请求',
    '打开额度面板并刷新。未提供额度查询的接口不会被计作余额为零。');
}

function addArchiveChecks(items, P, r, hash, staged) {
  // ── L3：安装包层 ──────────────────────────────────────────────
  items.push(declItem(r, {
    file: 'T1-whale-splash.yml', name: 'T1 旧动画手动回放与挂件接口', layer: 'L3',
    fixMissing: '仅旧动画回放与桌面挂件需要安装包补丁。主窗口开场由 dsh-whale-splash 插件提供。',
  }));

  // 「安装包被动过没有」是所有 L3 改动的前提：它没变，下面任何 L3 项都不可能生效。
  if (r.pristine === true) {
    items.push(item('asar-modified', 'app.asar 已被改造', 'fail',
      `app.asar 仍是未改造的原版（与 app.asar.whale-backup 逐字节相同）`,
      '任何 L3 改动都没生效。先在 Harness 完全退出后运行 install-whale.cmd，再重启。'));
  } else if (r.pristine === false) {
    // 「原版备份」这一栏必须引用备份自己的字节数。落盘后 `baseline write` 会把基线刷成
    // 改造后的状态，基线里的 asarBytes 就成了「改造后的包」—— 拿它标「原版」会把
    // 121,348,951 B 的备份说成 121,421,984 B。
    let backupBytes = null;
    try { backupBytes = statSync(P.asarBackup).size; } catch { /* 备份不在场就如实打 '?' */ }
    items.push(item('asar-modified', 'app.asar 已被改造', 'pass',
      `与原版备份不同（安装包 ${r.current.asarBytes} B；原版备份 ${backupBytes ?? '?'} B）`));
  } else {
    items.push(item('asar-modified', 'app.asar 已被改造', 'skip',
      hash ? '无法判断（缺少原版备份 app.asar.whale-backup）' : '无法判断（--no-hash 跳过了逐字节比对）',
      hash ? null : '去掉 --no-hash 再跑一次可以逐字节确认。'));
  }

  // ── 你验的这一份，是不是你构建的那一份 ────────────────────────
  // accept 问的是「改完重启之后到底成没成」。如果磁盘上还有一份**比在用的更新**的暂存包，
  // 那这次重启装的就不是你最后构建的那一份 —— 上面那些 L3 项全绿也没用，它们判的是
  // 「声明有没有落」，不是「落的是不是最新的」。这一条与 doctor / upgrade 的取向**刻意不同**：
  // 那两处把 `pending` 当 info（它是常态，落盘要等人退出 Harness），这里是验收，有未落盘的
  // 产物就意味着「验收对象不对」，所以它是 fail。真落盘会把暂存包移走（`install.mjs` 用
  // rename，退回原地复制时也会删），所以落过盘之后这一项不会一直红。
  const sf = staged ?? stagedFacts(P);
  if (sf.status === 'pending') {
    items.push(item('staged-fresh', '这次验收的是最新构建', 'fail',
      `暂存包比在用安装包新（大 ${sf.deltaBytes} 字节）：上面那些项判的是「声明有没有落」，判不了「落的是不是最新的一份」`,
      '完全退出 Harness（托盘 → Quit）→ node vendor/whale/install.mjs --yes（或双击 install-whale.cmd）→ 重启。落盘会把暂存包移走，这一项就不再出现。'));
  } else if (sf.status === 'behind') {
    items.push(item('staged-fresh', '这次验收的是最新构建', 'pass',
      '暂存包比在用的旧 ⇒ 没有「构建了但没落盘」的东西（但那份旧暂存包别拿去落盘，先重新构建）'));
  } else if (sf.status === 'same-size') {
    items.push(item('staged-fresh', '这次验收的是最新构建', 'pass',
      '暂存包与在用安装包大小相同（大小相同不等于逐字节相同；时间戳分不出谁更新时才落到这一态）'));
  } else if (sf.status === 'differs') {
    items.push(item('staged-fresh', '这次验收的是最新构建', 'skip',
      `暂存包与在用安装包大小不同，但没拿到可比的时间戳，判不出谁更新：${sf.why}`,
      '跑 node src/cli.mjs doctor 看「暂存包」那一条，它会给出同样的事实。'));
  } else {
    items.push(item('staged-fresh', '这次验收的是最新构建', 'skip',
      sf.why ?? '没拿到暂存产物的信息',
      null));
  }
}

async function addWebChecks(items, url, probeUrl, timeoutMs, beat) {
  // ── 运行中的宿主：路由活着没有（这是「重启生效了没有」的直接证据）──
  const status = await probe(url, '/dsh-up-t/status.json', { timeoutMs });
  if (!status.ok) {
    items.push(item('host-up', '宿主在跑且插件路由活着', 'fail',
      `连不上 ${url}（${status.error}）—— 这个地址来自${probeUrl.source}`,
      // 地址是猜来的还是宿主自己报的，修法完全不同，所以分开说。
      probeUrl.source === '默认值'
        ? '心跳里没有 server.origin（宿主是还没记监听事实的旧版），所以这里用的是写死的默认端口 —— 端口为 0 时由 OS 分配，每次启动都不同。重启一次让新版插件写上 origin，或手动 --url 指定。'
        : probeUrl.source === '心跳 server.origin'
          ? '地址是宿主自己报的，所以八成是心跳过期了（上一个已退出的进程留下的）。确认 Harness 在跑；在跑就看 doctor 的「运行时」段，心跳的 pid 是不是当前进程。'
          : 'Harness 没在跑，或者你指定的地址/端口不对。启动 Harness 后重跑；不确定端口就把 --url / DSH_WEB_URL 去掉，让它从心跳里读。'));
  } else if (status.status === 200 && status.json?.plugin?.name === 'dsh-up-t') {
    items.push(item('host-up', '宿主在跑且插件路由活着', 'pass',
      `GET /dsh-up-t/status.json → 200（插件 ${status.json.plugin.name} ${status.json.plugin.version}）`));
  } else {
    items.push(item('host-up', '宿主在跑且插件路由活着', 'fail',
      `GET /dsh-up-t/status.json → ${status.status}`,
      '插件没被这个 profile 加载，或路由被别的东西占了。去看 profile 的 dsh.profile.bundles 有没有 dsh-up-t。'));
  }

  const action = await probe(url, '/dsh-up-t/action', { timeoutMs });
  if (!action.ok) {
    items.push(item('host-new', '宿主半侧是新版（重启已生效）', 'skip',
      `探不到（${action.error}）`, null));
  } else if (action.status === 200 && Array.isArray(action.json?.actions)) {
    items.push(item('host-new', '宿主半侧是新版（重启已生效）', 'pass',
      `操作通道在线，${action.json.actions.length} 个操作：${action.json.actions.join(', ')}`));
  } else if (action.status === 404) {
    items.push(item('host-new', '宿主半侧是新版（重启已生效）', 'fail',
      'GET /dsh-up-t/action → 404：运行中的宿主是**旧代码**（这个路由是后来才加的）',
      '完全退出 Harness 再启动一次。宿主半侧的改动不重启不会生效，而且不报错。'));
  } else {
    items.push(item('host-new', '宿主半侧是新版（重启已生效）', 'fail',
      `GET /dsh-up-t/action → ${action.status}`, '这一条本该答 200 加一个 actions 列表。'));
  }

  // ── 渲染层：脚本到底跑起来没有（这是最后一个静默区）────────────
  const seen = await probe(url, '/dsh-up-t/seen', { timeoutMs });
  if (!seen.ok || seen.status !== 200) {
    items.push(item('renderer', '渲染层已握手', 'skip',
      seen.ok ? `GET /dsh-up-t/seen → ${seen.status}` : `探不到（${seen.error}）`, null));
  } else {
    const sources = seen.json?.seen?.sources ?? null;
    const via = sources ? Object.keys(sources).sort() : [];
    if (via.includes('bundle') && via.includes('capsule')) {
      items.push(item('renderer', '渲染层已握手', 'pass',
        `两条通道都到了：${via.join(' + ')}`));
    } else if (via.length) {
      const missing = via.includes('bundle') ? 'capsule' : 'bundle';
      items.push(item('renderer', '渲染层已握手', 'fail',
        `只有 ${via.join(' + ')} 到了，缺 ${missing}（${missing === 'bundle' ? '客户端插件' : '左下角胶囊'}没挂上）`,
        missing === 'bundle'
          ? 'ModuleLoader 没加载 lib/client.js：看 Harness 的渲染层控制台有没有报错。'
          : '注入行没被收集（宿主启动时一次性收集，装晚了就得重启）。'));
    } else if (seen.json?.seen) {
      items.push(item('renderer', '渲染层已握手', 'pass',
        `渲染层握手过（${JSON.stringify(seen.json.seen.sources ?? {})}）`));
    } else {
      items.push(item('renderer', '渲染层已握手', 'fail',
        '渲染层一次都没握手：注入行没被收集，或客户端脚本在渲染层加载失败 —— 这两种都不报错',
        '重启 Harness，再执行 node src/cli.mjs doctor 查看宿主心跳。'));
    }
  }

  // ── 心跳文件：宿主的自我报告（磁盘真相）──────────────────────
  // （文件在函数开头就读过了 —— 探针地址要用它。）
  if (!beat) {
    items.push(item('heartbeat', '插件写过心跳', 'skip',
      '还没有心跳文件 —— 宿主半侧没加载过这个插件，或者跑的是还没有心跳功能的旧版'));
  } else if (beat.stage === 'ready') {
    items.push(item('heartbeat', '插件写过心跳', 'pass',
      `stage=ready（${(beat.routes ?? []).length} 条路由）pid=${beat.pid}`));
  } else if (beat.stage === 'apply') {
    items.push(item('heartbeat', '插件写过心跳', 'fail',
      `只走到 stage=apply：webServer 依赖没就绪 ⇒ 路由一条都没注册，胶囊脚本与握手路由均不可用`,
      '这是最安静的坏法。看 doctor 的「运行时」段，那里会报同一条。'));
  } else {
    items.push(item('heartbeat', '插件写过心跳', 'skip',
      `心跳没有 stage 字段（旧版本写的）：${JSON.stringify(Object.keys(beat))}`));
  }
}

/**
 * 验收清单。全部只读；`hash: false` 时逐字节结论退化为「无法判断」（并如实标 SKIP）。
 */
export async function runAccept({ scope = 'all', hash = true, url = null, env = process.env.DSH_WEB_URL || null, timeoutMs = 4000, clientBundle = null, staged = null, beat: beatIn = undefined } = {}) {
  if (!['desktop', 'all'].includes(scope)) throw new Error('验收范围只支持 desktop 或 all');
  const P = resolvePaths();
  const r = await runUpgradeCheck({ hash });
  const items = [];

  // 心跳要在探针之前读：它记着宿主这次在哪听，而那正是探针地址的兜底来源。
  // 调用方可以直接传 `beat`（测试用）；传 `null` 表示「就当没有心跳」。
  let beat = beatIn;
  if (beat === undefined) {
    beat = null;
    try { beat = JSON.parse(readFileSync(P.pluginHeartbeat, 'utf8')); } catch { /* 还没落过 */ }
  }
  const probeUrl = resolveProbeUrl({ url, env, beat });
  url = probeUrl.url;
  if (scope === 'all') addArchiveChecks(items, P, r, hash, staged);

  // ── L0：profile 层（升级幸存）──────────────────────────────────
  items.push(declItem(r, {
    file: 'T2-agent-team-members.yml', name: 'T2 Agent Teams 任务配置', layer: 'L0',
    fixMissing: '用 patches/T2-agent-team-members.yml 核对当前版本的 agent-team 配置。',
  }));
  items.push(declItem(r, {
    file: 'T2-product-analytics-off.yml', name: 'T2 产品埋点已关闭', layer: 'L0',
    fixMissing: '把 patches/T2-product-analytics-off.yml 的条目追加到 profile 的 cordis.patch.yml（见该文件顶部说明）。',
  }));
  items.push(declItem(r, {
    file: 'T2-enable-ralph.yml', name: 'T2 ralph 工具已开启', layer: 'L0',
    fixMissing: '检查 Ralph bundle 和 tool-ralph 开关，见 patches/T2-enable-ralph.yml。',
  }));
  items.push(declItem(r, {
    file: 'T3-session-search.yml', name: 'T3 会话全文搜索已开启', layer: 'L0',
    fixMissing: "在 profile 的 cordis.patch.yml 里把 session-query-sqlite 指向 dshHomePath('session-search.sqlite')。",
  }));
  items.push(declItem(r, {
    file: 'T3-session-title.yml', name: 'T3 会话标题更长更可读', layer: 'L0',
    fixMissing: '在 profile 的 cordis.patch.yml 里覆盖 session-title-llm 的 config（五个字段要写全，config 是整体替换）。',
  }));

  if (scope === 'desktop') await addDesktopChecks(items, P, beat, url, timeoutMs, r.current.bundles);
  else await addWebChecks(items, url, probeUrl, timeoutMs, beat);

  // /dsh-up-t/client.js 提供胶囊和余额，ModuleLoader 另行读取 lib/client.js。
  const bundleLabel = '客户端保留握手，已移除管理页和桌面挂件开关';
  const installedClient = path.join(P.profileDir, 'node_modules', 'dsh-up-t', 'lib', 'client.js');
  const sourceClient = path.join(P.projectRoot, 'plugins', 'dsh-up-t', 'lib', 'client.js');
  const candidates = clientBundle ? [clientBundle] : scope === 'desktop' ? [installedClient] : [installedClient, sourceClient];
  let bundleFile = null;
  let bundleText = null;
  for (const f of candidates) {
    try { bundleText = readFileSync(f, 'utf8'); bundleFile = f; break; } catch { /* 试下一个 */ }
  }
  if (bundleText === null) {
    items.push(item('client-bundle', bundleLabel, scope === 'desktop' ? 'fail' : 'skip',
      `读不到 lib/client.js（试过 ${candidates.join('、')}）`,
      '检查当前 profile 中 dsh-up-t 的挂载位置。'));
  } else {
    const problems = [];
    for (const marker of ['settings.section', 'settings.general.item', 'whale-charm']) {
      if (bundleText.includes(marker)) problems.push(`仍含 ${marker}`);
    }
    for (const marker of ['__ModuleLoader__', '/dsh-up-t/seen']) {
      if (!bundleText.includes(marker)) problems.push(`缺少 ${marker}`);
    }
    items.push(item('client-bundle', bundleLabel, problems.length ? 'fail' : 'pass',
      [bundleFile, ...problems].join('，'),
      problems.length ? '核对 plugins/dsh-up-t/lib/client.js 及实际挂载的版本，更新后硬刷新客户端。' : null));
  }

  // ── 体检：整体不变量 ─────────────────────────────────────────
  const doc = await runDoctor({ hash: false });
  if (doc.summary.error === 0) {
    items.push(item('doctor', '体检没有错误', 'pass',
      `${doc.checks.length} 项检查，0 错误 / ${doc.summary.warn} 警告`));
  } else {
    const bad = doc.checks.filter((c) => c.level === 'error' && !c.ok).slice(0, 3);
    items.push(item('doctor', '体检没有错误', 'fail',
      bad.map((c) => `${c.id}：${c.detail ?? ''}`).join('\n'),
      '跑 `node src/cli.mjs doctor` 看完整报告。'));
  }

  // ── 只能靠人眼的几项（不计入退出码）──────────────────────────
  items.push(item('manual-splash', '检查主窗口深空开场', 'manual',
    '在额度与外观的外观页播放预览，确认画布退出后侧栏可操作。'));
  items.push(item('manual-capsule', '等一下：左下角胶囊能拖', 'manual',
    '按住左下角胶囊拖一下（位置存在 localStorage，右键可隐藏）。'));
  items.push(item('manual-settings', '检查设置与侧栏', 'manual',
    '设置中不应出现 deepseek-up-T 页面和桌面鲸鱼开关，侧栏菜单应无遮挡。'));
  items.push(item('manual-search', '等一下：会话全文搜索真的能搜到历史正文', 'manual',
    '搜一个只出现在历史正文里的词（例如 resolveBundleDir），看有没有命中。'));
  items.push(item('manual-ralph', '等一下：工具目录里有 ralph', 'manual',
    '在会话里问一下可用工具，或看工具目录里有没有 ralph（长任务用全新子 agent 接力）。'));
  items.push(item('manual-titles', '等一下：会话标题更长、更能区分', 'manual',
    '开一个新会话说一句长话，看标题是不是比原来更容易区分。'));

  const summary = { pass: 0, fail: 0, skip: 0, manual: 0 };
  for (const it of items) summary[it.status] += 1;
  return {
    scope,
    ok: summary.fail === 0,
    url,
    // 「这个地址是哪来的」必须跟着结论一起走：同一个 FAIL，地址是猜的还是宿主自己报的，
    // 修法完全不同。--json 的消费方也要看得到。
    urlSource: probeUrl.source,
    profile: r.current.profile,
    installDir: r.current.installDir,
    pluginHeartbeat: P.pluginHeartbeat,
    items,
    summary,
  };
}

const MARK = { pass: 'OK  ', fail: 'FAIL', skip: 'SKIP', manual: '??  ' };

/** 按显示宽度补空格：中文按 2 格算，否则列会歪。 */
function padLabel(s, n) {
  const w = [...String(s)].reduce((acc, ch) => acc + (ch.charCodeAt(0) > 0x2e80 ? 2 : 1), 0);
  return String(s) + ' '.repeat(Math.max(0, n - w));
}

export function printAccept(r) {
  const out = [];
  out.push(`deepseek-up-T · 重启后验收   profile=${r.profile}`);
  if (r.scope === 'desktop') out.push('  范围      桌面插件与配置，不含旧版安装包回放和挂件');
  out.push(`  安装目录  ${r.installDir}`);
  out.push(`  探针      ${r.url}（来自${r.urlSource ?? '默认值'}${r.urlSource === '心跳 server.origin' ? '' : '；--url / DSH_WEB_URL 可覆盖'}）`);
  out.push('');
  out.push('── 自动判定 ──');
  const auto = r.items.filter((i) => i.status !== 'manual');
  for (const it of auto) {
    out.push(`  ${MARK[it.status]} ${padLabel(it.name, 32)} ${(it.detail ?? '').split('\n')[0]}`);
    for (const line of (it.detail ?? '').split('\n').slice(1)) out.push(`       ${line}`);
    if (it.status !== 'pass' && it.fix) out.push(`       ↳ ${it.fix}`);
  }
  out.push('');
  out.push('── 这几项只能靠你的眼睛（不计入退出码）──');
  for (const it of r.items.filter((i) => i.status === 'manual')) {
    out.push(`  ??   ${padLabel(it.name.replace(/^等一下：/, ''), 34)} ${it.detail ?? ''}`);
  }
  out.push('');
  const s = r.summary;
  out.push(`通过 ${s.pass} 项，失败 ${s.fail} 项，无法判断 ${s.skip} 项，需要人看 ${s.manual} 项。`);
  out.push(s.fail
    ? '有失败项。上面每一条失败都带一句修法；「无法判断」不是失败，是这次没拿到证据。'
    : (s.skip ? '自动项全过。带 SKIP 的那几项不是通过，是这次没拿到证据 —— 按它给的提示补一次。' : '自动项全过。'));
  return out.join('\n');
}

export { DEFAULT_URL };
