#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline/promises');
const { spawnSync } = require('node:child_process');
const { stdin: input, stdout: output } = require('node:process');

const ROOT_DIR = __dirname;
const CONFIG_PATH = path.join(ROOT_DIR, 'certbot-config.json');
const LETSENCRYPT_DIR = path.join(ROOT_DIR, 'letsencrypt');
const KEYS_DIR = path.join(ROOT_DIR, 'keys');
const KNOWN_HOSTS_FILE = path.join(ROOT_DIR, '.ssh_known_hosts');

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    throw new Error(
      `Config not found at ${CONFIG_PATH}.\nCopy certbot-config.example.json to certbot-config.json and edit it first.`
    );
  }

  const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  if (!cfg.email || !Array.isArray(cfg.domains) || cfg.domains.length === 0) {
    throw new Error('Config must include "email" and a non-empty "domains" array.');
  }
  return cfg;
}

function ensureDirectories() {
  fs.mkdirSync(path.join(LETSENCRYPT_DIR, 'config'), { recursive: true });
  fs.mkdirSync(path.join(LETSENCRYPT_DIR, 'work'), { recursive: true });
  fs.mkdirSync(path.join(LETSENCRYPT_DIR, 'logs'), { recursive: true });
  fs.mkdirSync(KEYS_DIR, { recursive: true });
  if (!fs.existsSync(KNOWN_HOSTS_FILE)) {
    fs.writeFileSync(KNOWN_HOSTS_FILE, '', { mode: 0o600 });
  }
}

async function confirmRun(config) {
  const rl = readline.createInterface({ input, output });
  try {
    console.log('\nCertificate Request Summary');
    console.log('---------------------------');
    console.log(`Email:   ${config.email}`);
    console.log(`Server:  ${config.staging ? "Let's Encrypt STAGING (test)" : "Let's Encrypt PRODUCTION"}`);
    console.log('Domains:');
    for (const d of config.domains) {
      console.log(`  - ${d}`);
    }
    console.log('');

    const answer = (await rl.question('Proceed with requesting this certificate? [y/N]: ')).trim().toLowerCase();
    return answer === 'y' || answer === 'yes';
  } finally {
    rl.close();
  }
}

function findLatestLiveCertDir(liveRoot) {
  if (!fs.existsSync(liveRoot)) return null;

  const dirs = fs
    .readdirSync(liveRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const fullPath = path.join(liveRoot, entry.name);
      const stat = fs.statSync(fullPath);
      return { name: entry.name, fullPath, mtimeMs: stat.mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  return dirs[0]?.fullPath || null;
}

function buildWebrootsLines(config) {
  const webroots = config.ssh?.webroots || {};
  return config.domains
    .map((domain) => {
      const wr = webroots[domain];
      if (!wr) {
        throw new Error(`Missing ssh.webroots entry for domain "${domain}" in certbot-config.json.`);
      }
      return `${domain}=${wr}`;
    })
    .join('\n');
}

async function main() {
  const config = loadConfig();
  ensureDirectories();

  const sshCfg = config.ssh || {};
  if (!sshCfg.host) {
    throw new Error('Missing ssh.host in certbot-config.json.');
  }

  const webrootsLines = buildWebrootsLines(config);

  const proceed = await confirmRun(config);
  if (!proceed) {
    console.log('Cancelled.');
    process.exit(0);
  }

  const authHookHostPath = path.join(ROOT_DIR, 'auth-hook.sh');
  fs.chmodSync(authHookHostPath, 0o755);

  let containerKeyPath = '';
  const extraMounts = [];

  if (sshCfg.identityFile) {
    const resolvedKey = path.resolve(ROOT_DIR, sshCfg.identityFile);
    if (!fs.existsSync(resolvedKey)) {
      throw new Error(`SSH identityFile not found: ${resolvedKey}`);
    }
    const keyBasename = path.basename(resolvedKey);
    const keyDir = path.dirname(resolvedKey);
    extraMounts.push('-v', `${keyDir}:/ssh-keys:ro`);
    containerKeyPath = `/ssh-keys/${keyBasename}`;
  }

  const dockerArgs = [
    'run',
    '--rm',
    '-it',
    '-e', 'HOME=/tmp',
    '-e', `SSH_HOST=${sshCfg.host}`,
    '-e', `SSH_PORT=${sshCfg.port || 22}`,
    '-e', `SSH_USER=${sshCfg.user || ''}`,
    '-e', `SSH_STRICT_HOST_KEY_CHECKING=${sshCfg.strictHostKeyChecking || 'accept-new'}`,
    '-e', `CONTAINER_SSH_KEY=${containerKeyPath}`,
    '-e', `WEBROOTS_LINES=${webrootsLines}`,
    '-v', `${path.join(LETSENCRYPT_DIR, 'config')}:/etc/letsencrypt`,
    '-v', `${path.join(LETSENCRYPT_DIR, 'work')}:/var/lib/letsencrypt`,
    '-v', `${path.join(LETSENCRYPT_DIR, 'logs')}:/var/log/letsencrypt`,
    '-v', `${authHookHostPath}:/app/auth-hook.sh:ro`,
    '-v', `${KNOWN_HOSTS_FILE}:/tmp/known_hosts`,
    ...extraMounts,
    'local/certbot-ssh:latest',
    'certonly',
    '--noninteractive',
    '--agree-tos',
    '--no-eff-email',
    '--email', config.email,
    '--manual',
    '--preferred-challenges', 'http',
    '--manual-auth-hook', '/app/auth-hook.sh',
    ...(config.staging ? ['--staging'] : ['--force-renewal']),
    '-d', config.domains.join(','),
  ];

  console.log('\nRunning certbot/certbot:latest via Docker...\n');
  const res = spawnSync('docker', dockerArgs, { stdio: 'inherit' });

  if (res.error) {
    console.error('Failed to start Docker:', res.error.message);
    process.exit(1);
  }

  if (res.status !== 0) {
    console.error(`\nCertbot exited with code ${res.status}. Check ./letsencrypt/logs/letsencrypt.log`);
    process.exit(res.status);
  }

  const liveRoot = path.join(LETSENCRYPT_DIR, 'config', 'live');
  const latestDir = findLatestLiveCertDir(liveRoot);

  console.log('\nCertificate issuance complete!');
  if (!latestDir) {
    console.log(`Look in ${liveRoot} for your generated certificate files.`);
    return;
  }

  const fullchainPath = path.join(latestDir, 'fullchain.pem');
  const privkeyPath = path.join(latestDir, 'privkey.pem');

  console.log(`Directory:  ${latestDir}`);
  console.log(`Fullchain:  ${fullchainPath}`);
  console.log(`PrivateKey: ${privkeyPath}`);

  if (fs.existsSync(fullchainPath)) {
    console.log('\n--- FULLCHAIN (Certificate) ---');
    console.log(fs.readFileSync(fullchainPath, 'utf8').trim());
  }

  if (fs.existsSync(privkeyPath)) {
    console.log('\n--- PRIVKEY (Private Key) ---');
    console.log(fs.readFileSync(privkeyPath, 'utf8').trim());
  }
}

main().catch((err) => {
  console.error('Error:', err.message);
  process.exit(1);
});