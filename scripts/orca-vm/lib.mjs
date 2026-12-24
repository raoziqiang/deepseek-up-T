import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..');
export const STATE_PATH = path.join(SCRIPT_DIR, 'docker-ssh-state.json');
export const SSH_DIR = path.join(SCRIPT_DIR, '.ssh');
export const SSH_KEY_PATH = path.join(SSH_DIR, 'id_ed25519');
export const SSH_PUB_PATH = `${SSH_KEY_PATH}.pub`;

export function log(msg) {
  process.stderr.write(`[orca-docker-ssh] ${msg}\n`);
}

export function fail(msg, code = 1) {
  log(`ERROR: ${msg}`);
  process.exit(code);
}

export function readState() {
  if (!fs.existsSync(STATE_PATH)) return {};
  try {
    return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
  } catch (err) {
    fail(`Failed to parse state file ${STATE_PATH}: ${err.message}`);
  }
}

export function writeState(patch) {
  const next = { ...readState(), ...patch };
  fs.writeFileSync(STATE_PATH, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  return next;
}

export function resolveSetting(envName, stateKey, fallback = '') {
  const fromEnv = envName ? process.env[envName] : undefined;
  if (fromEnv !== undefined && String(fromEnv).trim() !== '') {
    return String(fromEnv).trim();
  }
  const state = readState();
  const fromState = stateKey ? state[stateKey] : undefined;
  if (fromState !== undefined && String(fromState).trim() !== '') {
    return String(fromState).trim();
  }
  return fallback;
}

export function readStdinJson() {
  let raw = '';
  try {
    raw = fs.readFileSync(0, 'utf8').trim();
  } catch {
    return {};
  }
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch (err) {
    fail(`Failed to parse JSON payload from stdin: ${err.message}`);
  }
}

export function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    encoding: 'utf8',
    windowsHide: true,
    ...opts,
  });
  if (res.error) {
    if (opts.allowFail) return { ok: false, status: -1, stdout: '', stderr: res.error.message };
    fail(`Command failed to start (${cmd} ${args.join(' ')}): ${res.error.message}`);
  }
  const stdout = res.stdout ?? '';
  const stderr = res.stderr ?? '';
  if (res.status !== 0) {
    if (opts.allowFail) {
      return { ok: false, status: res.status ?? 1, stdout, stderr };
    }
    const detail = [stderr.trim(), stdout.trim()].filter(Boolean).join('\n');
    fail(`Command exited ${res.status}: ${cmd} ${args.join(' ')}${detail ? `\n${detail}` : ''}`);
  }
  return { ok: true, status: 0, stdout, stderr };
}

export function sleepMs(ms) {
  const sab = new SharedArrayBuffer(4);
  const ia = new Int32Array(sab);
  Atomics.wait(ia, 0, 0, ms);
}

export function sanitizeSegment(raw, fallback) {
  const cleaned = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || fallback;
}

export function containerNameFor(recipeId, instanceId) {
  const r = sanitizeSegment(recipeId, 'docker-ssh').slice(0, 18);
  const i = sanitizeSegment(instanceId, `${Date.now().toString(36)}`).slice(0, 36);
  return `orca-${r}-${i}`.replace(/-+$/g, '').slice(0, 60);
}

export function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

export function ensureSshKeypair() {
  fs.mkdirSync(SSH_DIR, { recursive: true });
  if (!fs.existsSync(SSH_KEY_PATH) || !fs.existsSync(SSH_PUB_PATH)) {
    if (fs.existsSync(SSH_KEY_PATH)) fs.unlinkSync(SSH_KEY_PATH);
    if (fs.existsSync(SSH_PUB_PATH)) fs.unlinkSync(SSH_PUB_PATH);
    log(`Generating repo-local SSH keypair at ${SSH_KEY_PATH}`);
    run('ssh-keygen', ['-t', 'ed25519', '-N', '', '-C', 'orca-docker-ssh', '-f', SSH_KEY_PATH], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }
  if (process.platform === 'win32') {
    const who = run('whoami', [], { stdio: ['ignore', 'pipe', 'pipe'] }).stdout.trim();
    run('icacls', [SSH_KEY_PATH, '/inheritance:r', '/grant:r', `${who}:(F)`], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } else {
    fs.chmodSync(SSH_DIR, 0o700);
    fs.chmodSync(SSH_KEY_PATH, 0o600);
    fs.chmodSync(SSH_PUB_PATH, 0o644);
  }
  const pubKey = fs.readFileSync(SSH_PUB_PATH, 'utf8').trim();
  if (!pubKey) fail(`Public key file is empty: ${SSH_PUB_PATH}`);
  return { privateKeyPath: SSH_KEY_PATH, publicKeyPath: SSH_PUB_PATH, publicKey: pubKey };
}

export function knownHostsPath() {
  return path.join(os.homedir(), '.ssh', 'known_hosts');
}

export function normalizeHostKey(rawPubKey) {
  const parts = String(rawPubKey || '').trim().split(/\s+/);
  if (parts.length < 2) {
    fail(`Invalid SSH public host key format: ${JSON.stringify(rawPubKey)}`);
  }
  return `${parts[0]} ${parts[1]}`;
}

export function upsertKnownHost(endpoint, hostKeyLine) {
  const normalized = normalizeHostKey(hostKeyLine);
  const khPath = knownHostsPath();
  fs.mkdirSync(path.dirname(khPath), { recursive: true });
  const existing = fs.existsSync(khPath) ? fs.readFileSync(khPath, 'utf8') : '';
  const lines = existing ? existing.split(/\r?\n/) : [];
  const kept = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('#')) {
      kept.push(line);
      continue;
    }
    const match = /^(\S+)(\s+.*)$/.exec(trimmed);
    if (!match) {
      kept.push(line);
      continue;
    }
    const hosts = match[1].split(',');
    if (hosts.includes(endpoint)) {
      const remainingHosts = hosts.filter((h) => h !== endpoint);
      if (remainingHosts.length > 0) {
        kept.push(`${remainingHosts.join(',')}${match[2]}`);
      }
      continue;
    }
    kept.push(line);
  }

  kept.push(`${endpoint} ${normalized}`);
  fs.writeFileSync(khPath, `${kept.join('\n')}\n`, 'utf8');
  return normalized;
}

export function removeKnownHostIfMatching(endpoint, expectedHostKey) {
  if (!endpoint || !expectedHostKey) return false;
  const khPath = knownHostsPath();
  if (!fs.existsSync(khPath)) return false;
  const expected = normalizeHostKey(expectedHostKey);
  const lines = fs.readFileSync(khPath, 'utf8').split(/\r?\n/);
  const kept = [];
  let removed = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('#')) {
      kept.push(line);
      continue;
    }
    const parts = trimmed.split(/\s+/);
    if (parts.length < 3) {
      kept.push(line);
      continue;
    }
    const hosts = parts[0].split(',');
    const lineKey = `${parts[1]} ${parts[2]}`;
    if (hosts.includes(endpoint) && lineKey === expected) {
      removed = true;
      const remainingHosts = hosts.filter((h) => h !== endpoint);
      if (remainingHosts.length > 0) {
        kept.push(`${remainingHosts.join(',')} ${parts.slice(1).join(' ')}`);
      }
      continue;
    }
    kept.push(line);
  }

  if (removed) {
    fs.writeFileSync(khPath, kept.length ? `${kept.join('\n')}\n` : '', 'utf8');
  }
  return removed;
}

export function getPublishedSshPort(containerRef) {
  const res = run('docker', ['port', containerRef, '22/tcp'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const line = res.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  const match = /:(\d+)$/.exec(line || '');
  if (!match) {
    fail(`Could not parse published SSH port from "docker port ${containerRef} 22/tcp": ${res.stdout}`);
  }
  return Number(match[1]);
}

export function waitForContainerSshReady(containerRef, sshUser, keyPath, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let hostKey = '';
  let port = 0;

  while (Date.now() < deadline) {
    const state = run('docker', ['inspect', '--format', '{{.State.Running}}', containerRef], {
      allowFail: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (!state.ok || state.stdout.trim() !== 'true') {
      const logs = run('docker', ['logs', containerRef], {
        allowFail: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      fail(
        `Container ${containerRef} is not running.\n--- docker logs ---\n${logs.stdout}${logs.stderr}`,
      );
    }

    const keyRes = run('docker', ['exec', containerRef, 'cat', '/etc/ssh/ssh_host_ed25519_key.pub'], {
      allowFail: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (keyRes.ok && keyRes.stdout.trim()) {
      port = getPublishedSshPort(containerRef);
      const endpoint = `[127.0.0.1]:${port}`;
      hostKey = upsertKnownHost(endpoint, keyRes.stdout.trim());

      const probe = run(
        'ssh',
        [
          '-i',
          keyPath,
          '-p',
          String(port),
          '-o',
          'BatchMode=yes',
          '-o',
          'IdentitiesOnly=yes',
          '-o',
          'StrictHostKeyChecking=yes',
          '-o',
          'ConnectTimeout=5',
          `${sshUser}@127.0.0.1`,
          'true',
        ],
        { allowFail: true, stdio: ['ignore', 'pipe', 'pipe'] },
      );
      if (probe.ok) {
        return { port, hostKey, endpoint };
      }
    }
    sleepMs(400);
  }

  const logs = run('docker', ['logs', containerRef], {
    allowFail: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  fail(
    `Timed out waiting for SSH on container ${containerRef}.\n--- docker logs ---\n${logs.stdout}${logs.stderr}`,
  );
}

export function resolveGitToken() {
  const fromEnv = (process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '').trim();
  if (fromEnv) return fromEnv;
  const gh = run('gh', ['auth', 'token'], {
    allowFail: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (gh.ok && gh.stdout.trim()) {
    return gh.stdout.trim();
  }
  return '';
}

export function configureContainerGitAuth(containerRef, sshUser) {
  const token = resolveGitToken();
  if (token) {
    const authRes = run(
      'docker',
      [
        'exec',
        '-i',
        '-u',
        sshUser,
        containerRef,
        'bash',
        '-lc',
        'gh auth login --hostname github.com --with-token && gh auth setup-git',
      ],
      {
        input: `${token}\n`,
        allowFail: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    if (!authRes.ok) {
      log(`Warning: gh auth inside container failed (${authRes.stderr.trim() || authRes.stdout.trim()})`);
    }
  } else {
    log('Warning: no GH_TOKEN, GITHUB_TOKEN, or gh auth token found locally; Git push auth inside container may fail.');
  }

  const gitName = run('git', ['config', 'user.name'], {
    allowFail: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).stdout.trim();
  const gitEmail = run('git', ['config', 'user.email'], {
    allowFail: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).stdout.trim();

  const cfgCmds = ['git config --global safe.directory "*"'];
  if (gitName) cfgCmds.push(`git config --global user.name ${shellQuote(gitName)}`);
  if (gitEmail) cfgCmds.push(`git config --global user.email ${shellQuote(gitEmail)}`);

  run('docker', ['exec', '-u', sshUser, containerRef, 'bash', '-lc', cfgCmds.join(' && ')], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export function resolveRepoUrl() {
  const fromSetting = resolveSetting('ORCA_REPO_URL', 'repoUrl', '');
  if (fromSetting) return fromSetting;
  const fromGit = run('git', ['-C', REPO_ROOT, 'remote', 'get-url', 'origin'], {
    allowFail: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).stdout.trim();
  return fromGit || 'https://github.com/raoziqiang/deepseek-up-T.git';
}

export function buildSshRecipeResult({ label, port, sshUser, keyPath, projectRoot, resourceId, containerName, hostKey }) {
  return {
    schemaVersion: 1,
    connection: {
      type: 'ssh',
      projectRoot,
      target: {
        label,
        host: '127.0.0.1',
        port: Number(port),
        username: sshUser,
        identityFile: path.resolve(keyPath),
        identitiesOnly: true,
      },
    },
    userData: {
      provider: 'docker-ssh',
      resourceId,
      containerName,
      publishedPort: Number(port),
      hostKey,
    },
  };
}
