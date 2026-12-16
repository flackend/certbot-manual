#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const CONFIG_PATH = path.resolve(__dirname, 'certbot-config.json');

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    throw new Error(`Missing config file: ${CONFIG_PATH}`);
  }
  return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
}

function buildSshArgs(sshConfig, remoteCommand) {
  const args = [
    '-p', String(sshConfig.port || 22),
    '-o', 'BatchMode=yes',
    '-o', `StrictHostKeyChecking=${sshConfig.strictHostKeyChecking || 'accept-new'}`,
  ];

  if (sshConfig.knownHostsFile) {
    args.push('-o', `UserKnownHostsFile=${path.resolve(__dirname, sshConfig.knownHostsFile)}`);
  }

  if (sshConfig.identityFile) {
    const keyPath = path.resolve(__dirname, sshConfig.identityFile);
    args.push('-i', keyPath);
  }

  const target = sshConfig.user ? `${sshConfig.user}@${sshConfig.host}` : sshConfig.host;
  args.push(target, remoteCommand);
  return args;
}

function main() {
  const domain = process.env.CERTBOT_DOMAIN;
  const token = process.env.CERTBOT_TOKEN;
  const validation = process.env.CERTBOT_VALIDATION;

  if (!domain || !token || !validation) {
    console.error('auth-hook.js must be called by Certbot with CERTBOT_DOMAIN, CERTBOT_TOKEN, and CERTBOT_VALIDATION set.');
    process.exit(1);
  }

  // Basic sanity checks against path traversal / weird tokens
  if (!/^[A-Za-z0-9_-]+$/.test(token)) {
    console.error(`Unexpected CERTBOT_TOKEN format: ${token}`);
    process.exit(1);
  }

  const config = loadConfig();
  const sshConfig = config.ssh || {};
  const webroot = sshConfig.webroots?.[domain];

  if (!sshConfig.host || !webroot) {
    console.error(`No SSH host or webroot configured for domain "${domain}".`);
    process.exit(1);
  }

  const cleanWebroot = webroot.replace(/\/+$/, '');
  const challengeDir = `${cleanWebroot}/.well-known/acme-challenge`;
  const remoteFile = `${challengeDir}/${token}`;

  // Create challenge directory if needed and write validation string via stdin
  const remoteCmd = `mkdir -p -- ${shellQuote(challengeDir)} && cat > ${shellQuote(remoteFile)} && chmod 0644 -- ${shellQuote(remoteFile)}`;
  const sshArgs = buildSshArgs(sshConfig, remoteCmd);

  try {
    execFileSync('ssh', sshArgs, {
      input: `${validation}\n`,
      stdio: ['pipe', 'inherit', 'inherit'],
    });
    console.log(`[auth-hook] Uploaded challenge for ${domain} -> ${remoteFile}`);
  } catch (err) {
    console.error(`[auth-hook] Failed uploading challenge for ${domain}:`, err.message);
    process.exit(1);
  }
}

function shellQuote(str) {
  return `'${String(str).replace(/'/g, `'\\''`)}'`;
}

main();