#!/usr/bin/env node
import {
  fail,
  log,
  resolveSetting,
  run,
  writeState,
} from './lib.mjs';

const args = new Set(process.argv.slice(2));
const mode = args.has('--start') ? 'start' : args.has('--commit') ? 'commit' : 'interactive';

const baseImage = resolveSetting('ORCA_DOCKER_BASE_IMAGE', 'baseImage', 'deepseek-up-t-orca-base:latest');
const authImage = resolveSetting('ORCA_DOCKER_AUTH_IMAGE', 'authImage', 'deepseek-up-t-orca-auth:latest');
const sshUser = resolveSetting('ORCA_DOCKER_SSH_USER', 'sshUser', 'orca');
const authContainer = resolveSetting('ORCA_DOCKER_AUTH_CONTAINER', '', 'deepseek-up-t-orca-auth-setup');

function containerExists(name) {
  const r = run('docker', ['inspect', name], {
    allowFail: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return r.ok;
}

function startAuthContainer() {
  if (containerExists(authContainer)) {
    log(`Removing previous auth container ${authContainer}...`);
    run('docker', ['rm', '-f', authContainer], { stdio: ['ignore', 'pipe', 'pipe'] });
  }
  log(`Starting auth container ${authContainer} from ${baseImage}...`);
  // Keep container alive without starting sshd or generating SSH host keys.
  run(
    'docker',
    ['run', '-d', '--name', authContainer, '--entrypoint', 'sleep', baseImage, 'infinity'],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
}

function verifyAndCommit() {
  if (!containerExists(authContainer)) {
    fail(`Auth container "${authContainer}" does not exist. Run with --start first.`);
  }

  log(`Verifying Codex authentication inside ${authContainer}...`);
  const status = run(
    'docker',
    ['exec', '-u', sshUser, authContainer, 'codex', 'login', 'status'],
    { allowFail: true, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  if (!status.ok) {
    const out = [status.stdout.trim(), status.stderr.trim()].filter(Boolean).join('\n');
    fail(
      `Codex is not authenticated inside ${authContainer} (exit ${status.status}).\n${out}\nRun: docker exec -it -u ${sshUser} ${authContainer} codex login --device-auth`,
    );
  }
  log(`Codex login verified: ${(status.stdout || status.stderr).trim()}`);

  // Strip any host keys, authorized_keys, or Orca runtime data before committing.
  log('Sanitizing container before commit (removing SSH host keys and authorized_keys)...');
  run(
    'docker',
    [
      'exec',
      '-u',
      'root',
      authContainer,
      'bash',
      '-lc',
      `rm -f /etc/ssh/ssh_host_* "/home/${sshUser}/.ssh/authorized_keys" && rm -rf "/home/${sshUser}/.config/orca"`,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );

  log(`Committing ${authContainer} as ${authImage} with sshd entrypoint...`);
  run(
    'docker',
    [
      'commit',
      '--change',
      'ENTRYPOINT ["/usr/local/bin/orca-docker-ssh-entrypoint"]',
      '--change',
      'CMD []',
      authContainer,
      authImage,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );

  const authImageId = run('docker', ['image', 'inspect', '--format', '{{.Id}}', authImage], {
    stdio: ['ignore', 'pipe', 'pipe'],
  }).stdout.trim();
  const baseImageId = run('docker', ['image', 'inspect', '--format', '{{.Id}}', baseImage], {
    allowFail: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).stdout.trim();

  log(`Removing auth container ${authContainer}...`);
  run('docker', ['rm', '-f', authContainer], { stdio: ['ignore', 'pipe', 'pipe'] });

  const nextState = writeState({
    authImage,
    authImageId,
    authSourceImage: baseImage,
    authSourceImageId: baseImageId || undefined,
  });

  process.stdout.write(`${JSON.stringify(nextState)}\n`);
}

if (mode === 'start') {
  startAuthContainer();
  const loginCommand = `docker exec -it -u ${sshUser} ${authContainer} codex login --device-auth`;
  log(`Auth container started. Run this in your terminal:\n  ${loginCommand}`);
  process.stdout.write(
    `${JSON.stringify({ container: authContainer, baseImage, sshUser, loginCommand })}\n`,
  );
} else if (mode === 'commit') {
  verifyAndCommit();
} else {
  startAuthContainer();
  try {
    log('Running interactive Codex device-auth login...');
    run('docker', ['exec', '-it', '-u', sshUser, authContainer, 'codex', 'login', '--device-auth'], {
      stdio: 'inherit',
    });
    verifyAndCommit();
  } catch (err) {
    run('docker', ['rm', '-f', authContainer], { allowFail: true, stdio: ['ignore', 'pipe', 'pipe'] });
    throw err;
  }
}
