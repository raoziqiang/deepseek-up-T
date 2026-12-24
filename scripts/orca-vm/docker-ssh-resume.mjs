#!/usr/bin/env node
import {
  buildSshRecipeResult,
  configureContainerGitAuth,
  containerNameFor,
  ensureSshKeypair,
  fail,
  log,
  readStdinJson,
  removeKnownHostIfMatching,
  resolveSetting,
  run,
  waitForContainerSshReady,
} from './lib.mjs';

const payload = readStdinJson();
const prevResult = payload.recipeResult || {};
const userData = prevResult.userData || {};
const instanceId = payload.instanceId || process.env.ORCA_VM_INSTANCE_ID || '';
const recipeId = payload.recipeId || process.env.ORCA_RECIPE_ID || 'docker-ssh';

let resourceId = userData.resourceId || '';
if (!resourceId && instanceId) {
  const byLabel = run(
    'docker',
    ['ps', '-aq', '--filter', `label=orca.instance=${instanceId}`],
    { allowFail: true, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  resourceId = byLabel.stdout.trim().split(/\r?\n/)[0] || containerNameFor(recipeId, instanceId);
}

if (!resourceId) {
  fail('No resourceId or instanceId provided in resume lifecycle payload.');
}

const sshUser =
  prevResult.connection?.target?.username ||
  resolveSetting('ORCA_DOCKER_SSH_USER', 'sshUser', 'orca');
const projectRoot =
  prevResult.connection?.projectRoot ||
  resolveSetting('ORCA_DOCKER_PROJECT_ROOT', 'projectRoot', '/workspace/deepseek-up-T');
const containerName =
  userData.containerName ||
  prevResult.connection?.target?.label ||
  containerNameFor(recipeId, instanceId || resourceId.slice(0, 12));

const { privateKeyPath } = ensureSshKeypair();

log(`Starting suspended container ${resourceId}...`);
run('docker', ['start', resourceId], { stdio: ['ignore', 'pipe', 'pipe'] });

const { port, hostKey, endpoint } = waitForContainerSshReady(resourceId, sshUser, privateKeyPath);
log(`Resumed container ${resourceId} ready at ${endpoint}`);

// Clean up the old port entry if Docker assigned a different localhost port on restart.
if (userData.publishedPort && Number(userData.publishedPort) !== Number(port) && userData.hostKey) {
  removeKnownHostIfMatching(`[127.0.0.1]:${userData.publishedPort}`, userData.hostKey);
}

configureContainerGitAuth(resourceId, sshUser);

const result = buildSshRecipeResult({
  label: containerName,
  port,
  sshUser,
  keyPath: privateKeyPath,
  projectRoot,
  resourceId,
  containerName,
  hostKey,
});

process.stdout.write(`${JSON.stringify(result)}\n`);
