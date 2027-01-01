#!/usr/bin/env bash
set -Eeuo pipefail

command -v sudo >/dev/null 2>&1 || { echo "sudo is required for Restic integration checks." >&2; exit 1; }
command -v restic >/dev/null 2>&1 || { echo "Restic must be installed before this test." >&2; exit 1; }

root="$(cd "$(dirname "$0")/.." && pwd)"
script="$root/scripts/backup-mongodb-offsite.sh"
tmp="$(mktemp -d)"
tmp_runtime="/run/proxui-restic-integration"
sudo install -d -o root -g root -m 0700 "$tmp_runtime"
cleanup() {
  sudo rm -rf "$tmp" "$tmp_runtime"
}
trap cleanup EXIT

mkdir -p "$tmp/bin" "$tmp/compose" "$tmp/restore"
: > "$tmp/compose/docker-compose.yml"
sudo install -d -o root -g root -m 0700 "$tmp/cache"
sudo install -o root -g root -m 0600 /dev/null "$tmp/restic-password"
printf 'integration-test-password\n' | sudo tee "$tmp/restic-password" >/dev/null

cat > "$tmp/bin/docker" <<'STUB'
#!/usr/bin/env bash
set -Eeuo pipefail
[[ "$*" == "compose exec -T mongodb mongodump --db proxos --archive --gzip" ]] || exit 2
printf 'disposable-test-mongodb-archive-payload'
STUB
chmod +x "$tmp/bin/docker"

repo="local:$tmp/restic-repository"
sudo env RESTIC_REPOSITORY="$repo" RESTIC_PASSWORD_FILE="$tmp/restic-password" \
  RESTIC_CACHE_DIR="$tmp/cache" restic init >/dev/null

# Restic's keep-* options retain a number of snapshots per calendar bucket;
# they are not age cutoffs. Seed 13 distinct monthly snapshots so the real
# --keep-monthly 12 policy must prune the oldest one after the current backup.
mkdir -p "$tmp/retention-fixture"
for month in $(seq 1 13); do
  snapshot_time="$(date -u -d "2025-01-01 +$((month - 1)) months" '+%Y-%m-%d 00:00:00')"
  printf 'retention-fixture-%s\\n' "$snapshot_time" > "$tmp/retention-fixture/archive.txt"
  sudo env RESTIC_REPOSITORY="$repo" RESTIC_PASSWORD_FILE="$tmp/restic-password" \
    RESTIC_CACHE_DIR="$tmp/cache" restic backup --host proxui-ci --tag mongodb --tag proxui \
    --time "$snapshot_time" "$tmp/retention-fixture" >/dev/null
done
old_snapshot_id="$(sudo env RESTIC_REPOSITORY="$repo" RESTIC_PASSWORD_FILE="$tmp/restic-password" \
  RESTIC_CACHE_DIR="$tmp/cache" restic snapshots --json | sudo jq -r 'sort_by(.time) | .[0].id')"
[[ "$old_snapshot_id" =~ ^[0-9a-f]{8,64}$ ]] || { echo "Could not identify the oldest retention fixture snapshot." >&2; exit 1; }

sudo env \
  PATH="$tmp/bin:$PATH" \
  RESTIC_REPOSITORY="$repo" \
  RESTIC_PASSWORD_FILE="$tmp/restic-password" \
  RESTIC_CACHE_DIR="$tmp/cache" \
  PROXUI_COMPOSE_DIR="$tmp/compose" \
  PROXUI_BACKUP_DATABASE=proxos \
  PROXUI_BACKUP_HOST=proxui-ci \
  PROXUI_BACKUP_STATE_DIR="$tmp/state" \
  PROXUI_BACKUP_TMP_DIR="$tmp_runtime" \
  PROXUI_BACKUP_KEEP_DAILY=14 \
  PROXUI_BACKUP_KEEP_WEEKLY=8 \
  PROXUI_BACKUP_KEEP_MONTHLY=12 \
  PROXUI_BACKUP_ALLOW_LOCAL_REPOSITORY=true \
  bash "$script"

archive_name="$(sudo jq -r '.archive' "$tmp/state/last-success.json")"
expected_sha256="$(sudo jq -r '.sha256' "$tmp/state/last-success.json")"
sudo env RESTIC_REPOSITORY="$repo" RESTIC_PASSWORD_FILE="$tmp/restic-password" \
  RESTIC_CACHE_DIR="$tmp/cache" restic restore latest --host proxui-ci --tag proxui --target "$tmp/restore" >/dev/null
restored_archive="$(sudo find "$tmp/restore" -type f -name "$archive_name" -print -quit)"
[[ -n "$restored_archive" ]] || { echo "Restic did not restore the expected MongoDB archive." >&2; exit 1; }
actual_sha256="$(sudo sha256sum "$restored_archive" | awk '{print $1}')"
[[ "$actual_sha256" == "$expected_sha256" ]] || { echo "Restored MongoDB archive checksum mismatch." >&2; exit 1; }

sudo env RESTIC_REPOSITORY="$repo" RESTIC_PASSWORD_FILE="$tmp/restic-password" \
  RESTIC_CACHE_DIR="$tmp/cache" restic check >/dev/null
sudo env RESTIC_REPOSITORY="$repo" RESTIC_PASSWORD_FILE="$tmp/restic-password" \
  RESTIC_CACHE_DIR="$tmp/cache" restic snapshots --json | \
  sudo jq -e --arg expired "$old_snapshot_id" 'all(.[]; .id != $expired)' >/dev/null || {
    echo "Restic retention did not prune the oldest monthly snapshot as configured." >&2
    exit 1
  }
if sudo grep -R -a -q 'disposable-test-mongodb-archive-payload' "$tmp/restic-repository"; then
  echo "Plaintext MongoDB archive payload was found in the Restic repository." >&2
  exit 1
fi

echo "PASS: real Restic repository backup, encryption-at-rest check, retention, integrity check and restore checksum."
