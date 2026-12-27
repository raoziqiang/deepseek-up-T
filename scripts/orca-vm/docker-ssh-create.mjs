#!/usr/bin/env node
import {
  buildSshRecipeResult,
  configureContainerGitAuth,
  containerNameFor,
  ensureSshKeypair,
  fail,
  log,
  removeKnownHostIfMatching,
  resolveRepoUrl,
  resolveSetting,
  run,
  shellQuote,
  waitForContainerSshReady,
} from './lib.mjs';

const authImage = resolveSetting('ORCA_DOCKER_AUTH_IMAGE', 'authImage', '');
if (!authImage) {
  fail(
    'No authenticated Docker image configured in scripts/orca-vm/docker-ssh-state.json (authImage is empty). ' +
      'Run scripts/orca-vm/docker-ssh-base-snapshot.cmd and then scripts/orca-vm/docker-ssh-base-auth.cmd first.',
  );
}

const imageCheck = run('docker', ['image', 'inspect', '--format', '{{.Id}}', authImage], {
  allowFail: true,
  stdio: ['ignore', 'pipe', 'pipe'],
});
if (!imageCheck.ok) {
  fail(
    `Authenticated Docker image "${authImage}" was not found locally. ` +
      'Rebuild it with scripts/orca-vm/docker-ssh-base-snapshot.cmd and scripts/orca-vm/docker-ssh-base-auth.cmd.',
  );
}

const sshUser = resolveSetting('ORCA_DOCKER_SSH_USER', 'sshUser', 'orca');
const projectRoot = resolveSetting('ORCA_DOCKER_PROJECT_ROOT', 'projectRoot', '/workspace/deepseek-up-T');
const repoUrl = resolveRepoUrl();
const rawRepoRef = resolveSetting('ORCA_REPO_REF', 'repoRef', 'main');
const fetchRef = rawRepoRef.replace(/^origin\//, '');
const localBranch = fetchRef.replace(/^refs\/heads\//, '');
const recipeId = process.env.ORCA_RECIPE_ID || 'docker-ssh';
const instanceId = process.env.ORCA_VM_INSTANCE_ID || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const containerName = containerNameFor(recipeId, instanceId);

const { privateKeyPath, publicKey } = ensureSshKeypair();

// Make create idempotent per ORCA_VM_INSTANCE_ID by removing any leftover container with the same name.
const existing = run('docker', ['inspect', '--format', '{{.Id}}', containerName], {
  allowFail: true,
  stdio: ['ignore', 'pipe', 'pipe'],
});
if (existing.ok && existing.stdout.trim()) {
  log(`Removing stale container ${containerName} from an earlier attempt...`);
  run('docker', ['rm', '-f', containerName], { allowFail: true, stdio: ['ignore', 'pipe', 'pipe'] });
}

let containerId = '';
let recordedEndpoint = '';
let recordedHostKey = '';

function cleanupOnError() {
  if (recordedEndpoint && recordedHostKey) {
    removeKnownHostIfMatching(recordedEndpoint, recordedHostKey);
  }
  if (containerId || containerName) {
    run('docker', ['rm', '-f', containerId || containerName], {
      allowFail: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }
}

try {
  log(`Starting container ${containerName} from ${authImage}...`);
  const runRes = run(
    'docker',
    [
      'run',
      '-d',
      '--name',
      containerName,
      '--label',
      'orca.managed=true',
      '--label',
      `orca.recipe=${recipeId}`,
      '--label',
      `orca.instance=${instanceId}`,
      '-p',
      '127.0.0.1::22',
      '-e',
      `ORCA_SSH_USER=${sshUser}`,
      '-e',
      `ORCA_SSH_PUBLIC_KEY=${publicKey}`,
      authImage,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  containerId = runRes.stdout.trim();

  const { port, hostKey, endpoint } = waitForContainerSshReady(containerId, sshUser, privateKeyPath);
  recordedEndpoint = endpoint;
  recordedHostKey = hostKey;
  log(`SSH ready at ${endpoint} (${containerName})`);

  configureContainerGitAuth(containerId, sshUser);

  const remoteSyncScript = [
    'set -euo pipefail',
    'export GIT_TERMINAL_PROMPT=0',
    `if [ ! -d ${shellQuote(`${projectRoot}/.git`)} ]; then`,
    `  git clone ${shellQuote(repoUrl)} ${shellQuote(projectRoot)}`,
    'fi',
    `cd ${shellQuote(projectRoot)}`,
    `git remote set-url origin ${shellQuote(repoUrl)}`,
    `git fetch origin ${shellQuote(fetchRef)}`,
    `git checkout -B ${shellQuote(localBranch)} FETCH_HEAD`,
  ].join('\n');

  log(`Syncing ${repoUrl} (${fetchRef}) into ${projectRoot} over SSH...`);
  run(
    'ssh',
    [
      '-i',
      privateKeyPath,
      '-p',
      String(port),
      '-o',
      'BatchMode=yes',
      '-o',
      'IdentitiesOnly=yes',
      '-o',
      'StrictHostKeyChecking=yes',
      '-o',
      'ConnectTimeout=10',
      `${sshUser}@127.0.0.1`,
      `bash -lc ${shellQuote(remoteSyncScript)}`,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );

  const result = buildSshRecipeResult({
    label: containerName,
    port,
    sshUser,
    keyPath: privateKeyPath,
    projectRoot,
    resourceId: containerId,
    containerName,
    hostKey,
  });

  process.stdout.write(`${JSON.stringify(result)}\n`);
} catch (err) {
  cleanupOnError();
  throw err;
}
