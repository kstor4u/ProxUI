#!/usr/bin/env bash
set -euo pipefail

summary="installer/verify/20-summary.sh"
admin="installer/host/15-admin-user.sh"
actions="installer/host/58-actions.sh"

if grep -nE '\$\{(NEXTCLOUD_ADMIN_PASSWORD|ONLYOFFICE_JWT_SECRET|SYNCIN_ADMIN_PASSWORD|NTFY_ADMIN_PASSWORD|ARR_QBIT_PASSWORD|AUTH_PASSWORD|MAPS_BASIC_PASSWORD|MONGO_ADMIN_PASSWORD)\}' "$summary"; then
  echo "Installer summary prints a credential variable." >&2
  exit 1
fi
if grep -nE 'dns_admin_password|Secret[[:space:]]*:[[:space:]]*\$\(cat /etc/homelab/totp.secret\)|URI[[:space:]]*:[[:space:]]*\$\{uri\}' "$summary" "$actions"; then
  echo "Installer summary or Telegram helper prints a TOTP/DNS secret." >&2
  exit 1
fi
if grep -nE 'warn .*Mot de passe généré.*\$\{password\}' "$admin"; then
  echo "Generated administrator password is written to the install log." >&2
  exit 1
fi
grep -q '/root/.homelab/admin-password' "$admin"
grep -q '/root/.homelab/telegram-totp.txt' "$actions"
grep -q 'chmod 600' "$admin"
grep -q 'chmod 600' "$actions"
git check-ignore -q installer/agent/__pycache__/generated.pyc

echo "Installer secret logging checks passed."
