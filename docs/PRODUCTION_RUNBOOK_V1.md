# ProxUI V1.0 production operations runbook

This runbook complements the deployment and security documentation. Follow the [V1 release checklist](RELEASE_CHECKLIST_V1.md) for signed-tag creation and release approval. The Compose stack is a hardened single-host baseline, not a complete production platform. Do not expose it directly to the Internet; terminate HTTPS at a maintained reverse proxy and restrict backend egress to the required management networks.

## 0. Verify release artifacts

Download all GitHub release assets into one directory. Using a separately trusted checkout of the ProxUI verifier (do not execute a verifier copied from an unverified archive), run:

~~~bash
bash scripts/verify-release.sh /path/to/release-assets v1.0.0
~~~

The verifier checks the signed checksum manifest before trusting its entries, validates the source archive and CycloneDX SBOM signatures against the exact release workflow identity, checks every SHA-256, and verifies both immutable GHCR image signatures. Replace the example tag with the exact release tag. Cosign and `sha256sum` must be installed.

Do not deploy if any signature, identity, checksum or image digest fails verification. The tag must also be an annotated, signed tag whose commit matches the release SHA; verify its GPG signature through the release-signing key published by maintainers.

## 1. Before installation

Review [the V1 configuration reference](CONFIGURATION_REFERENCE_V1.md) and this runbook before creating secrets or choosing network boundaries.

- Use a dedicated VM or host and a dedicated management VLAN.
- Install a supported Docker Engine and Compose plugin.
- Configure host firewall rules so only the reverse proxy can reach the published frontend listener and only the backend can reach the MongoDB service and explicitly allowed Proxmox hosts.
- Keep the HIS mTLS agent and host network agent disabled unless their separate preproduction gates are completed.
- Do not enable remote HIS mutation or application installation. ProxUI deployment approval is a review state, not an execution permission.

## 2. First installation

1. Check out a reviewed release tag and verify its published SHA256SUMS and cosign signatures.
2. Copy backend/.env.example to backend/.env; keep the file root-owned and mode 0600.
3. Copy deployment/.env.example to deployment/.env. Set PROXUI_BACKEND_IMAGE and PROXUI_FRONTEND_IMAGE to the immutable digest references from the verified IMAGE_DIGESTS.txt, and PROXUI_MONGODB_IMAGE to a reviewed official MongoDB image digest. Authenticate Docker to GHCR before pulling.
4. Generate independent values for SESSION_SECRET and PROXOS_ENCRYPTION_KEY. Store protected recovery copies offline and outside the ProxUI host.
5. Set NODE_ENV=production, the exact HTTPS FRONTEND_ORIGIN, the private Compose MONGODB_URI, and the narrowest possible PROXMOX_ALLOWED_CIDRS.
6. Keep BOOTSTRAP_ADMIN_ENABLED=false except during the protected first-admin setup window. Disable it immediately after creating the administrator.
7. Pull the pinned images and start the stack:

   ~~~bash
   cd deployment
   docker compose pull
   docker compose up -d --no-build
   docker compose ps
   docker compose logs --tail=100 backend frontend
   ~~~

   For an offline/source build instead, leave the image variables blank and use docker compose up -d --build.

8. Verify /api/health and /api/health/ready through the reverse proxy. Confirm that the frontend is served only over HTTPS and WebSocket upgrades for /socket.io/ are forwarded.

## Database schema migrations

The backend connects to MongoDB, applies pending versioned migrations, and only then opens the HTTP listener. Production disables implicit Mongoose index builds; the migration runner creates declared indexes in deterministic model-name order and records each migration ID, SHA-256 checksum and application time in `schema_migrations`.

- A migration is applied once; its checksum is immutable. A changed checksum or failed migration aborts startup.
- The CI Compose smoke checks the initial migration ID/checksum and confirms a backend restart does not create a duplicate record.
- The initial migration creates indexes only. It never drops indexes or rewrites user data.
- Concurrent backend starts are safe for this idempotent migration; duplicate migration-record insertion is accepted only when the stored checksum matches.
- Before introducing a future destructive/data-shape migration, take and verify a restorable backup, define a forward-recovery procedure, and add an explicit migration with its own immutable ID/checksum.
- Do not edit or remove an applied migration. Add a new forward migration instead.

## 3. Routine upgrades

1. Read the release notes and check the documented upgrade path.
2. Take and verify a database backup before changing the application version.
3. Check out the exact reviewed release tag; do not deploy an unreviewed branch head.
4. Update deployment/.env with the new immutable backend/frontend image digests from that release, then pull and start:

   ~~~bash
   cd deployment
   docker compose pull
   docker compose up -d --no-build
   docker compose ps
   docker compose logs --tail=150 backend frontend
   ~~~

5. Confirm readiness, authentication, server inventory reads, audit access and backup visibility.
6. Keep the previous release digests, tag and backup until the observation window closes.

Do not assume database schema changes are reversible. If a release introduces a non-backward-compatible migration, the release notes must specify a restore-based rollback rather than simply downgrading the application image.

## 4. MongoDB backup and restore

For scheduled encrypted off-host backups, install the Restic runner and systemd timer using [the dedicated off-site backup guide](OFFSITE_BACKUP.md). The local logical dump/restore smoke in CI does not replace a remote restore drill.

MongoDB is private to the Compose network and persists in the mongodb_data volume. Use database-aware backups; copying a live volume directory is not a substitute.

Create a compressed logical backup:

~~~bash
cd deployment
umask 077
archive="proxui-proxos-$(date -u +%Y%m%dT%H%M%SZ).archive.gz"
docker compose exec -T mongodb mongodump --db proxos --archive --gzip > "$archive"
sha256sum "$archive" > "$archive.sha256"
~~~

Copy the archive and checksum to encrypted off-host storage. Perform scheduled restore drills on an isolated disposable instance.

Restore procedure (destructive to the target database):

1. Set `PROXMOX_MUTATIONS_DISABLED=true` in `backend/.env` **before** stopping or restoring anything. In production, the backend also fails closed when this variable is missing or malformed; only the explicit value `false` enables mutations.
2. Recreate the backend container so Docker Compose loads the new environment value. Run from the repository's `deployment/` directory:

   ~~~bash
   docker compose up -d --force-recreate backend
   ~~~

   Do not use `docker compose start` to apply an `.env` change: it starts the existing container with its previous environment. Confirm the mutation lock is active before proceeding; every guest mutation route must return HTTP 423 while read-only GET routes remain available.
3. Stop the backend and keep it stopped throughout the database restore:

   ~~~bash
   docker compose stop backend
   ~~~

4. Preserve a copy of the current backup and its checksum sidecar. From the directory containing both files, run `sha256sum --check proxui-proxos-YYYYMMDDTHHMMSSZ.archive.gz.sha256`; do not continue unless it reports `OK`.
5. Restore into the intended database (replace the archive filename with the verified file):

   ~~~bash
   docker compose exec -T mongodb mongorestore --drop --gzip --archive < proxui-proxos-YYYYMMDDTHHMMSSZ.archive.gz
   docker compose start backend
   ~~~

6. With the mutation lock still enabled, verify readiness, user login, server ownership boundaries, inventory reads and audit records. Reconfirm that every guest mutation route returns HTTP 423 while read-only GET routes remain available.
7. Reconcile mutation receipts against Proxmox task history and current guest state. Preserve ambiguous receipts as unresolved; never redispatch them automatically.
8. Keep the mutation lock enabled until ledger continuity is proven and an operator signs off. Only then set `PROXMOX_MUTATIONS_DISABLED=false` and recreate the backend container with `docker compose up -d --force-recreate backend`.
9. Keep the failed instance isolated until recovery is confirmed.

A backup is not considered operationally valid until a restore drill succeeds and the resulting application passes the smoke checks. CI exercises a local logical dump/restore path; production still requires scheduled encrypted off-host backups and an operator-led restore drill.

### Off-host backup acceptance and restore evidence

A local archive or a successful CI restore is not an off-host recovery strategy. Before production acceptance, configure an encrypted destination outside the ProxUI host and its failure domain (for example, a separately administered backup server or object-storage account with immutable retention). Use a dedicated backup identity restricted to this repository; the current Restic runner needs read and delete permissions for snapshot discovery and retention pruning. Keep restore credentials separately controlled. If provider-side immutable retention or write-only upload permissions are required, use a separately managed retention/restore workflow and verify that it is compatible with Restic pruning before enabling it.

For each scheduled backup, record the UTC completion time, database name, archive byte size, SHA-256, destination object/version identifier, encryption/retention policy and job result. Alert on missed schedules, upload failures, checksum mismatches and backups older than the agreed recovery-point objective. Never put credentials, encryption keys or unredacted connection strings in the evidence record.

Minimum operator acceptance:
- [ ] At least one encrypted backup is present in the independent off-host failure domain.
- [ ] The uploaded object checksum matches the locally generated archive checksum.
- [ ] Retention/immutability and deletion permissions have been reviewed.
- [ ] Restore credentials are available to the recovery operator but not the routine application identity.
- [ ] A restore was performed into an isolated disposable MongoDB instance from the off-host copy, not from the source host's local file.
- [ ] Application-level checks passed after restore: readiness, authentication, owner isolation, server inventory visibility and audit history.
- [ ] Measured backup/restore duration and observed data-loss window meet the service's agreed RPO/RTO.
- [ ] Evidence references and operator/date are recorded in `V1_RELEASE_CANDIDATE_EVIDENCE.md`.

If no independent destination or successful off-host restore evidence exists, mark the release gate **NO-GO**. Do not treat a mounted volume, same-host second directory or CI-only archive as off-host backup.

## 5. Encryption and credential recovery

- PROXOS_ENCRYPTION_KEY protects encrypted Proxmox credentials and application secrets. Losing it can make stored ciphertext unrecoverable.
- Keep a protected offline recovery copy. Do not store it in Git, a container image, the MongoDB backup, or the same host as the only database copy.
- Rotate encryption keys only with the offline command. First take and verify a database backup. Add both the current legacy key and the new key to PROXOS_ENCRYPTION_KEYRING_JSON, set PROXOS_ENCRYPTION_ACTIVE_KEY_ID to the new key ID, and restart the backend while retaining the old key.
- Pause API writes during rotation. After taking a verified database backup, stop the backend and run the one-off rotation container with the same environment and network: `docker compose stop backend` then `docker compose run --rm --no-deps backend npm run rotate:encryption-keys`, followed by `docker compose start backend`. It re-encrypts Proxmox credentials and application secrets using compare-and-set updates, prints only aggregate counts, and can be safely rerun after partial completion.
- Verify the reported counts against the stored credential records, then test Proxmox connections and secret-reference validation. Only after successful verification may the old key be removed from the keyring and PROXOS_ENCRYPTION_KEY cleared. Restart and verify again.
- If rotation fails, keep every old key configured, preserve the database backup and inspect the failure before retrying. Never remove an old key while any stored ciphertext may still reference it.
- SESSION_SECRET can be rotated to invalidate sessions, but users will need to authenticate again.
- Revoke compromised Proxmox API tokens at the Proxmox side, then replace the credentials in ProxUI.
- Revoke HIS agent client certificates through the agent's root-owned allowlist/revocation mechanism. Keep its CA private key offline.

## 6. Incident response

1. Restrict ingress at the reverse proxy and firewall; if necessary stop the frontend and backend containers.
2. Remove affected Proxmox ranges from PROXMOX_ALLOWED_CIDRS and disable optional integrations.
3. Revoke compromised Proxmox tokens and HIS agent client certificates at their source.
4. Preserve logs, MongoDB backup, container image digests, release tag and audit records before rebuilding.
5. If session compromise is suspected, rotate SESSION_SECRET and restart the backend.
6. If the encryption key may be compromised, treat all ciphertext-protected credentials as exposed: rotate the underlying Proxmox/API credentials and application secrets. Do not assume changing the key alone repairs the incident.
7. Restore only from a known-good backup after investigating the initial access path.
8. Record the incident, affected accounts/servers, credential revocations and recovery validation.

## 7. Release and deployment safety gates

A production release requires all of the following:

- Every required CI job is green on the exact tagged commit, including frontend, backend, host agent, HIS agent, dependency audit and container/Compose validation.
- Gitleaks reports no tracked-source secrets, and Trivy reports no fixed HIGH/CRITICAL vulnerabilities in either final application image.
- The Compose smoke boots MongoDB/backend/frontend, verifies the expected unique user index, confirms liveness stays up while readiness fails during a MongoDB outage, and verifies automatic recovery and data persistence after restart.
- The release images are referenced by immutable digest and their cosign signatures and SBOMs are verified.
- A clean install, upgrade and restore drill have succeeded on a disposable environment.
- An independent security review has checked authentication, authorization, owner isolation, secret handling, network boundaries and release artifacts.
- The operator has explicitly approved the exact production change window and rollback plan.

Deployment preview and approval do not invoke installation. Unknown compatibility, inventory, backup or policy evidence remains a blocker. Do not enable any future mutating adapter or worker without a separate threat model, disposable preproduction validation, independent review and explicit human GO.
