// deepseek-up-T :: 升级检测
//
// 解决的问题：Harness 升级会整体替换 `resources/app.asar`，L3 改动（patches/*.yml）
// 随之消失。如果不检测，表现是「昨天还好好的动画今天没了」，而人只会去猜。
//
// 这里把「升级发生了没有、哪些声明需要重打、重打前还有什么要修」全部算出来。
//
// 三条判据，从强到弱：
//   1. `app.asar` 的 sha256 与基线不同          ⇒ 安装包被动过（升级或被改造过）
//   2. `app.asar` 与其原版备份 sha256 相同      ⇒ 当前是**未改造的原版**，任何 L3 补丁都没生效
//   3. 声明里 `action: insert` 的条目在归档里   ⇒ 那一条补丁「看起来已应用」
//      （insert 是「归档里本来没有」的条目，它在不在是最好的存在性信号）
//
// 另外还会预检**原版素材是否过期**：`action: patch` 的 `source` 必须与重打基准里那一份
// 逐字节相同，否则构建会失败。基准与 build.mjs 的默认 `--from` 同源：没检测到升级、又有
// 原版备份时是备份（落盘后安装包里躺着的是打过补丁的代码，拿它当基准会天天报假过期）；
// 检测到升级时是现场安装包（素材必须从新归档重新抽取）。与其让人跑构建时才看到失败，
// 不如升级检测里就指出来。

import fs from 'node:fs';
import path from 'node:path';

import {
  resolvePaths, exists, statOrNull, readText, readJson, sha256, human,
} from './paths.mjs';
import { readAsarHeader, listAsarPaths, readAsarEntry } from './asar.mjs';
import { readPatchDecl, unquote } from './patchdecl.mjs';
import { stagedFacts } from './staged.mjs';

const indentOf = (line) => (line.match(/^\s*/) ?? [''])[0].length;

/** L3 声明一定带 `target.archive`；没有它就是 L0（profile 层）声明。 */
function isArchiveDecl(text) {
  return /^\s*archive:\s*\S+/m.test(text);
}

/** 取某一行的下一层内容行（去掉空行与注释、trim）。用于抓 `config:` 块。 */
function collectBlock(lines, keyIdx) {
  const base = indentOf(lines[keyIdx]);
  const out = [];
  for (let i = keyIdx + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    if (indentOf(line) <= base) break;
    out.push(line.trim());
  }
  return out;
}

/**
 * 一行 `- id: X` 的匹配。**行尾的 YAML 注释必须容忍**。
 *
 * 为什么单独拎出来写：旧版是 `/^(\s*)-\s*id:\s*(\S+)\s*$/` —— 要求 id 后面直接到行尾。
 * 现场 `cordis.patch.yml` 里有一行 `- id: agent-default-model # magpie`，于是**整行不被识别**。
 * 后果比「少一条」重得多：这一行既然不算顶层条目，上一条目的 block 就会一直延伸、
 * 把它整段吞进去 —— 于是上一条目解析出来的 `config` 可能是**别人的**，
 * 而 `inspectL0Decl` 正是拿这个 config 去判 drift 的。两种错都不报错。
 *
 * 注释前必须有空白（YAML 的规则）：所以 `- id: foo#bar` 里的 `#` 仍属于 id 本身，
 * 不会被当成注释切掉。
 */
const ENTRY_ID_RE = /^(\s*)-\s*id:\s*(\S+)(?:\s+#.*)?\s*$/;

/**
 * 把真实的 `cordis.patch.yml` 解析成 `id → {name, disabled, config[]}`。
 *
 * 只认**最外层**的 `- id:` 条目。必须这么做：`config` 里也会出现 `- id:`
 * （例如 `permission` 的三档 preset 就是一组带 `id` 的映射），不做缩进过滤会
 * 把 11 个顶层条目解析成 41 个，于是「现场有没有这一条」随时可能假阳性命中。
 */
export function livePatchEntries(text) {
  const lines = (text ?? '').split(/\r?\n/);
  const hits = [];
  for (let i = 0; i < lines.length; i += 1) {
    const m = ENTRY_ID_RE.exec(lines[i]);
    if (m) hits.push({ idx: i, indent: m[1].length, id: m[2] });
  }
  const minIndent = hits.reduce((n, x) => Math.min(n, x.indent), Infinity);
  const tops = hits.filter((h) => h.indent === minIndent);
  const out = new Map();
  for (let k = 0; k < tops.length; k += 1) {
    const h = tops[k];
    const next = tops[k + 1];
    const block = lines.slice(h.idx + 1, next ? next.idx : lines.length);
    const fields = block.filter((line) => indentOf(line) === h.indent + 2).join('\n');
    const nameM = /^ +name:[ \t]*(.+)$/m.exec(fields);
    const disabled = /^ +disabled:[ \t]*(.+)$/m.exec(fields);
    const cfgRel = block.findIndex((l) => /^\s*config:\s*$/.test(l));
    out.set(h.id, {
      id: h.id,
      name: nameM ? unquote(nameM[1]) : null,
      disabled: disabled ? unquote(disabled[1]) : null,
      config: cfgRel >= 0 ? collectBlock(block, cfgRel) : [],
    });
  }
  return out;
}

/**
 * 检查一条 L0（profile 层）声明。
 *
 * L0 改动写在 `$DSH_HOME/profiles/<p>/cordis.patch.yml` 里，**升级时不会被覆盖**，
 * 所以它永远不会出现在「需要重打」的名单里。这里检查的是另一件事：声明文件与
 * 现场那份 patch **是否还一致** —— 不一致说明有人直接改了现场而没回头改声明，
 * 于是声明就不再是「权威描述」了。
 */
export function inspectL0Decl(file, raw, live, bundles = null) {
  const [decl] = livePatchEntries(raw).values();
  const declConfig = decl?.config ?? [];
  const requiredBundle = /^# requires-bundle:[ \t]+(\S+)/m.exec(raw)?.[1];

  const base = {
    layer: 'L0',
    file,
    name: path.basename(file),
    id: decl?.id ?? path.basename(file, '.yml'),
    expect: null,
    entries: [],
    items: [],
    insertCount: 0,
    patchCount: 0,
    replaceCount: 0,
    missingInserts: [],
    staleSources: [],
    declConfig,
    declName: decl?.name ?? null,
  };

  if (!decl) return { ...base, state: 'error', error: '声明里找不到 `- id: <条目>`' };

  const liveEntry = live.get(base.id);
  if (!liveEntry) return { ...base, state: 'absent', liveConfig: null };
  const differences = [];
  if (requiredBundle && bundles && !bundles.includes(requiredBundle)) {
    differences.push(`profile 缺少 bundle ${requiredBundle}`);
  }
  if (decl.name && decl.name !== liveEntry.name) {
    differences.push(`声明包 ${decl.name}，当前包 ${liveEntry.name ?? '未指定'}`);
  }
  if (decl.disabled !== null && decl.disabled !== liveEntry.disabled) {
    differences.push(`声明 disabled=${decl.disabled}，当前值 ${liveEntry.disabled ?? '未指定'}`);
  }
  const same = differences.length === 0 && liveEntry.config.length === declConfig.length
    && liveEntry.config.every((l, i) => l === declConfig[i]);
  return {
    ...base,
    state: same ? 'applied' : 'drift',
    differences,
    liveConfig: liveEntry.config,
    liveName: liveEntry.name,
  };
}

/** 列出 `patches/*.yml` 声明文件（按文件名排序，保证输出稳定）。 */
export function listPatchDecls(P = resolvePaths()) {
  const dir = path.join(P.projectRoot, 'patches');
  if (!exists(dir)) return [];
  return fs.readdirSync(dir)
    .filter((n) => /\.ya?ml$/i.test(n))
    .sort()
    .map((n) => path.join(dir, n));
}

function bytesEqual(a, b) {
  if (a === null || b === null) return false;
  return a.length === b.length && a.equals(b);
}

/** 当前现场事实。`hash: false` 时跳过 121MB 的 sha256。 */
export async function currentFacts({ hash = true } = {}) {
  const P = resolvePaths();
  const pkg = readJson(P.profilePackageJson);
  let asarFiles = null;
  let pathSet = null;
  try {
    const { header } = readAsarHeader(P.asar);
    const paths = listAsarPaths(header);
    asarFiles = paths.length;
    pathSet = new Set(paths);
  } catch {
    // 归档读不了也要能出报告：下面的判据会显示为「无法判断」。
  }
  // 121MB 的 sha256 只算一次，主归档与备份共用。
  // `hash: false` 时**不为了「原版比对」偷偷再算一次**：否则 --no-hash 名不副实，
  // 而且报告里 sha256 显示「?」却给出「逐字节相同」的结论，自相矛盾。
  const asarHash = hash && exists(P.asar) ? await sha256(P.asar) : null;
  let backupsMatch = null;
  if (asarHash && exists(P.asarBackup)) {
    backupsMatch = asarHash === (await sha256(P.asarBackup));
  }
  return {
    home: P.home,
    profile: P.profile,
    installDir: P.installDir,
    dshVersion: readText(P.versionFile)?.trim() ?? null,
    asarBytes: statOrNull(P.asar)?.size ?? null,
    asarHash,
    asarFiles,
    asarPathSet: pathSet,
    backupsMatch,
    bundles: pkg?.dsh?.profile?.bundles ?? [],
    P,
  };
}

/**
 * 检查一条声明的状态。
 *
 * `applied` 只在「所有 insert 条目都在归档里」时给出；一条声明可能只做 replace/patch，
 * 那就没有存在性证据，返回 `unknown` 而不是猜。
 */
export function inspectDecl(decl, {
  pathSet, pristine, asarPath,
  staleAsarPath = asarPath, stalePathSet = pathSet,
}) {
  const all = decl.items ?? [];
  const inserts = all.filter((i) => i.action === 'insert').map((i) => i.path);
  const patches = all.filter((i) => i.action === 'patch');

  const missingInserts = pathSet && inserts.length
    ? inserts.filter((p) => !pathSet.has(p))
    : [];

  let state = 'unknown';
  if (pristine === true) {
    // 归档 == 原版备份 ⇒ 绝对没被改造过，无论 insert 条目在不在。
    state = 'absent';
  } else if (inserts.length && pathSet) {
    if (missingInserts.length === 0) state = 'applied';
    else if (missingInserts.length === inserts.length) state = 'absent';
    else state = 'partial';
  }

  // 原版素材是否还等于重打基准里那一份。不等就意味着构建会被守卫拦下。
  // 基准不一定是「在用的安装包」：落盘之后安装包里躺着的是**打过补丁的**代码，
  // 而重打从原版备份出发（build.mjs 的默认 --from），所以稳态下比的是备份里的条目 ——
  // 否则落盘后的每一天都会报「素材过期」，天天响的假警报会淹没升级时的真警报。
  const staleSources = [];
  if (staleAsarPath && stalePathSet) {
    const refLabel = staleAsarPath === asarPath ? '归档' : '原版备份';
    for (const item of patches) {
      if (!item.source) {
        staleSources.push({ path: item.path, source: null, why: '声明里没有 source' });
        continue;
      }
      if (item.source === 'archive') {
        if (!stalePathSet.has(item.path)) {
          staleSources.push({ path: item.path, source: item.source, why: `${refLabel}里找不到对应条目` });
        }
        continue;
      }
      const src = path.resolve(path.dirname(decl.file), item.source);
      const disk = exists(src) ? fs.readFileSync(src) : null;
      const inArchive = stalePathSet.has(item.path) ? readAsarEntry(staleAsarPath, item.path) : null;
      if (disk === null) {
        staleSources.push({ path: item.path, source: src, why: '磁盘上找不到素材' });
      } else if (inArchive === null) {
        staleSources.push({ path: item.path, source: src, why: `${refLabel}里找不到对应条目` });
      } else if (!bytesEqual(disk, inArchive)) {
        staleSources.push({
          path: item.path,
          source: src,
          why: `素材 ${human(disk.length)} 与${refLabel}里的 ${human(inArchive.length)} 不一致`,
        });
      }
    }
  }

  return {
    layer: 'L3',
    id: decl.id,
    file: decl.file,
    name: decl.file ? path.basename(decl.file) : (decl.id ?? '(未知声明)'),
    expect: decl.expect,
    entries: decl.entries,
    insertCount: inserts.length,
    patchCount: patches.length,
    replaceCount: all.filter((i) => i.action === 'replace').length,
    state,
    missingInserts,
    staleSources,
  };
}

/**
 * 跑一次升级检测。
 * @returns 结构化结果；渲染交给 src/cli.mjs。
 */
export async function runUpgradeCheck({ hash = true } = {}) {
  const P = resolvePaths();
  const baseline = readJson(P.baselineFile);
  const cur = await currentFacts({ hash });

  const changes = {
    version: {
      from: baseline?.dshVersion ?? null,
      to: cur.dshVersion,
      changed: Boolean(baseline) && baseline.dshVersion !== cur.dshVersion,
    },
    asar: (() => {
      const fromBytes = baseline?.facts?.asarBytes ?? null;
      const toBytes = cur.asarBytes;
      const fromHash = baseline?.facts?.asarHash ?? null;
      const toHash = cur.asarHash;
      // 优先逐字节；没有 sha256（--no-hash）时退回按大小比较，并如实标注依据，
      // 免得「大小相同」被读成「内容相同」的证明。
      const basis = fromHash && toHash ? 'hash' : fromBytes !== null && toBytes !== null ? 'size' : null;
      const changed = !baseline || basis === null
        ? null
        : basis === 'hash'
          ? fromHash !== toHash
          : fromBytes !== toBytes;
      return { fromBytes, toBytes, fromHash, toHash, basis, changed };
    })(),
    bundles: {
      from: baseline?.bundles ?? [],
      to: cur.bundles,
      added: cur.bundles.filter((b) => !(baseline?.bundles ?? []).includes(b)),
      removed: (baseline?.bundles ?? []).filter((b) => !cur.bundles.includes(b)),
    },
  };

  // 「素材过期」的对照基准必须与 build.mjs 的默认 --from 同源：没检测到升级、又有原版备份
  // ⇒ 重打从**原版备份**出发。否则落盘后安装包里躺着打过补丁的代码，「素材 vs 安装包」
  // 会天天报过期，假警报淹没了升级时的真警报。检测到升级/安装包被换 ⇒ 基准仍是现场
  // 安装包：素材必须从**新归档**重新抽取，此时备份反而是过期的。
  const archiveChanged = Boolean(changes.version.changed || changes.asar.changed);
  const staleBase = { asarPath: P.asar, pathSet: cur.asarPathSet };
  if (!archiveChanged && exists(P.asarBackup)) {
    try {
      // readAsarHeader 返回 { header, jsonLen, pickleSize } —— listAsarPaths 要的是解构出的 header。
      const { header: backupHeader } = readAsarHeader(P.asarBackup);
      const backupPaths = listAsarPaths(backupHeader);
      if (backupPaths.length) {
        staleBase.pathSet = new Set(backupPaths);
        staleBase.asarPath = P.asarBackup;
      }
    } catch {
      // 备份头读不了就保守退回安装包基准（宁可误报也不漏报）。
    }
  }

  const patches = [];
  const live = livePatchEntries(readText(P.cordisPatch));
  for (const file of listPatchDecls(P)) {
    const raw = readText(file) ?? '';
    if (isArchiveDecl(raw)) {
      try {
        patches.push(inspectDecl(readPatchDecl(file), {
          pathSet: cur.asarPathSet, pristine: cur.backupsMatch, asarPath: P.asar,
          staleAsarPath: staleBase.asarPath, stalePathSet: staleBase.pathSet,
        }));
      } catch (err) {
        patches.push({
          layer: 'L3',
          id: path.basename(file, '.yml'),
          file,
          name: path.basename(file),
          error: err.message,
          state: 'error',
          missingInserts: [],
          staleSources: [],
        });
      }
    } else {
      patches.push(inspectL0Decl(file, raw, live, cur.bundles));
    }
  }

  const l3 = patches.filter((p) => p.layer === 'L3');
  // 「未生效」的 L3 声明。它有两种完全不同的含义，必须分开报：
  //   · 安装包变了 ⇒ 曾经应用过、被升级覆盖了 ⇒ **需要重打**
  //   · 安装包没变 ⇒ 从来没有落盘过 ⇒ 不是重打，是还没做
  // 混在一起会把「没做过的事」说成「做过的被冲掉了」，那种报告会让人白忙一场。
  const notInEffect = l3.filter((p) => p.state === 'absent' || p.state === 'partial').map((p) => p.id);
  // archiveChanged 已在 patches 循环前算好（staleBase 的基准选择要用它）。
  const needsReapply = archiveChanged ? notInEffect : [];
  const neverApplied = archiveChanged ? [] : notInEffect;
  const stale = l3.filter((p) => (p.staleSources ?? []).length > 0).map((p) => p.id);
  const l0Drift = patches.filter((p) => p.layer === 'L0' && p.state !== 'applied').map((p) => p.id);

  let verdict = 'unchanged';
  if (!baseline) verdict = 'no-baseline';
  else if (changes.version.changed) verdict = 'upgraded';
  else if (changes.asar.changed) verdict = 'asar-changed';
  else if (changes.bundles.added.length || changes.bundles.removed.length) verdict = 'profile-changed';
  else if (l0Drift.length) verdict = 'profile-drift';

  return {
    ok: verdict === 'unchanged' && l0Drift.length === 0,
    verdict,
    hasBaseline: Boolean(baseline),
    baselineFile: P.baselineFile,
    baselineCapturedAt: baseline?.capturedAt ?? null,
    // 暂存产物（state/staged/app.asar）的现状。它与「升级有没有发生」是两件独立的事实：
    // 升级检测比的是「在用安装包 vs 基线」，而暂存包根本不在那个比较里 ——
    // 于是「我改的东西构建出来了但还没落盘」曾经在报告里完全不可见。
    staged: stagedFacts(P),
    current: {
      dshVersion: cur.dshVersion,
      asarBytes: cur.asarBytes,
      asarHash: cur.asarHash,
      asarFiles: cur.asarFiles,
      bundles: cur.bundles,
      installDir: cur.installDir,
      home: cur.home,
      profile: cur.profile,
    },
    pristine: cur.backupsMatch,
    changes,
    patches,
    needsReapply,
    neverApplied,
    stale,
    l0Drift,
  };
}

/** 需要落盘的补丁该跑什么（升级后的重打，与「从未落盘」的首装是同一条命令）。 */
export function reapplyPlan(ids) {
  const lines = [
    'node vendor/whale/build.mjs                 # 重新构建到 state/staged/app.asar',
    'node vendor/whale/install.mjs --yes         # 完全退出 Harness 后落盘',
    'node src/cli.mjs baseline write             # 把新基线固化下来',
  ];
  if (ids?.length) lines.unshift(`# 涉及声明：${ids.join(', ')}`);
  return lines;
}
