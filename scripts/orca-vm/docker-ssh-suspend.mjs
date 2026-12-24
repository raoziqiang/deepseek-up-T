#!/usr/bin/env node
import {
  containerNameFor,
  fail,
  log,
  readStdinJson,
  run,
} from './lib.mjs';

const payload = readStdinJson();
const userData = payload.recipeResult?.userData || {};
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
  fail('No resourceId or instanceId provided in suspend lifecycle payload.');
}

log(`Stopping container ${resourceId}...`);
run('docker', ['stop', resourceId], { stdio: ['ignore', 'pipe', 'pipe'] });
log(`Container ${resourceId} suspended.`);
