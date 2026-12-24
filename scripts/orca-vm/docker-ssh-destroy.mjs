#!/usr/bin/env node
import {
  containerNameFor,
  fail,
  log,
  normalizeHostKey,
  readStdinJson,
  removeKnownHostIfMatching,
  run,
} from './lib.mjs';

const payload = readStdinJson();
const userData = payload.recipeResult?.userData || {};
const instanceId = payload.instanceId || process.env.ORCA_VM_INSTANCE_ID || '';
const recipeId = payload.recipeId || process.env.ORCA_RECIPE_ID || 'docker-ssh';

let resourceId = userData.resourceId || '';
let foundByFallback = false;

if (!resourceId && instanceId) {
  const byLabel = run(
    'docker',
    ['ps', '-aq', '--filter', `label=orca.instance=${instanceId}`],
    { allowFail: true, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const labelId = byLabel.stdout.trim().split(/\r?\n/).find(Boolean);
  if (labelId) {
    resourceId = labelId;
    foundByFallback = true;
  } else {
    const candidateName = containerNameFor(recipeId, instanceId);
    const byName = run('docker', ['inspect', '--format', '{{.Id}}', candidateName], {
      allowFail: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (byName.ok && byName.stdout.trim()) {
      resourceId = byName.stdout.trim();
      foundByFallback = true;
    }
  }
}

if (!resourceId) {
  fail(
    `Could not locate Docker container to destroy (no recipeResult.userData.resourceId and no container found for instanceId="${instanceId}").`,
  );
}

let publishedPort = userData.publishedPort || payload.recipeResult?.connection?.target?.port || 0;
let hostKey = userData.hostKey || '';

// If hostKey or publishedPort wasn't recorded (e.g. failed create), try reading from container before removal.
const inspectRes = run('docker', ['inspect', '--format', '{{.State.Running}}', resourceId], {
  allowFail: true,
  stdio: ['ignore', 'pipe', 'pipe'],
});
const containerExists = inspectRes.ok;

if (containerExists && inspectRes.stdout.trim() === 'true') {
  if (!publishedPort) {
    const portRes = run('docker', ['port', resourceId, '22/tcp'], {
      allowFail: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const m = /:(\d+)/.exec(portRes.stdout || '');
    if (m) publishedPort = Number(m[1]);
  }
  if (!hostKey) {
    const keyRes = run('docker', ['exec', resourceId, 'cat', '/etc/ssh/ssh_host_ed25519_key.pub'], {
      allowFail: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (keyRes.ok && keyRes.stdout.trim()) {
      hostKey = normalizeHostKey(keyRes.stdout.trim());
    }
  }
}

if (containerExists) {
  log(`Removing container ${resourceId}${foundByFallback ? ' (matched by instanceId)' : ''}...`);
  run('docker', ['rm', '-f', resourceId], { stdio: ['ignore', 'pipe', 'pipe'] });
} else {
  log(`Container ${resourceId} is already absent.`);
}

if (publishedPort && hostKey) {
  const endpoint = `[127.0.0.1]:${publishedPort}`;
  const removed = removeKnownHostIfMatching(endpoint, hostKey);
  if (removed) {
    log(`Removed matching known_hosts entry for ${endpoint}.`);
  }
}
