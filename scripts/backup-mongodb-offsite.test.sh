#!/usr/bin/env bash
set -Eeuo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
script="$root/scripts/backup-mongodb-offsite.sh"
service="$root/deployment/systemd/proxui-backup.service"
grep -Fxq "CacheDirectory=proxui-backup" "$service" || { echo "Restic cache directory is not provisioned by systemd." >&2; exit 1; }
grep -Fxq "ProtectClock=true" "$service" || { echo "Backup service may change the system clock." >&2; exit 1; }
grep -Fxq "ProtectKernelModules=true" "$service" || { echo "Backup service may load or unload kernel modules." >&2; exit 1; }
grep -Fxq "ProtectKernelLogs=true" "$service" || { echo "Backup service may access kernel logs." >&2; exit 1; }
grep -Fxq "RestrictNamespaces=true" "$service" || { echo "Backup service may create namespaces." >&2; exit 1; }
grep -Fxq "RestrictRealtime=true" "$service" || { echo "Backup service may request realtime scheduling." >&2; exit 1; }
grep -Fxq "SystemCallArchitectures=native" "$service" || { echo "Backup service syscall architecture is not restricted." >&2; exit 1; }
grep -Fxq "CacheDirectoryMode=0700" "$service" || { echo "Restic cache directory is not private." >&2; exit 1; }
grep -Fxq "Environment=RESTIC_CACHE_DIR=/var/cache/proxui-backup" "$service" || { echo "Restic cache path is not configured for the service." >&2; exit 1; }
command -v sudo >/dev/null 2>&1 || { echo "sudo is required for root-permission checks." >&2; exit 1; }
tmp="$(mktemp -d)"
tmp_runtime="/run/proxui-backup-test"
sudo install -d -o root -g root -m 0700 "$tmp_runtime"
cleanup() {
  sudo rm -rf "$tmp" "$tmp_runtime"
}
trap cleanup EXIT

mkdir -p "$tmp/bin" "$tmp/compose"
: > "$tmp/compose/docker-compose.yml"
sudo install -o root -g root -m 0600 /dev/null "$tmp/restic-password"
printf 'test-only-password\n' | sudo tee "$tmp/restic-password" >/dev/null

cat > "$tmp/bin/docker" <<'STUB'
#!/usr/bin/env bash
set -Eeuo pipefail
[[ "$*" == "compose exec -T mongodb mongodump --db proxos --archive --gzip" ]] || exit 2
printf 'disposable-test-mongodb-archive'
STUB

cat > "$tmp/bin/restic" <<'STUB'
#!/usr/bin/env bash
set -Eeuo pipefail
case "$1" in
  snapshots) printf '[]\n' ;;
  backup)
    cat >/dev/null
    printf '{"message_type":"summary","snapshot_id":"0123456789abcdef"}\n'
    ;;
  forget)
    [[ "$*" == "forget --group-by host,tags --tag proxui --host proxui-ci --keep-daily 14 --keep-weekly 8 --keep-monthly 12 --prune" ]] || {
      echo "Restic retention arguments differ from the configured policy: $*" >&2
      exit 3
    }
    ;;
  *) exit 2 ;;
esac
STUB
chmod +x "$tmp/bin/docker" "$tmp/bin/restic"

run_backup() {
  local state_dir="${1:-$tmp/state}"
  local tmp_dir="${2:-$tmp_runtime}"
  sudo env \
    PATH="$tmp/bin:$PATH" \
    RESTIC_REPOSITORY="sftp:backup@example.test:/srv/restic/proxui" \
    RESTIC_PASSWORD_FILE="$tmp/restic-password" \
    PROXUI_COMPOSE_DIR="$tmp/compose" \
    PROXUI_BACKUP_DATABASE=proxos \
    PROXUI_BACKUP_HOST=proxui-ci \
    PROXUI_BACKUP_STATE_DIR="$state_dir" \
    PROXUI_BACKUP_TMP_DIR="$tmp_dir" \
    PROXUI_BACKUP_KEEP_DAILY=14 \
    PROXUI_BACKUP_KEEP_WEEKLY=8 \
    PROXUI_BACKUP_KEEP_MONTHLY=12 \
    PROXUI_BACKUP_ALLOW_LOCAL_REPOSITORY=false \
    bash "$script"
}

run_backup
sudo jq -e '.database == "proxos" and .encrypted_by_restic == true and .snapshot_id == "0123456789abcdef" and .bytes > 0 and (.sha256 | test("^[0-9a-f]{64}$"))' "$tmp/state/last-success.json" >/dev/null
[[ "$(sudo stat -c '%a' "$tmp/state/last-success.json")" == "600" ]] || { echo "Backup evidence permissions are not 0600." >&2; exit 1; }

if sudo env \
  PATH="$tmp/bin:$PATH" \
  RESTIC_REPOSITORY="local:$tmp/local-repo" \
  RESTIC_PASSWORD_FILE="$tmp/restic-password" \
  PROXUI_COMPOSE_DIR="$tmp/compose" \
  PROXUI_BACKUP_DATABASE=proxos \
  PROXUI_BACKUP_HOST=proxui-ci \
  PROXUI_BACKUP_STATE_DIR="$tmp/state" \
  PROXUI_BACKUP_TMP_DIR="$tmp_runtime" \
  PROXUI_BACKUP_KEEP_DAILY=14 \
  PROXUI_BACKUP_KEEP_WEEKLY=8 \
  PROXUI_BACKUP_KEEP_MONTHLY=12 \
  PROXUI_BACKUP_ALLOW_LOCAL_REPOSITORY=false \
  bash "$script" >/dev/null 2>&1; then
  echo "Local repository was accepted without explicit opt-in." >&2
  exit 1
fi

sudo chmod 0644 "$tmp/restic-password"
if run_backup >/dev/null 2>&1; then
  echo "World-readable restic password file was accepted." >&2
  exit 1
fi

sudo chmod 0600 "$tmp/restic-password"
sudo install -d -o root -g root -m 0755 "$tmp/state-target"
sudo ln -s "$tmp/state-target" "$tmp/state-link"
if run_backup "$tmp/state-link" >/dev/null 2>&1; then
  echo "Symlinked backup state directory was accepted." >&2
  exit 1
fi
[[ "$(sudo stat -c '%a' "$tmp/state-target")" == "755" ]] || {
  echo "Rejected state-directory symlink still changed the target permissions." >&2
  exit 1
}
if run_backup "$tmp/state-link/" >/dev/null 2>&1; then
  echo "Trailing-slash state-directory symlink was accepted." >&2
  exit 1
fi
[[ "$(sudo stat -c '%a' "$tmp/state-target")" == "755" ]] || {
  echo "Trailing-slash symlink rejection changed the target permissions." >&2
  exit 1
}

sudo install -d -o root -g root -m 0755 "$tmp/state-parent-target"
sudo ln -s "$tmp/state-parent-target" "$tmp/state-parent-link"
if run_backup "$tmp/state-parent-link/child" >/dev/null 2>&1; then
  echo "Symlinked parent of the backup state directory was accepted." >&2
  exit 1
fi
[[ ! -e "$tmp/state-parent-target/child" ]] || {
  echo "Rejected symlinked parent still created a child directory." >&2
  exit 1
}

sudo install -d -o root -g root -m 0755 "$tmp/runtime-target"
sudo ln -s "$tmp/runtime-target" "$tmp/runtime-link"
if run_backup "$tmp/state" "$tmp/runtime-link/" >/dev/null 2>&1; then
  echo "Trailing-slash temporary-directory symlink was accepted." >&2
  exit 1
fi
[[ "$(sudo stat -c '%a' "$tmp/runtime-target")" == "755" ]] || {
  echo "Rejected temporary-directory symlink changed the target permissions." >&2
  exit 1
}


# Reject symlinked ancestors of the Restic password before stat/read.
sudo install -d -o root -g root -m 0700 "$tmp/password-target"
sudo install -o root -g root -m 0600 "$tmp/restic-password" "$tmp/password-target/password"
sudo ln -s "$tmp/password-target" "$tmp/password-parent-link"
if sudo env \
  PATH="$tmp/bin:$PATH" \
  RESTIC_REPOSITORY="sftp:backup@example.test:/srv/restic/proxui" \
  RESTIC_PASSWORD_FILE="$tmp/password-parent-link/password" \
  PROXUI_COMPOSE_DIR="$tmp/compose" PROXUI_BACKUP_DATABASE=proxos PROXUI_BACKUP_HOST=proxui-ci \
  PROXUI_BACKUP_STATE_DIR="$tmp/state-password-parent" PROXUI_BACKUP_TMP_DIR="$tmp_runtime" \
  PROXUI_BACKUP_KEEP_DAILY=14 PROXUI_BACKUP_KEEP_WEEKLY=8 PROXUI_BACKUP_KEEP_MONTHLY=12 \
  PROXUI_BACKUP_ALLOW_LOCAL_REPOSITORY=false bash "$script" >/dev/null 2>&1; then
  echo "Password file behind a symlinked parent was accepted." >&2
  exit 1
fi

# Reject a symlinked ancestor of the Compose directory before invoking Docker.
sudo install -d -o root -g root -m 0755 "$tmp/compose-target"
sudo install -m 0644 "$tmp/compose/docker-compose.yml" "$tmp/compose-target/docker-compose.yml"
sudo ln -s "$tmp/compose-target" "$tmp/compose-parent-link"
if sudo env \
  PATH="$tmp/bin:$PATH" \
  RESTIC_REPOSITORY="sftp:backup@example.test:/srv/restic/proxui" \
  RESTIC_PASSWORD_FILE="$tmp/restic-password" \
  PROXUI_COMPOSE_DIR="$tmp/compose-parent-link" PROXUI_BACKUP_DATABASE=proxos PROXUI_BACKUP_HOST=proxui-ci \
  PROXUI_BACKUP_STATE_DIR="$tmp/state-compose-parent" PROXUI_BACKUP_TMP_DIR="$tmp_runtime" \
  PROXUI_BACKUP_KEEP_DAILY=14 PROXUI_BACKUP_KEEP_WEEKLY=8 PROXUI_BACKUP_KEEP_MONTHLY=12 \
  PROXUI_BACKUP_ALLOW_LOCAL_REPOSITORY=false bash "$script" >/dev/null 2>&1; then
  echo "Compose directory behind a symlinked parent was accepted." >&2
  exit 1
fi


# Reject a symlinked Compose file even when its parent directory is trusted.
sudo install -d -o root -g root -m 0755 "$tmp/compose-file-target"
sudo install -m 0644 "$tmp/compose/docker-compose.yml" "$tmp/compose-file-target/real-compose.yml"
sudo ln -s "$tmp/compose-file-target/real-compose.yml" "$tmp/compose-file-target/docker-compose.yml"
if sudo env \
  PATH="$tmp/bin:$PATH" \
  RESTIC_REPOSITORY="sftp:backup@example.test:/srv/restic/proxui" \
  RESTIC_PASSWORD_FILE="$tmp/restic-password" \
  PROXUI_COMPOSE_DIR="$tmp/compose-file-target" PROXUI_BACKUP_DATABASE=proxos PROXUI_BACKUP_HOST=proxui-ci \
  PROXUI_BACKUP_STATE_DIR="$tmp/state-compose-file" PROXUI_BACKUP_TMP_DIR="$tmp_runtime" \
  PROXUI_BACKUP_KEEP_DAILY=14 PROXUI_BACKUP_KEEP_WEEKLY=8 PROXUI_BACKUP_KEEP_MONTHLY=12 \
  PROXUI_BACKUP_ALLOW_LOCAL_REPOSITORY=false bash "$script" >/dev/null 2>&1; then
  echo "Symlinked Compose file was accepted." >&2
  exit 1
fi

echo "PASS: off-site backup runner enforces remote storage, protected credentials and private evidence."
