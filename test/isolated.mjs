// 在临时工作区演练 44.11.5 的配置迁移、补丁、回滚和整套测试。
// 真实安装目录和 profile 只提供输入。测试中的基线、插件心跳和安装脚本都使用副本。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readAsarEntry } from '../src/asar.mjs';
import { resolvePaths, sha256 } from '../src/paths.mjs';
import { TRACKED_FILES } from '../src/snapshot.mjs';
import { DEFAULT_PLUGINS } from '../vendor/profile/link-plugins.mjs';

const source = resolvePaths();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'up-t-'));
const repo = path.join(root, 'repo');
const home = path.join(root, 'home');
const profile = path.join(home, 'profiles', 'desktop');
const install = path.join(root, 'install');
const archive = path.join(install, 'resources', 'app.asar');
const staged = path.join(repo, 'state', 'staged', 'app.asar');
const env = {
  ...process.env,
  DSH_HOME: home,
  DSH_PROFILE: 'desktop',
  DSH_PROFILE_DIR: profile,
  DSH_UP_T_INSTALL_DIR: install,
  DSH_UP_T_WORKSPACE: root,
  DSH_UP_T_STAGED_DIR: path.dirname(staged),
  DSH_UP_T_ELECTRON: process.env.DSH_UP_T_ELECTRON || path.join(source.installDir, 'DeepSeek Harness.exe'),
};
delete env.DEEPSEEK_API_KEY;
delete env.DSH_WEB_URL;

function run(...argv) {
  execFileSync(process.execPath, argv, { cwd: repo, env, stdio: 'inherit', windowsHide: true });
}

function link(target, destination) {
  const rel = path.relative(root, destination);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('链接超出测试目录');
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.symlinkSync(target, destination, 'junction');
}

function copyProject() {
  fs.mkdirSync(repo);
  for (const name of ['src', 'test', 'vendor', 'patches', 'plugins', 'modules', '.dsh/skills',
    'docs', 'tracks', 'memory', 'README.md', 'package.json', 'up-t.config.yml', 'install-whale.cmd']) {
    fs.cpSync(path.join(source.projectRoot, name), path.join(repo, name), {
      recursive: true,
      filter: (file) => !['node_modules', '.runtime'].includes(path.basename(file)),
    });
  }
  for (const name of ['deepseek-up-t', 'up-t-memory']) {
    const bundle = path.join(repo, '.dsh', 'skills', name);
    link(bundle, path.join(home, 'skills', name));
    link(bundle, path.join(root, '.dsh', 'skills', name));
  }
}

function prepareProfile() {
  fs.mkdirSync(profile, { recursive: true });
  for (const file of TRACKED_FILES) {
    const input = file.pick(source);
    if (file.critical || fs.existsSync(input)) fs.copyFileSync(input, path.join(profile, file.name));
  }
  const node = path.join(home, 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'node', 'bin', 'node.exe');
  fs.mkdirSync(path.dirname(node), { recursive: true });
  fs.copyFileSync(source.bundledNode, node);
  if (fs.existsSync(source.hostModules)) link(source.hostModules, path.join(home, 'profiles', 'node_modules'));

  const pkgFile = path.join(profile, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
  const bundles = pkg.dsh.profile.bundles;
  const patchFile = path.join(profile, 'cordis.patch.yml');
  const patch = fs.readFileSync(patchFile, 'utf8');
  const team = fs.readFileSync(path.join(repo, 'patches', 'T2-agent-team-members.yml'), 'utf8');
  // 仅替换旧版实验包那一行及其缩进块，保留相邻的其它个人配置。
  const oldTeam = /^- id: agent-team[ \t]*\r?\n  name: ["']?@deepseek-ai\/dsh-experimental-agent-team["']?[ \t]*\r?\n(?:[ \t]+[^\n]*(?:\n|$))*/m;
  fs.writeFileSync(patchFile, patch.replace(oldTeam, () => team.trimEnd() + '\n'));
  for (const name of DEFAULT_PLUGINS) {
    link(path.join(repo, 'plugins', name), path.join(profile, 'node_modules', name));
    if (!bundles.includes(name)) bundles.push(name);
  }
  const ralph = '@deepseek-ai/dsh-experimental-ralph-bundle';
  if (/^- id: tool-ralph\s*$/m.test(patch) && !bundles.includes(ralph)) bundles.push(ralph);

  // 在独立的 npm 前缀安装与 dsh 0.3 匹配的插件。peer 由宿主提供。
  const versions = { dshmarket: '1.89.1', 'dsh-better-sidebar': '0.36.0' };
  const packages = path.join(root, 'packages');
  fs.mkdirSync(packages);
  fs.writeFileSync(path.join(packages, 'package.json'), '{"private":true}');
  const deps = Object.keys(versions).filter((name) => bundles.includes(name));
  if (deps.length) {
    assert.ok(process.env.npm_execpath, '请通过 npm run test:isolated 运行');
    run(process.env.npm_execpath, 'install', '--prefix', packages, '--ignore-scripts',
      '--no-audit', '--no-fund', '--legacy-peer-deps', ...deps.map((name) => name + '@' + versions[name]));
  }
  for (const name of bundles) {
    if (DEFAULT_PLUGINS.includes(name)) continue;
    if (deps.includes(name)) pkg.dependencies[name] = versions[name];
    const modules = deps.includes(name) ? path.join(packages, 'node_modules') : source.profileModules;
    const target = path.join(modules, name);
    if (fs.existsSync(target)) link(target, path.join(profile, 'node_modules', name));
  }
  fs.writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + '\n');
}

try {
  copyProject();
  prepareProfile();
  const original = readAsarEntry(source.asar, 'lib/welcome/cyber-splash.js')
    ? source.asarBackup : source.asar;
  assert.ok(fs.existsSync(original), '请提供本版本的原版归档');
  const versionOf = (file) => JSON.parse(readAsarEntry(file, 'package.json')).version;
  assert.equal(versionOf(original), versionOf(source.asar), '原版归档必须与当前 DSH 版本匹配');
  const hash = await sha256(original);
  fs.mkdirSync(path.dirname(archive), { recursive: true });
  fs.copyFileSync(original, archive);
  fs.copyFileSync(source.versionFile, path.join(install, 'version'));
  fs.cpSync(source.asarUnpacked, archive + '.unpacked', { recursive: true });
  assert.equal(await sha256(archive), hash);
  run('src/cli.mjs', 'precheck');
  const composition = fs.readFileSync(path.join(repo, 'state', 'probe-dump.txt'), 'utf8');
  for (const plugin of DEFAULT_PLUGINS) {
    assert.ok(composition.split(/\r?\n/).includes('- id: ' + plugin), '预检缺少插件 ' + plugin);
  }
  run('vendor/whale/build.mjs');
  const rehearsal = path.join(root, 'rehearsal.asar');
  run('vendor/whale/install.mjs', '--yes', '--to', rehearsal);
  assert.equal(await sha256(rehearsal), await sha256(staged));
  fs.renameSync(archive, archive + '.whale-backup');
  fs.renameSync(rehearsal, archive);
  const restored = path.join(root, 'restored.asar');
  run('vendor/whale/install.mjs', '--rollback', '--to', restored);
  assert.equal(await sha256(restored), hash);
  run('src/cli.mjs', 'precheck');
  run('src/cli.mjs', 'doctor');
  run('src/cli.mjs', 'baseline', 'write');
  run('src/cli.mjs', 'upgrade');
  run('test/run.mjs');
  assert.equal(await sha256(original), hash);
} finally {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
