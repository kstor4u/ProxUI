# Security checklist

This project manages virtualization infrastructure. The MVP includes the controls marked complete below, but a production deployment still requires the remaining operational controls and a security review.

- [x] User authentication and session management: HttpOnly, SameSite=Strict cookie, rolling expiry capped at seven days, MongoDB TTL cleanup, and session-version revocation
- [x] Session invalidation after account deletion or role changes; HTTP middleware and Socket.IO event checks reject stale sessions
- [x] Minimal setup-status endpoint with no-store response; bootstrap UI shown only before first account creation and when explicitly enabled
- [x] Database-backed administrator authorization for user management and Proxmox mutations
- [x] Socket.IO session authentication, strict frontend Origin check, per-user rooms, and per-event account/session-version checks
- [x] Role-based authorization review for every sensitive HTTP endpoint (see authorization matrix below)
- [x] CSRF protection for cookie-based sessions: exact `Origin`, required `X-ProxOS-Request: 1` custom header, and rejection of `Sec-Fetch-Site: cross-site`
- [x] Strict CORS allowlist for the configured `FRONTEND_ORIGIN`
- [x] Proxmox target allowlist: IPv4 literals, explicit CIDRs, port 8006, reserved-range rejection, and no DNS resolution
- [x] Proxmox API tokens and application secrets stored encrypted at rest with AES-256-GCM
- [x] Versioned encryption key IDs, environment keyring validation and offline compare-and-set re-encryption command; key material remains outside MongoDB and source control
- [x] TLS certificate validation enabled for Proxmox connections
- [x] Authentication rate limits and JSON request size limit
- [x] Audit events for successful logins/logouts, user administration, and Proxmox server operations
- [x] Explicit confirmation for destructive or disruptive guest actions in the frontend
- [x] Deployment preview creation is built from owner-scoped live Proxmox reads; client-supplied inventory/capacity is rejected
- [x] Deployment approval is admin-only, digest-confirmed, live-revalidated and compare-and-set; it does not execute or dispatch mutations
- [x] Template trust decisions are admin-only, audited and bound to the exact template spec digest
- [x] Runtime secret references are owner-scoped and checked for revocation; secret plaintext never enters plans or exports
- [x] VM/CT provisioning is administrator-only, validates node/storage/template selections, creates guests stopped, and records task/audit events
- [x] VM/CT network edits are administrator-only, limited to an existing interface on a stopped guest, strictly validated, and audited
- [x] Host network diagnostics are administrator-only and read-only; the optional agent has no capabilities and uses a read-only socket mount. The code applies a D-Bus read allowlist, but the service account's host D-Bus/Polkit rights are not yet independently sandboxed and must be validated before enabling the agent.
- [ ] Backups and tested recovery procedure
- [ ] Production container and network hardening

## HTTP authorization matrix

The route review covers all registered routers:

| Router / endpoints | Access policy |
| --- | --- |
| `GET /api/health` | Public; returns only service health and timestamp |
| `GET /api/auth/setup-status` | Public; returns only whether setup is required and whether bootstrap is enabled |
| `POST /api/auth/bootstrap` | Rate-limited; additionally requires bootstrap to be enabled and no existing account |
| `POST /api/auth/login` | Rate-limited; creates a session only after password verification |
| `GET /api/auth/me`, `POST /api/auth/logout` | Authenticated session |
| `/api/users/*` | Administrator for every endpoint |
| `/api/audit/*` | Administrator for every endpoint |
| `/api/proxmox/*` | Authenticated session for reads; every server/guest mutation and connection-test endpoint additionally requires administrator |
| Proxmox server, task, guest configuration, metrics and overview reads | Scoped to the authenticated user's owned server/task records; the aggregate overview returns only summary metrics and limits per-request upstream concurrency |
| `/api/catalog/templates/*` | Authenticated reads; template creation and digest-bound trust decisions require administrator authorization |
| `/api/catalog/secrets/*` | Administrator-only; secret values are encrypted at rest and never returned |
| `/api/catalog/deployments/*` | Owner-scoped reads and preview creation; approval requires administrator role, exact digest confirmation and live revalidation; no execution endpoint is registered |

The Proxmox router applies authentication at router level. Server creation/deletion, guest start/shutdown/reboot, VM/CT provisioning, snapshot/backup mutations, and both connection-test routes add the administrator middleware. User and audit routers apply administrator authorization to the whole router. Ownership filters are applied to server and task lookups, including task status and log retrieval.

This is a code-level route and middleware review, not a substitute for integration tests against a disposable Proxmox environment or an independent security assessment. Re-run the review whenever routes or middleware are added.

## Session lifecycle

The browser session cookie is HttpOnly, SameSite=Strict, and Secure in production. Its rolling lifetime defaults to 24 hours and cannot be configured above seven days. The MongoDB session store uses the same TTL and the native TTL index cleanup mechanism.

Every authenticated session stores the account's `sessionVersion`. Changing a user's role increments that value, invalidating all of the user's previous sessions on their next API request. Socket.IO connections compare the same value before accepting each client event and disconnect when it no longer matches. Deleting an account invalidates its sessions through the account-existence check. Existing sessions without the field are treated as version zero for compatibility; they are invalidated after the account's version is incremented.

## Authentication protections

Login and bootstrap attempts share a per-process rate limit. Login also performs an Argon2id verification against a dummy hash when the supplied email does not match an account, reducing the timing difference that could otherwise disclose account existence. This is a mitigation rather than a guarantee of constant-time behavior; deployments with multiple backend replicas should use a shared rate-limit store.

## Browser request protection

The API uses an HttpOnly session cookie with `SameSite=Strict`. Every state-changing request (`POST`, `PUT`, `PATCH`, `DELETE`) must include the exact configured `Origin` and the non-simple `X-ProxOS-Request: 1` header. Requests identified by Fetch Metadata as `Sec-Fetch-Site: cross-site` are rejected. The frontend Axios client supplies the custom header; browsers must preflight it, and CORS grants credentials only to `FRONTEND_ORIGIN`. Safe `GET`, `HEAD`, and `OPTIONS` requests do not require these mutation signals.

This is layered CSRF protection, not a replacement for XSS prevention: a script executing in the trusted frontend origin can make authenticated requests. Keep dependencies patched, avoid unsafe HTML rendering, and deploy the frontend and API only over HTTPS.

## Proxmox destination policy

Set `PROXMOX_ALLOWED_CIDRS` in the backend environment to a comma-separated list of the exact IPv4 networks that contain authorized Proxmox hosts, for example `192.168.1.0/24`. Use the narrowest possible subnet, ideally a dedicated management VLAN or a single-host `/32` range.

Only HTTPS URLs with an explicit port `8006` and an IPv4 literal are accepted. DNS names and IPv6 are intentionally unsupported in this first hardened implementation. Loopback, link-local, carrier-grade NAT, documentation, benchmarking, multicast, and reserved IPv4 ranges are rejected even if a broad CIDR is configured. HTTP redirects are not followed.

This reduces DNS rebinding and arbitrary destination risks, but it is not a substitute for network segmentation: firewall rules should also restrict the backend container so it can reach only the intended Proxmox management addresses and required infrastructure services.

The initial administrator is protected by a MongoDB unique partial index on `isInitialAdmin: true`. The bootstrap route waits for the index to initialize before accepting requests; concurrent attempts can produce at most one initial admin. New users default to the non-privileged `user` role.

## Telegram bot access

The optional Telegram bot is disabled unless both `TELEGRAM_BOT_TOKEN` and `TELEGRAM_USER_MAP` are configured. The map explicitly associates numeric Telegram user IDs with existing ProxOS account emails. The bot accepts private chats only and reloads the mapped ProxOS account and current role for every command; removing a mapping or changing the account role takes effect on the next command.

Read-only commands are available to mapped users. VM/CT start, graceful shutdown and reboot commands require the mapped account to have the current `admin` role and a separate one-time `/confirm CODE` within 60 seconds. Confirmations are bound to both the Telegram ID and ProxOS user ID. Successful actions create normal Proxmox task records and audit events. The bot does not accept commands from group chats.

The bot uses Telegram long polling and stores its update offset in MongoDB. Storage alert thresholds are user-configured integers, validated with warning below critical (maximum 100%), and apply only to servers owned by the mapped ProxOS account. Run only one backend replica with the same bot token; this first implementation does not coordinate polling across replicas. Restrict outbound access to `api.telegram.org`, protect the bot token and environment file, and revoke/rotate the token through BotFather if it is exposed.
