#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {
  REPO_ROOT,
  SCRIPT_DIR,
  log,
  resolveSetting,
  resolveRepoUrl,
  run,
  writeState,
} from './lib.mjs';

const baseImage = resolveSetting('ORCA_DOCKER_BASE_IMAGE', 'baseImage', 'deepseek-up-t-orca-base:latest');
const sshUser = resolveSetting('ORCA_DOCKER_SSH_USER', 'sshUser', 'orca');
const projectRoot = resolveSetting('ORCA_DOCKER_PROJECT_ROOT', 'projectRoot', '/workspace/deepseek-up-T');
const repoUrl = resolveRepoUrl();
const repoRef = resolveSetting('ORCA_REPO_REF', 'repoRef', 'main');
const seedBundlePath = path.join(SCRIPT_DIR, '.seed.bundle');

// Create a temporary local git bundle from origin/<repoRef> (or <repoRef>) so the image build
// does not have to re-download the full packfile over HTTPS.
function prepareSeedBundle() {
  if (fs.existsSync(seedBundlePath)) fs.unlinkSync(seedBundlePath);
  const candidates = [`refs/remotes/origin/${repoRef}`, `refs/heads/${repoRef}`];
  for (const ref of candidates) {
    const check = run('git', ['-C', REPO_ROOT, 'rev-parse', '--verify', ref], {
      allowFail: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (check.ok) {
      log(`Creating temporary local git bundle from ${ref} -> ${seedBundlePath} ...`);
      const commit = check.stdout.trim();
      const refSpec = `refs/orca-seed/${repoRef}`;
      run('git', ['-C', REPO_ROOT, 'update-ref', refSpec, commit], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      try {
        run('git', ['-C', REPO_ROOT, 'bundle', 'create', seedBundlePath, refSpec], {
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } finally {
        run('git', ['-C', REPO_ROOT, 'update-ref', '-d', refSpec], {
          allowFail: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      }
      return true;
    }
  }
  log(`Local ref for ${repoRef} not found; Dockerfile will clone directly from ${repoUrl}.`);
  return false;
}

try {
  prepareSeedBundle();
  log(`Building base Docker image ${baseImage} from ${SCRIPT_DIR}/Dockerfile ...`);

  run(
    'docker',
    [
      'build',
      '-f',
      `${SCRIPT_DIR}/Dockerfile`,
      '--build-arg',
      `SSH_USER=${sshUser}`,
      '--build-arg',
      `PROJECT_ROOT=${projectRoot}`,
      '--build-arg',
      `REPO_URL=${repoUrl}`,
      '--build-arg',
      `REPO_REF=${repoRef}`,
      '-t',
      baseImage,
      SCRIPT_DIR,
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  );
} finally {
  if (fs.existsSync(seedBundlePath)) {
    fs.unlinkSync(seedBundlePath);
  }
}

const imageId = run('docker', ['image', 'inspect', '--format', '{{.Id}}', baseImage], {
  stdio: ['ignore', 'pipe', 'pipe'],
}).stdout.trim();

const nextState = writeState({
  baseImage,
  baseImageId: imageId,
  sshUser,
  projectRoot,
  repoUrl,
  repoRef,
});

log(`Base image ready: ${baseImage} (${imageId})`);
process.stdout.write(`${JSON.stringify(nextState)}\n`);
