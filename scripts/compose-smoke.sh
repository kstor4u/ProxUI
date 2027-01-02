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
  rm -f "$backend_env" "$deployment_env" "$root_dir/.compose-readiness.json" "$root_dir/.compose-backup.archive.gz" "$root_dir/.compose-admin.cookies" "$root_dir/.compose-user.cookies" "$root_dir/.compose-cleanup.cookies" "$root_dir/.compose-csrf.headers" "$root_dir/.compose-api-response.json" "$root_dir/.compose-secret.headers" "$root_dir/.catalog-runner.key" "$root_dir/.catalog-runner.pub" "$root_dir/.catalog-signing-payload.json" "$root_dir/.catalog-signature.bin"
  exit "$status"
}
trap cleanup EXIT

session_secret="$(openssl rand -base64 48)"
encryption_key="$(openssl rand -base64 32)"
write_backend_env() {
  local node_env="$1"
  local bootstrap_enabled="$2"
  local catalog_keyring="$3"
  cat > "$backend_env" <<EOF
NODE_ENV=$node_env
PORT=3000
MONGODB_URI=mongodb://mongodb:27017/proxos
FRONTEND_ORIGIN=http://127.0.0.1:8080
SESSION_SECRET=$session_secret
BOOTSTRAP_ADMIN_ENABLED=$bootstrap_enabled
PROXOS_ENCRYPTION_KEY=$encryption_key
PROXOS_ENCRYPTION_KEYRING_JSON={}
PROXOS_ENCRYPTION_ACTIVE_KEY_ID=legacy
PROXMOX_ALLOWED_CIDRS=10.254.254.1/32
PROXMOX_MUTATIONS_DISABLED=true
PROXUI_CATALOG_TRUST_KEYS_JSON='$catalog_keyring'
HIS_PREPROD_RUNNER_TRUST_KEYS_JSON={}
EOF
}

verify_schema_migrations() {
  docker compose --env-file "$deployment_env" -f "$compose_file" exec -T mongodb mongosh --quiet --eval '
    const database = db.getSiblingDB("proxos");
    const expected = {
      "2026-12-23-001-model-indexes": "5ec31128c7397a5956912ac92a7163ef038f55a05d8665d489a92c45d9b2741e",
      "2026-12-24-001-proxmox-mutation-ledger-indexes": "98878d3434e51eac2bf3c333f9776e0f05da64cd3b1c71b37984eef92185d966",
      "2026-12-24-002-proxmox-mutation-reconciliation-index": "f2288c72a7f3f0ca2c2dbe58d00968f6b8465168080c98b875ac36c69c8a8c20"
    };
    const ids = Object.keys(expected);
    const records = database.schema_migrations.find({ id: { $in: ids } }).toArray();
    if (records.length !== ids.length) quit(1);
    for (const record of records) {
      if (expected[record.id] !== record.checksum) quit(1);
    }
    const mutationIndexes = database.proxmoxmutations.getIndexes();
    if (mutationIndexes.some(index => typeof index.expireAfterSeconds === "number")) quit(1);
    const indexNames = mutationIndexes.map(index => index.name);
    for (const name of [
      "uniq_proxmox_mutation_scope_key",
      "proxmox_mutations_owner_server_state",
      "proxmox_mutations_owner_created"
    ]) {
      if (!indexNames.includes(name)) quit(1);
    }
  '
}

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
verify_schema_migrations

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
verify_schema_migrations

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
docker compose --env-file "$deployment_env" -f "$compose_file" exec -T mongodb mongosh --quiet --eval "if (!db.getSiblingDB('proxos').runtime_smoke.findOne({_id: 'ci-smoke'})) quit(1)"
verify_schema_migrations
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

# Switch only the auth/API integration phase to development cookie semantics;
# the production image, liveness, readiness, index and outage tests above ran in production mode.
openssl genpkey -algorithm ED25519 -out "$root_dir/.catalog-runner.key"
openssl pkey -in "$root_dir/.catalog-runner.key" -pubout -out "$root_dir/.catalog-runner.pub"
catalog_keyring="$(jq -Rs '{"ci-catalog-runner": .}' < "$root_dir/.catalog-runner.pub")"
write_backend_env development true "$catalog_keyring"
docker compose --env-file "$deployment_env" -f "$compose_file" up -d --no-deps --force-recreate backend

ready=0
for attempt in $(seq 1 60); do
  if curl --fail --silent --show-error http://127.0.0.1:8080/api/health/ready > "$root_dir/.compose-readiness.json"; then
    if jq -e '.status == "ready" and .checks.database == "ready"' "$root_dir/.compose-readiness.json" >/dev/null; then ready=1; break; fi
  fi
  sleep 2
done
[[ "$ready" -eq 1 ]] || { echo "Backend did not restart for API integration checks." >&2; exit 1; }

api="http://127.0.0.1:8080/api"
origin_header="Origin: http://127.0.0.1:8080"
csrf_header="X-ProxOS-Request: 1"
admin_cookie="$root_dir/.compose-admin.cookies"
user_cookie="$root_dir/.compose-user.cookies"
response_file="$root_dir/.compose-api-response.json"
admin_email="admin@proxui.test"
user_email="operator@proxui.test"
admin_password="$(openssl rand -hex 24)"
user_password="$(openssl rand -hex 24)"
proxmox_token_secret="$(openssl rand -hex 24)"

status="$(curl --silent --show-error --output "$response_file" --write-out '%{http_code}' \
  --cookie-jar "$admin_cookie" --cookie "$admin_cookie" -H "$origin_header" -H "$csrf_header" \
  -H 'Content-Type: application/json' --data "$(jq -cn --arg email "$admin_email" --arg password "$admin_password" '{email:$email,password:$password}')" \
  "$api/auth/bootstrap")"
[[ "$status" == "201" ]] || { echo "Admin bootstrap failed: HTTP $status" >&2; cat "$response_file"; exit 1; }

# Exercise the mounted mutation gate with an authenticated admin and valid CSRF signals.
status="$(curl --silent --show-error --output "$response_file" --write-out '%{http_code}' \
  --cookie "$admin_cookie" -H "$origin_header" -H "$csrf_header" \
  -H 'Content-Type: application/json' --data '{}' \
  "$api/proxmox/servers/ci/guests/pve/qemu/100/actions")"
[[ "$status" == "423" ]] || { echo "Proxmox mutation gate did not fail closed for an authenticated admin: HTTP $status" >&2; cat "$response_file"; exit 1; }
jq -e '.code == "proxmox_mutations_disabled"' "$response_file" >/dev/null || { echo "Proxmox mutation gate returned an unexpected response." >&2; exit 1; }

# CSRF rejection must still carry the API no-store policy.
csrf_headers="$root_dir/.compose-csrf.headers"
status="$(curl --silent --show-error --dump-header "$csrf_headers" --output "$response_file" --write-out '%{http_code}' \
  --cookie "$admin_cookie" -H "$origin_header" -H 'Content-Type: application/json' \
  --data '{"email":"csrf-blocked@proxui.test","password":"not-a-real-password-123"}' "$api/users")"
[[ "$status" == "403" ]] || { echo "Missing CSRF token was not rejected: HTTP $status" >&2; exit 1; }
grep -Eiq '^Cache-Control:[[:space:]]*no-store' "$csrf_headers" || { echo "CSRF error response was cacheable." >&2; exit 1; }

status="$(curl --silent --show-error --output "$response_file" --write-out '%{http_code}' \
  --cookie-jar "$admin_cookie" --cookie "$admin_cookie" -H "$origin_header" -H "$csrf_header" \
  -H 'Content-Type: application/json' --data "$(jq -cn --arg email "$user_email" --arg password "$user_password" '{email:$email,password:$password,role:"user"}')" \
  "$api/users")"
[[ "$status" == "201" ]] || { echo "User creation failed: HTTP $status" >&2; cat "$response_file"; exit 1; }

# Create a second administrator with owned secrets and Proxmox state, then erase it.
cleanup_admin_email="cleanup-owner@proxui.test"
cleanup_admin_password="$(openssl rand -hex 24)"
cleanup_cookie="$root_dir/.compose-cleanup.cookies"
status="$(curl --silent --show-error --output "$response_file" --write-out '%{http_code}' \
  --cookie-jar "$admin_cookie" --cookie "$admin_cookie" -H "$origin_header" -H "$csrf_header" \
  -H 'Content-Type: application/json' --data "$(jq -cn --arg email "$cleanup_admin_email" --arg password "$cleanup_admin_password" '{email:$email,password:$password,role:"admin"}')" \
  "$api/users")"
[[ "$status" == "201" ]] || { echo "Cleanup administrator creation failed: HTTP $status" >&2; cat "$response_file"; exit 1; }
cleanup_owner_id="$(jq -r '.user.id' "$response_file")"
status="$(curl --silent --show-error --output "$response_file" --write-out '%{http_code}' \
  --cookie-jar "$cleanup_cookie" --cookie "$cleanup_cookie" -H "$origin_header" -H "$csrf_header" \
  -H 'Content-Type: application/json' --data "$(jq -cn --arg email "$cleanup_admin_email" --arg password "$cleanup_admin_password" '{email:$email,password:$password}')" \
  "$api/auth/login")"
[[ "$status" == "200" ]] || { echo "Cleanup administrator login failed: HTTP $status" >&2; cat "$response_file"; exit 1; }
cleanup_token_secret="$(openssl rand -hex 24)"
status="$(curl --silent --show-error --output "$response_file" --write-out '%{http_code}' \
  --cookie-jar "$cleanup_cookie" --cookie "$cleanup_cookie" -H "$origin_header" -H "$csrf_header" \
  -H 'Content-Type: application/json' --data "$(jq -cn --arg secret "$cleanup_token_secret" '{name:"CI deletion owner",baseUrl:"https://10.254.254.1:8006",username:"root@pam",tokenId:"ci-cleanup",tokenSecret:$secret}')" \
  "$api/proxmox/servers")"
[[ "$status" == "201" ]] || { echo "Cleanup owner Proxmox record creation failed: HTTP $status" >&2; cat "$response_file"; exit 1; }
status="$(curl --silent --show-error --output "$response_file" --write-out '%{http_code}' \
  --cookie-jar "$cleanup_cookie" --cookie "$cleanup_cookie" -H "$origin_header" -H "$csrf_header" \
  -H 'Content-Type: application/json' --data "$(jq -cn --arg value "$cleanup_token_secret" '{name:"CI deletion secret",value:$value}')" \
  "$api/catalog/secrets")"
[[ "$status" == "201" ]] || { echo "Cleanup owner secret creation failed: HTTP $status" >&2; cat "$response_file"; exit 1; }
cleanup_secret_ref="$(jq -r '.secret.secretRef' "$response_file")"
if grep -Fq "$cleanup_token_secret" "$response_file"; then
  echo "Application secret plaintext was returned by the API." >&2
  exit 1
fi
if grep -Eq '"(ciphertext|iv|authTag)"[[:space:]]*:' "$response_file"; then
  echo "Encrypted application secret components were returned by the API." >&2
  exit 1
fi
docker compose --env-file "$deployment_env" -f "$compose_file" exec -T mongodb mongosh --quiet --eval "const record = db.getSiblingDB('proxos').applicationsecrets.findOne({secretRef:'$cleanup_secret_ref'}); if (!record || !/^[A-Za-z0-9._-]+:[A-Za-z0-9+/]+=*$/.test(record.ciphertext) || !/^[A-Za-z0-9+/]+=*$/.test(record.iv) || !/^[A-Za-z0-9+/]+=*$/.test(record.authTag)) quit(1)"
if docker compose --env-file "$deployment_env" -f "$compose_file" logs --no-color backend | grep -Fq "$cleanup_token_secret"; then
  echo "Application secret plaintext appeared in backend logs." >&2
  exit 1
fi
status="$(curl --silent --show-error --output "$response_file" --write-out '%{http_code}' \
  --cookie-jar "$admin_cookie" --cookie "$admin_cookie" -H "$origin_header" -H "$csrf_header" -X DELETE \
  "$api/users/$cleanup_owner_id")"
[[ "$status" == "204" ]] || { echo "Owner data erasure failed: HTTP $status" >&2; cat "$response_file"; exit 1; }
docker compose --env-file "$deployment_env" -f "$compose_file" exec -T mongodb mongosh --quiet --eval "const ownerId = ObjectId('$cleanup_owner_id'); const dbx = db.getSiblingDB('proxos'); if (dbx.serverconnections.findOne({ownerId}) || dbx.applicationsecrets.findOne({ownerId}) || dbx.applicationsecrets.findOne({secretRef:'$cleanup_secret_ref'}) || dbx.proxmoxtasks.findOne({ownerId})) quit(1)"
curl --fail --silent --show-error --cookie "$admin_cookie" "$api/users" | jq -e --arg id "$cleanup_owner_id" '.users | all(.[]; .id != $id)' >/dev/null
status="$(curl --silent --show-error --output "$response_file" --write-out '%{http_code}' \
  --cookie-jar "$cleanup_cookie" --cookie "$cleanup_cookie" -H "$origin_header" -H "$csrf_header" \
  -H 'Content-Type: application/json' --data "$(jq -cn --arg email "$cleanup_admin_email" --arg password "$cleanup_admin_password" '{email:$email,password:$password}')" \
  "$api/auth/login")"
[[ "$status" == "401" ]] || { echo "Deleted account could still authenticate: HTTP $status" >&2; exit 1; }

status="$(curl --silent --show-error --output "$response_file" --write-out '%{http_code}' \
  --cookie-jar "$admin_cookie" --cookie "$admin_cookie" -H "$origin_header" -H "$csrf_header" \
  -H 'Content-Type: application/json' --data "$(jq -cn --arg secret "$proxmox_token_secret" '{name:"CI owner isolation",baseUrl:"https://10.254.254.1:8006",username:"root@pam",tokenId:"ci",tokenSecret:$secret}')" \
  "$api/proxmox/servers")"
[[ "$status" == "201" ]] || { echo "Owner-scoped Proxmox record creation failed: HTTP $status" >&2; cat "$response_file"; exit 1; }
server_id="$(jq -r '.server.id' "$response_file")"
if grep -q "$proxmox_token_secret" "$response_file"; then echo "Proxmox token secret was returned by the API." >&2; exit 1; fi

catalog_payload="$(jq -cn '{
  schemaVersion:1,appId:"ci-smoke-app",version:"1.0.0",displayName:"CI Smoke App",
  publisher:"ProxUI CI",license:"MIT",categories:["smoke"],architectures:["amd64"],guestTypes:["lxc"],
  resources:{minimum:{vcpu:1,memoryMiB:128,diskGiB:1},recommended:{vcpu:1,memoryMiB:256,diskGiB:2}},
  compatibility:{requiredStorageTypes:[],requiredBridges:[]},dependencies:[],
  documentationUrl:"https://example.com/ci-smoke-app",
  source:{kind:"local",locator:"ci-smoke-app",digest:"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}
}')"
status="$(curl --silent --show-error --output "$response_file" --write-out '%{http_code}' \
  --cookie-jar "$admin_cookie" --cookie "$admin_cookie" -H "$origin_header" -H "$csrf_header" \
  -H 'Content-Type: application/json' --data "$catalog_payload" "$api/catalog/applications")"
[[ "$status" == "201" ]] || { echo "Catalog entry creation failed: HTTP $status" >&2; cat "$response_file"; exit 1; }
definition_digest="$(jq -r '.entry.definitionDigest' "$response_file")"
printf '{"schemaVersion":1,"appId":"ci-smoke-app","version":"1.0.0","definitionDigest":"%s"}' "$definition_digest" > "$root_dir/.catalog-signing-payload.json"
openssl pkeyutl -sign -rawin -inkey "$root_dir/.catalog-runner.key" -in "$root_dir/.catalog-signing-payload.json" -out "$root_dir/.catalog-signature.bin"
catalog_signature="$(base64 -w0 "$root_dir/.catalog-signature.bin")"
signed_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
status="$(curl --silent --show-error --output "$response_file" --write-out '%{http_code}' \
  --cookie-jar "$admin_cookie" --cookie "$admin_cookie" -H "$origin_header" -H "$csrf_header" \
  -H 'Content-Type: application/json' --data "$(jq -cn --arg signature "$catalog_signature" --arg signedAt "$signed_at" '{keyId:"ci-catalog-runner",signature:$signature,signedAt:$signedAt}')" \
  "$api/catalog/applications/ci-smoke-app/1.0.0/signature")"
[[ "$status" == "200" ]] || { echo "Catalog signature verification failed: HTTP $status" >&2; cat "$response_file"; exit 1; }
jq -e '.verification.trustState == "trusted" and .entry.trustState == "trusted" and .entry.executionAvailable == false' "$response_file" >/dev/null

# Verify application secret creation returns metadata only and persists authenticated ciphertext.
application_secret_value="$(openssl rand -hex 24)"
status="$(curl --silent --show-error --dump-header "$root_dir/.compose-secret.headers" --output "$response_file" --write-out '%{http_code}' \
  --cookie-jar "$admin_cookie" --cookie "$admin_cookie" -H "$origin_header" -H "$csrf_header" \
  -H 'Content-Type: application/json' --data "$(jq -cn --arg value "$application_secret_value" '{name:"CI secret",value:$value}')" \
  "$api/catalog/secrets")"
[[ "$status" == "201" ]] || { echo "Application secret creation failed: HTTP $status" >&2; cat "$response_file"; exit 1; }
secret_ref="$(jq -r '.secret.secretRef' "$response_file")"
jq -e '.secret | has("secretRef") and has("name") and (has("ciphertext") | not) and (has("iv") | not) and (has("authTag") | not) and (has("value") | not) and (has("plaintext") | not)' "$response_file" >/dev/null
if grep -q "$application_secret_value" "$response_file"; then echo "Application secret plaintext was returned by the API." >&2; exit 1; fi
grep -Eiq '^Cache-Control:[[:space:]]*no-store' "$root_dir/.compose-secret.headers" || { echo "Application secret creation response was cacheable." >&2; exit 1; }
docker compose --env-file "$deployment_env" -f "$compose_file" exec -T mongodb mongosh --quiet --eval "const s = db.getSiblingDB('proxos').applicationsecrets.findOne({secretRef:'$secret_ref'}); if (!s || !s.ciphertext || !s.iv || !s.authTag || s.value || s.plaintext) quit(1)"
curl --fail --silent --show-error --cookie "$admin_cookie" "$api/catalog/secrets" > "$response_file"
jq -e --arg ref "$secret_ref" '.secrets | length == 1 and .[0].secretRef == $ref and all(.[]; (has("ciphertext") | not) and (has("iv") | not) and (has("authTag") | not) and (has("value") | not))' "$response_file" >/dev/null

docker compose --env-file "$deployment_env" -f "$compose_file" exec -T mongodb mongosh --quiet --eval "const c = db.getSiblingDB('proxos').serverconnections.findOne({name:'CI owner isolation'}); if (!c || !c.encryptedTokenSecret || c.tokenSecret || c.encryptedTokenSecret === '$proxmox_token_secret') quit(1)"

status="$(curl --silent --show-error --output "$response_file" --write-out '%{http_code}' \
  --cookie-jar "$user_cookie" --cookie "$user_cookie" -H "$origin_header" -H "$csrf_header" \
  -H 'Content-Type: application/json' --data "$(jq -cn --arg email "$user_email" --arg password "$user_password" '{email:$email,password:$password}')" \
  "$api/auth/login")"
[[ "$status" == "200" ]] || { echo "User login failed: HTTP $status" >&2; cat "$response_file"; exit 1; }
curl --fail --silent --show-error --cookie "$user_cookie" "$api/auth/me" | jq -e '.user.role == "user"' >/dev/null
curl --fail --silent --show-error --cookie "$user_cookie" "$api/proxmox/servers" | jq -e '.servers | length == 0' >/dev/null
curl --fail --silent --show-error --cookie "$user_cookie" "$api/catalog/applications" | jq -e '.total == 0 and (.entries | length == 0)' >/dev/null
curl --fail --silent --show-error --cookie "$user_cookie" "$api/catalog/secrets" | jq -e '.secrets | length == 0' >/dev/null
curl --fail --silent --show-error --cookie "$admin_cookie" "$api/proxmox/servers" | jq -e '.servers | length == 1' >/dev/null
curl --fail --silent --show-error --cookie "$admin_cookie" "$api/catalog/applications" | jq -e '.total == 1 and .entries[0].trustState == "trusted"' >/dev/null

status="$(curl --silent --show-error --output "$response_file" --write-out '%{http_code}' \
  --cookie "$user_cookie" -H "$origin_header" -H "$csrf_header" -H 'Content-Type: application/json' \
  --data "$(jq -cn --arg secret "$(openssl rand -hex 24)" '{name:"Forbidden",baseUrl:"https://10.254.254.1:8006",username:"root@pam",tokenId:"ci",tokenSecret:$secret}')" \
  "$api/proxmox/servers")"
[[ "$status" == "403" ]] || { echo "Non-admin Proxmox mutation was not rejected: HTTP $status" >&2; exit 1; }

status="$(curl --silent --show-error --output "$response_file" --write-out '%{http_code}' \
  --cookie "$user_cookie" -H "$origin_header" -H "$csrf_header" -H 'Content-Type: application/json' \
  --data "$catalog_payload" "$api/catalog/applications")"
[[ "$status" == "403" ]] || { echo "Non-admin catalog mutation was not rejected: HTTP $status" >&2; exit 1; }

status="$(curl --silent --show-error --output "$response_file" --write-out '%{http_code}' \
  --cookie "$user_cookie" -H "$origin_header" -H "$csrf_header" -H 'Content-Type: application/json' \
  --data "$(jq -cn --arg value "$application_secret_value" '{name:"Forbidden secret",value:$value}')" \
  "$api/catalog/secrets")"
[[ "$status" == "403" ]] || { echo "Non-admin secret mutation was not rejected: HTTP $status" >&2; exit 1; }

status="$(curl --silent --show-error --output "$response_file" --write-out '%{http_code}' \
  --cookie-jar "$admin_cookie" --cookie "$admin_cookie" -H "$origin_header" -H "$csrf_header" \
  -X DELETE "$api/catalog/secrets/$secret_ref")"
[[ "$status" == "200" ]] || { echo "Application secret revocation failed: HTTP $status" >&2; cat "$response_file"; exit 1; }
jq -e '.revoked == true' "$response_file" >/dev/null
curl --fail --silent --show-error --cookie "$admin_cookie" "$api/catalog/secrets" | jq -e '.secrets | length == 0' >/dev/null

status="$(curl --silent --show-error --output "$response_file" --write-out '%{http_code}' \
  --cookie "$user_cookie" -H "$origin_header" -H "$csrf_header" -H 'Content-Type: application/json' \
  --data "$(jq -cn --arg serverId "$server_id" --arg idempotencyKey "$(cat /proc/sys/kernel/random/uuid)" '{idempotencyKey:$idempotencyKey,templateId:"ci-smoke-app",appVersion:"1.0.0",serverId:$serverId,node:"pve",guestId:120}')" \
  "$api/catalog/deployments/preview")"
[[ "$status" == "404" ]] || { echo "Cross-owner deployment preview was not hidden: HTTP $status" >&2; exit 1; }

echo "Compose and API e2e smoke passed: auth, owner isolation, signed catalog trust, encrypted Proxmox and application secrets, secret revocation and cross-owner preview rejection."
rm -f "$root_dir/.compose-readiness.json" "$root_dir/.compose-admin.cookies" "$root_dir/.compose-user.cookies" "$root_dir/.compose-cleanup.cookies" "$root_dir/.compose-api-response.json" "$root_dir/.catalog-runner.key" "$root_dir/.catalog-runner.pub" "$root_dir/.catalog-signing-payload.json" "$root_dir/.catalog-signature.bin"

