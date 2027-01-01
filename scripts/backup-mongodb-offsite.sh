#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

fail() {
  printf 'ProxUI off-site backup: %s\n' "$1" >&2
  exit 1
}

assert_no_symlink_components() {
  local path="$1"
  local description="$2"
  local component
  local resolved=""
  local -a components=()
  [[ "$path" == /* ]] || fail "$description must use an absolute path."
  IFS='/' read -r -a components <<< "$path"
  for component in "${components[@]}"; do
    [[ -z "$component" ]] && continue
    [[ "$component" != "." && "$component" != ".." ]] || fail "$description path must be normalized."
    resolved="$resolved/$component"
    [[ ! -L "$resolved" ]] || fail "$description path must not contain symlink components."
  done
  [[ -n "$resolved" ]] || fail "$description cannot be the filesystem root."
}

[[ -n "$RESTIC_REPOSITORY" ]] || fail "RESTIC_REPOSITORY is required."
[[ -n "$RESTIC_PASSWORD_FILE" ]] || fail "RESTIC_PASSWORD_FILE is required."
[[ -n "$PROXUI_COMPOSE_DIR" ]] || fail "PROXUI_COMPOSE_DIR is required."
[[ -n "$PROXUI_BACKUP_DATABASE" ]] || fail "PROXUI_BACKUP_DATABASE is required."
[[ -n "$PROXUI_BACKUP_HOST" ]] || fail "PROXUI_BACKUP_HOST is required."
[[ -n "$PROXUI_BACKUP_STATE_DIR" ]] || fail "PROXUI_BACKUP_STATE_DIR is required."
[[ -n "$PROXUI_BACKUP_TMP_DIR" ]] || fail "PROXUI_BACKUP_TMP_DIR is required."
[[ -n "$PROXUI_BACKUP_KEEP_DAILY" && -n "$PROXUI_BACKUP_KEEP_WEEKLY" && -n "$PROXUI_BACKUP_KEEP_MONTHLY" ]] || fail "retention settings are required."
[[ -n "$PROXUI_BACKUP_ALLOW_LOCAL_REPOSITORY" ]] || fail "PROXUI_BACKUP_ALLOW_LOCAL_REPOSITORY is required."

db_name="$PROXUI_BACKUP_DATABASE"
backup_host="$PROXUI_BACKUP_HOST"
state_dir="$PROXUI_BACKUP_STATE_DIR"
tmp_root="$PROXUI_BACKUP_TMP_DIR"
keep_daily="$PROXUI_BACKUP_KEEP_DAILY"
keep_weekly="$PROXUI_BACKUP_KEEP_WEEKLY"
keep_monthly="$PROXUI_BACKUP_KEEP_MONTHLY"

[[ "$db_name" =~ ^[A-Za-z0-9_-]{1,63}$ ]] || fail "invalid database name."
[[ "$backup_host" =~ ^[A-Za-z0-9._-]{1,253}$ ]] || fail "invalid backup host label."
for retention in "$keep_daily" "$keep_weekly" "$keep_monthly"; do
  [[ "$retention" =~ ^[1-9][0-9]{0,3}$ ]] || fail "retention values must be positive integers."
done

case "$RESTIC_REPOSITORY" in
  sftp:*|s3:*|rest:*|b2:*|azure:*|gs:*|rclone:*) ;;
  local:*|/*|./*|../*)
    [[ "$PROXUI_BACKUP_ALLOW_LOCAL_REPOSITORY" == "true" ]] || fail "local repositories are disabled; use an independent off-host repository."
    ;;
  *)
    fail "repository must use a supported remote restic backend (sftp, s3, rest, b2, azure, gs or rclone)."
    ;;
esac

assert_no_symlink_components "$RESTIC_PASSWORD_FILE" "Restic password file"
[[ -f "$RESTIC_PASSWORD_FILE" && -r "$RESTIC_PASSWORD_FILE" ]] || fail "restic password file is missing, unsafe or unreadable."
password_owner="$(stat -c '%u' "$RESTIC_PASSWORD_FILE")"
password_mode="$(stat -c '%a' "$RESTIC_PASSWORD_FILE")"
[[ "$password_owner" == "0" ]] || fail "restic password file must be owned by root."
[[ "$password_mode" =~ ^[0-7]{3,4}$ ]] || fail "cannot validate restic password file permissions."
(( (8#$password_mode & 077) == 0 )) || fail "restic password file must not be accessible by group or other users."

assert_no_symlink_components "$PROXUI_COMPOSE_DIR" "Compose directory"
[[ -d "$PROXUI_COMPOSE_DIR" ]] || fail "Compose directory is missing."
assert_no_symlink_components "$PROXUI_COMPOSE_DIR/docker-compose.yml" "Compose file"
[[ -f "$PROXUI_COMPOSE_DIR/docker-compose.yml" ]] || fail "Compose file is missing."
command -v docker >/dev/null 2>&1 || fail "Docker CLI is unavailable."
command -v restic >/dev/null 2>&1 || fail "restic is unavailable."
command -v jq >/dev/null 2>&1 || fail "jq is unavailable."
command -v sha256sum >/dev/null 2>&1 || fail "sha256sum is unavailable."
command -v flock >/dev/null 2>&1 || fail "flock is unavailable."

assert_no_symlink_components "$tmp_root" "temporary archive directory"
[[ "$tmp_root" == /run/* && "$tmp_root" != /run/ && -d "$tmp_root" ]] || fail "temporary archive directory must be a dedicated directory under /run."
[[ "$(stat -c %u "$tmp_root")" == "0" ]] || fail "temporary archive directory must be owned by root."
tmp_root_mode="$(stat -c %a "$tmp_root")"
(( (8#$tmp_root_mode & 077) == 0 )) || fail "temporary archive directory must not be accessible by group or other users."

assert_no_symlink_components "$state_dir" "backup state directory"
install -d -o root -g root -m 0700 "$state_dir"
[[ -d "$state_dir" && ! -L "$state_dir" ]] || fail "backup state path must resolve to a real directory."
[[ "$(stat -c '%u' "$state_dir")" == "0" ]] || fail "backup state directory must be owned by root."
state_mode="$(stat -c '%a' "$state_dir")"
(( (8#$state_mode & 077) == 0 )) || fail "backup state directory must not be accessible by group or other users."

exec 9>"$state_dir/backup.lock"
flock -n 9 || fail "another backup run is already active."

tmp_dir="$(mktemp -d "$tmp_root"/run.XXXXXX)"
cleanup() { rm -rf "$tmp_dir"; }
trap cleanup EXIT
archive="$tmp_dir/proxui-$db_name-$(date -u +%Y%m%dT%H%M%SZ).archive.gz"
restic_output="$tmp_dir/restic-output.json"

printf 'Checking remote backup repository availability...\n'
restic snapshots --json >/dev/null || fail "remote restic repository is unavailable or not initialized."

printf 'Creating compressed logical MongoDB backup...\n'
(
  cd "$PROXUI_COMPOSE_DIR"
  docker compose exec -T mongodb mongodump --db "$db_name" --archive --gzip
) > "$archive"
[[ -s "$archive" ]] || fail "MongoDB produced an empty backup archive."

archive_bytes="$(stat -c '%s' "$archive")"
archive_sha256="$(sha256sum "$archive" | awk '{print $1}')"
archive_name="$(basename "$archive")"

printf 'Uploading encrypted backup to the remote repository...\n'
restic backup --stdin --stdin-filename "$archive_name" --tag proxui --tag mongodb --host "$backup_host" --json \
  < "$archive" > "$restic_output"
snapshot_id="$(jq -r 'select(.message_type == "summary") | .snapshot_id // empty' "$restic_output" | tail -n 1)"
[[ "$snapshot_id" =~ ^[0-9a-f]{8,64}$ ]] || fail "restic did not confirm a snapshot ID."

printf 'Applying configured retention policy...\n'
restic forget --group-by host,tags --tag proxui --host "$backup_host" \
  --keep-daily "$keep_daily" --keep-weekly "$keep_weekly" --keep-monthly "$keep_monthly" --prune

completed_at="$(date -u +%FT%TZ)"
evidence_tmp="$state_dir/.last-success.json.tmp"
jq -n \
  --arg completed_at "$completed_at" \
  --arg database "$db_name" \
  --arg host "$backup_host" \
  --arg archive "$archive_name" \
  --arg sha256 "$archive_sha256" \
  --arg snapshot_id "$snapshot_id" \
  --argjson bytes "$archive_bytes" \
  '{completed_at:$completed_at,database:$database,host:$host,archive:$archive,bytes:$bytes,sha256:$sha256,snapshot_id:$snapshot_id,encrypted_by_restic:true}' \
  > "$evidence_tmp"
chmod 0600 "$evidence_tmp"
mv -f "$evidence_tmp" "$state_dir/last-success.json"

printf 'Backup completed: database=%s bytes=%s sha256=%s snapshot=%s at=%s\n' \
  "$db_name" "$archive_bytes" "$archive_sha256" "$snapshot_id" "$completed_at"
