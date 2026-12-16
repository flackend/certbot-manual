#!/bin/sh
set -eu

if [ -z "${CERTBOT_DOMAIN:-}" ] || [ -z "${CERTBOT_TOKEN:-}" ] || [ -z "${CERTBOT_VALIDATION:-}" ]; then
  echo "auth-hook.sh requires CERTBOT_DOMAIN, CERTBOT_TOKEN, and CERTBOT_VALIDATION." >&2
  exit 1
fi

case "$CERTBOT_TOKEN" in
  *[!A-Za-z0-9_-]*|"")
    echo "Unexpected CERTBOT_TOKEN format: $CERTBOT_TOKEN" >&2
    exit 1
    ;;
esac

if [ -z "${SSH_HOST:-}" ] || [ -z "${WEBROOTS_LINES:-}" ]; then
  echo "Missing SSH_HOST or WEBROOTS_LINES environment variables." >&2
  exit 1
fi

WEBROOT=""
OLD_IFS="$IFS"
IFS='
'
for line in $WEBROOTS_LINES; do
  d="${line%%=*}"
  w="${line#*=}"
  if [ "$d" = "$CERTBOT_DOMAIN" ]; then
    WEBROOT="$w"
    break
  fi
done
IFS="$OLD_IFS"

if [ -z "$WEBROOT" ]; then
  echo "No webroot configured for domain: $CERTBOT_DOMAIN" >&2
  exit 1
fi

CLEAN_WEBROOT=$(printf '%s' "$WEBROOT" | sed 's:/*$::')
CHALLENGE_DIR="${CLEAN_WEBROOT}/.well-known/acme-challenge"
REMOTE_FILE="${CHALLENGE_DIR}/${CERTBOT_TOKEN}"

# Escape single quotes for safe POSIX remote shell execution
esc() {
  printf "%s" "$1" | sed "s/'/'\\\\''/g"
}

Q_DIR="'$(esc "$CHALLENGE_DIR")'"
Q_FILE="'$(esc "$REMOTE_FILE")'"
REMOTE_CMD="mkdir -p -- ${Q_DIR} && cat > ${Q_FILE} && chmod 0644 -- ${Q_FILE}"

SSH_OPTS="-p ${SSH_PORT:-22} -o BatchMode=yes -o StrictHostKeyChecking=${SSH_STRICT_HOST_KEY_CHECKING:-accept-new} -o UserKnownHostsFile=/tmp/known_hosts"

if [ -n "${CONTAINER_SSH_KEY:-}" ]; then
  SSH_OPTS="$SSH_OPTS -i ${CONTAINER_SSH_KEY}"
fi

if [ -n "${SSH_USER:-}" ]; then
  TARGET="${SSH_USER}@${SSH_HOST}"
else
  TARGET="${SSH_HOST}"
fi

# shellcheck disable=SC2086
printf '%s\n' "$CERTBOT_VALIDATION" | ssh $SSH_OPTS "$TARGET" "$REMOTE_CMD"
echo "[auth-hook] Uploaded challenge for ${CERTBOT_DOMAIN} -> ${REMOTE_FILE}"