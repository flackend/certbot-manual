```
 ██████╗███████╗██████╗ ████████╗██████╗  ██████╗ ████████╗
██╔════╝██╔════╝██╔══██╗╚══██╔══╝██╔══██╗██╔═══██╗╚══██╔══╝
██║     █████╗  ██████╔╝   ██║   ██████╔╝██║   ██║   ██║   
██║     ██╔══╝  ██╔══██╗   ██║   ██╔══██╗██║   ██║   ██║   
╚██████╗███████╗██║  ██║   ██║   ██████╔╝╚██████╔╝   ██║   
 ╚═════╝╚══════╝╚═╝  ╚═╝   ╚═╝   ╚═════╝  ╚═════╝    ╚═╝   
     ██▄  ▄██ ▄████▄ ███  ██ ██  ██ ▄████▄ ██     
     ██ ▀▀ ██ ██▄▄██ ██ ▀▄██ ██  ██ ██▄▄██ ██     
     ██    ██ ██  ██ ██   ██ ▀████▀ ██  ██ ██████ 
```

Uses certbot to generate a new SSL cert and uses SSH to upload challenge tokens to the web server hosting the site.

## Quick Start

- Setup certbot-config.json
- Run `./start.js`

## Project Structure

```text
.
├── Dockerfile                   # Builds local/certbot-ssh:latest with openssh-client
├── start.js                     # Main script: confirms run, invokes Docker/Certbot, prints PEMs
├── auth-hook.sh                 # Certbot --manual-auth-hook inside container: uploads challenge via SSH
├── certbot-config.example.json  # Template configuration file
├── certbot-config.json          # Your local configuration (do not commit secrets/paths if unwanted)
├── .ssh_known_hosts             # SSH host keys recorded for non-interactive connections
├── keys/                        # Dedicated passphrase-free SSH key(s) (chmod 600)
└── letsencrypt/                 # Persisted Certbot config, work, logs, and issued live/archive certs
```

## Prerequisites

- **Node.js**
- **Docker**
- **SSH access** to your web server account and write access to each domain's webroot directory

## Setup

### 1. Build the Docker Image

The stock `certbot/certbot:latest` image is Alpine-based and does not include `ssh`. Build the local image with `openssh-client` installed:

```bash
docker build -t local/certbot-ssh:latest .
```

### 2. Create a Dedicated Passphrase-Free SSH Key

Automated runs inside Docker use `BatchMode=yes`, so a dedicated key without a passphrase is recommended (and avoids macOS Keychain/agent prompts or `~/.ssh/config` differences inside the container).

```bash
mkdir -p ./keys
ssh-keygen -t ed25519 -f ./keys/my_ed25519 -N ""
xattr -c ./keys/my_ed25519
chmod 600 ./keys/my_ed25519
```

Add the contents of `./keys/my_ed25519.pub` to `~/.ssh/authorized_keys` on your web server account, then verify connectivity from host OS:

```bash
ssh -i ./keys/my_ed25519 -p 22 your_cpanel_username@your-web-server
```

### 3. Configure `certbot-config.json`

Copy `certbot-config.example.json` to `certbot-config.json` and update it with your details:

```json
{
  "email": "your@email.com",
  "staging": false,
  "domains": [
    "example.com",
    "www.example.com"
  ],
  "ssh": {
    "host": "example.com",
    "port": 22,
    "user": "example",
    "identityFile": "./keys/example",
    "knownHostsFile": "./.ssh_known_hosts",
    "strictHostKeyChecking": "accept-new",
    "webroots": {
      "example.info": "/home/example/public_html",
      "www.example.info": "/home/example/public_html"
    }
  }
}
```

- Keep `"staging": true` for initial testing so you do not hit Let's Encrypt production rate limits.
- Set `"staging": false` when ready to issue a real production certificate.

## Usage

### Step 1: Test with Staging Enabled

With `"staging": true` in `certbot-config.json`, run:

```bash
./issue-cert.js
```

Certbot will invoke `auth-hook.sh` inside the container to create `<webroot>/.well-known/acme-challenge/<token>` over SSH and verify HTTP-01 reachability.

### Step 2: Issue a Production Certificate

Set `"staging": false` in `certbot-config.json` and run:

```bash
./issue-cert.js
```

> **Tip:** If you previously issued a staging certificate in `./letsencrypt/config` and Certbot reports *"Certificate not yet due for renewal; no action taken"*, pass `--force-renewal` when `"staging"` is `false` so Certbot replaces the staging certificate with a production one.

### Step 3: Install in cPanel

After issuance completes, `./issue-cert.js` prints the paths and PEM contents from `./letsencrypt/config/live/<domain>/`:

1. Log in to **cPanel** and open **SSL/TLS** -> **Manage SSL Sites**.
2. Select your target domain.
3. Paste:
   - **`cert.pem`** into **Certificate (CRT)**
   - **`privkey.pem`** into **Private Key (KEY)**
   - **`chain.pem`** into **Certificate Authority Bundle (CABUNDLE)**
4. Click **Install Certificate** and verify `https://<domain>` in a browser.

## Troubleshooting

- **`env: can't execute 'node': No such file or directory` or `ssh: not found`**: Ensure you built `local/certbot-ssh:latest` from the `Dockerfile` and that `issue-cert.js` uses `local/certbot-ssh:latest` and `/app/auth-hook.sh`.
- **`Permission denied (publickey,password)` inside Docker**: Confirm the key has no passphrase, has `chmod 600` (and no macOS `@` extended attributes via `xattr -c`), is mounted into the container, and matches `ssh.user`, `ssh.host`, and `ssh.port` in `certbot-config.json`.
- **cPanel rejects the certificate**: Double-check that you are installing a certificate issued with `"staging": false` (not a `(STAGING)` certificate) and pasting `cert.pem`, `privkey.pem`, and `chain.pem` into their respective fields.
