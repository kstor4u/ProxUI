#!/usr/bin/env bash
set -euo pipefail

root_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
compose_file="$root_dir/deployment/docker-compose.yml"
backend_env="$root_dir/backend/.env"
deployment_env="$root_dir/deployment/.env"

cleanup() {
  status=$?
  if [[ "$status" -ne 0 ]]; then
    docker compose --env-file "$deployment_env" -f "$compose_file" logs --no-color backend frontend mongodb || true
  fi
  docker compose --env-file "$deployment_env" -f "$compose_file" down -v --remove-orphans || true
  rm -f "$backend_env" "$deployment_env" "$root_dir/.compose-readiness.json" "$root_dir/.compose-backup.archive.gz"
  exit "$status"
}
trap cleanup EXIT

cat > "$backend_env" <<EOF
NODE_ENV=production
PORT=3000
MONGODB_URI=mongodb://mongodb:27017/proxos
FRONTEND_ORIGIN=http://127.0.0.1:8080
SESSION_SECRET=$(openssl rand -base64 48)
BOOTSTRAP_ADMIN_ENABLED=false
PROXOS_ENCRYPTION_KEY=$(openssl rand -base64 32)
PROXOS_ENCRYPTION_KEYRING_JSON={}
PROXOS_ENCRYPTION_ACTIVE_KEY_ID=legacy
PROXMOX_ALLOWED_CIDRS=127.0.0.1/32
HIS_PREPROD_RUNNER_TRUST_KEYS_JSON={}
EOF

cat > "$deployment_env" <<EOF
PROXUI_MONGODB_IMAGE=mongo:7
PROXUI_BACKEND_IMAGE=proxos-backend:ci
PROXUI_FRONTEND_IMAGE=proxos-frontend:ci
PROXUI_BIND_ADDRESS=127.0.0.1
EOF

docker compose --env-file "$deployment_env" -f "$compose_file" up -d --no-build

ready=0
for attempt in $(seq 1 60); do
  if curl --fail --silent --show-error http://127.0.0.1:8080/api/health/ready > "$root_dir/.compose-readiness.json"; then
    if jq -e '.status == "ready" and .checks.database == "ready"' "$root_dir/.compose-readiness.json" >/dev/null; then
      ready=1
      break
    fi
  fi
  sleep 2
done

if [[ "$ready" -ne 1 ]]; then
  echo "ProxUI did not become ready through the frontend reverse proxy." >&2
  exit 1
fi

curl --fail --silent --show-error http://127.0.0.1:8080/ | grep -q '<div id="app">'
curl --fail --silent --show-error http://127.0.0.1:8080/api/health | jq -e '.status == "ok" and .service == "proxos-api"' >/dev/null

# Verify Mongoose created the expected unique owner/login index at startup.
docker compose --env-file "$deployment_env" -f "$compose_file" exec -T mongodb mongosh --quiet --eval "const indexes = db.getSiblingDB('proxos').users.getIndexes(); if (!indexes.some((index) => index.name === 'email_1' && index.unique === true)) quit(1)"

# Verify the versioned migration was recorded with its immutable checksum exactly once.
docker compose --env-file "$deployment_env" -f "$compose_file" exec -T mongodb mongosh --quiet --eval "const records = db.getSiblingDB('proxos').schema_migrations.find({id: '2026-12-23-001-model-indexes'}).toArray(); if (records.length !== 1 || records[0].checksum !== '5ec31128c7397a5956912ac92a7163ef038f55a05d8665d489a92c45d9b2741e') quit(1)"

# Restart the backend and verify an already-applied migration is not duplicated.
docker compose --env-file "$deployment_env" -f "$compose_file" restart backend
migration_restart_ready=0
for attempt in $(seq 1 60); do
  if curl --fail --silent --show-error http://127.0.0.1:8080/api/health/ready > "$root_dir/.compose-readiness.json"; then
    if jq -e '.status == "ready" and .checks.database == "ready"' "$root_dir/.compose-readiness.json" >/dev/null; then
      migration_restart_ready=1
      break
    fi
  fi
  sleep 2
done
if [[ "$migration_restart_ready" -ne 1 ]]; then
  echo "Backend did not recover readiness after a migration-safe restart." >&2
  exit 1
fi
docker compose --env-file "$deployment_env" -f "$compose_file" exec -T mongodb mongosh --quiet --eval "const records = db.getSiblingDB('proxos').schema_migrations.find({id: '2026-12-23-001-model-indexes'}).toArray(); if (records.length !== 1 || records[0].checksum !== '5ec31128c7397a5956912ac92a7163ef038f55a05d8665d489a92c45d9b2741e') quit(1)"

# Confirm database writes survive an outage and automatic reconnection.
docker compose --env-file "$deployment_env" -f "$compose_file" exec -T mongodb mongosh --quiet --eval "db.getSiblingDB('proxos').runtime_smoke.insertOne({_id: 'ci-smoke'}).acknowledged"

# Exercise the documented database-aware backup and restore path.
umask 077
docker compose --env-file "$deployment_env" -f "$compose_file" exec -T mongodb mongodump --db proxos --archive --gzip > "$root_dir/.compose-backup.archive.gz"
if [[ ! -s "$root_dir/.compose-backup.archive.gz" ]]; then
  echo "MongoDB backup archive is empty." >&2
  exit 1
fi
docker compose --env-file "$deployment_env" -f "$compose_file" exec -T mongodb mongosh --quiet --eval "db.getSiblingDB('proxos').runtime_smoke.drop()"
docker compose --env-file "$deployment_env" -f "$compose_file" exec -T mongodb mongorestore --drop --gzip --archive < "$root_dir/.compose-backup.archive.gz"
docker compose --env-file "$deployment_env" -f "$compose_file" exec -T mongodb mongosh --quiet --eval "if (!db.getSiblingDB('proxos').runtime_smoke.findOne({_id: 'ci-smoke'})) quit(1); const migration = db.getSiblingDB('proxos').schema_migrations.findOne({id: '2026-12-23-001-model-indexes'}); if (!migration || migration.checksum !== '5ec31128c7397a5956912ac92a7163ef038f55a05d8665d489a92c45d9b2741e') quit(1)"
docker compose --env-file "$deployment_env" -f "$compose_file" stop mongodb

unavailable=0
for attempt in $(seq 1 30); do
  readiness_status="$(curl --silent --output /dev/null --write-out '%{http_code}' http://127.0.0.1:8080/api/health/ready || true)"
  if [[ "$readiness_status" == "503" ]]; then
    unavailable=1
    break
  fi
  sleep 2
done
if [[ "$unavailable" -ne 1 ]]; then
  echo "Readiness did not fail when MongoDB became unavailable." >&2
  exit 1
fi
curl --fail --silent --show-error http://127.0.0.1:8080/api/health | jq -e '.status == "ok"' >/dev/null

docker compose --env-file "$deployment_env" -f "$compose_file" start mongodb
recovered=0
for attempt in $(seq 1 60); do
  if curl --fail --silent --show-error http://127.0.0.1:8080/api/health/ready > "$root_dir/.compose-readiness.json"; then
    if jq -e '.status == "ready" and .checks.database == "ready"' "$root_dir/.compose-readiness.json" >/dev/null; then
      recovered=1
      break
    fi
  fi
  sleep 2
done
if [[ "$recovered" -ne 1 ]]; then
  echo "Backend did not recover readiness after MongoDB restart." >&2
  exit 1
fi
docker compose --env-file "$deployment_env" -f "$compose_file" exec -T mongodb mongosh --quiet --eval "if (!db.getSiblingDB('proxos').runtime_smoke.findOne({_id: 'ci-smoke'})) quit(1)"

if grep -Eiq 'SESSION_SECRET|PROXOS_ENCRYPTION_KEY|mongodb://' "$root_dir/.compose-readiness.json"; then
  echo "Readiness endpoint exposed sensitive configuration." >&2
  exit 1
fi

echo "Compose runtime smoke passed: frontend, backend liveness, MongoDB indexes, migration checksum/idempotency, database backup/restore, outage detection, reconnection and data persistence."
rm -f "$root_dir/.compose-readiness.json"
