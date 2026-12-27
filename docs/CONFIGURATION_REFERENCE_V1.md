# ProxUI V1.0 configuration reference

The backend reads configuration from `backend/.env`. Keep that file outside Git, owned by the service administrator and mode `0600`. Compose overrides live in `deployment/.env`. Never place credentials in browser variables, build arguments, image labels or source control.

## Required production settings

| Variable | Purpose | Production guidance |
|---|---|---|
| `NODE_ENV` | Runtime mode | Set to `production`; this enforces an available active encryption key. |
| `SESSION_SECRET` | Signs session cookies | Generate an independent random value of at least 32 characters. |
| `PROXOS_ENCRYPTION_KEY` | Legacy AES-256-GCM key | Generate 32 random bytes, base64-encode, and store an offline recovery copy. |
| `PROXOS_ENCRYPTION_KEYRING_JSON` | Versioned key map | JSON object mapping key IDs to base64-encoded 32-byte keys. Keep every key still needed to decrypt stored data. |
| `PROXOS_ENCRYPTION_ACTIVE_KEY_ID` | Key used for new ciphertext | Must name a key present in the keyring (or the legacy key). |
| `MONGODB_URI` | Backend database connection | Use the private Compose service/network; never publish MongoDB. |
| `FRONTEND_ORIGIN` | Browser origin allowed by the backend | Set the exact HTTPS origin served by the reverse proxy. |
| `PROXMOX_ALLOWED_CIDRS` | Permitted Proxmox destination ranges | Use the narrowest IPv4 CIDRs possible; Proxmox targets must be IPv4 literals on port 8006. |

Generate secrets with:

~~~bash
openssl rand -base64 48  # SESSION_SECRET
openssl rand -base64 32  # PROXOS_ENCRYPTION_KEY
~~~

For a first installation, leave `PROXOS_ENCRYPTION_KEYRING_JSON={}` and `PROXOS_ENCRYPTION_ACTIVE_KEY_ID=legacy`; the legacy key is automatically registered as key ID `legacy`. For staged rotation, configure the old and new keys in the JSON keyring and change the active key ID only after preserving an offline recovery copy. Follow [the production runbook](PRODUCTION_RUNBOOK_V1.md) for the rotation sequence.

## Optional backend settings

| Variable | Purpose | Default / safe state |
|---|---|---|
| `PORT` | Backend HTTP port | `3000` |
| `SESSION_MAX_AGE_MS` | Rolling session lifetime | 24 hours; maximum 7 days |
| `BOOTSTRAP_ADMIN_ENABLED` | Allows initial administrator creation | `false`; disable immediately after bootstrap |
| `PROXMOX_TEST_ENDPOINT_ENABLED` | Enables the isolated test endpoint | `false` |
| `TELEGRAM_BOT_TOKEN` | Telegram notification bot | Empty/disabled |
| `TELEGRAM_USER_MAP` | Maps numeric Telegram IDs to account emails | `{}`; configure together with the bot token |
| `PROXUI_CATALOG_TRUST_KEYS_JSON` | Ed25519 catalog trust keys | `{}`; unverified catalog entries remain untrusted |
| `HIS_VERSION_SOURCE_ALLOWLIST_JSON` | Allowlisted HIS version sources | Empty allowlists |
| `HIS_PREPROD_RUNNER_TRUST_KEYS_JSON` | Ed25519 public keys for trusted disposable HIS evidence runners | `{}`; pre-production attestations are rejected until a trusted runner key is configured |
| `HIS_AGENT_URL` | HIS status/preflight agent endpoint | Empty/disabled |
| `HIS_AGENT_ALLOWED_CIDRS` | Permitted agent destination ranges | Empty |
| `HIS_AGENT_CA_FILE`, `HIS_AGENT_CERT_FILE`, `HIS_AGENT_KEY_FILE` | mTLS trust/client identity files | Empty; required together when the agent URL is configured |
| `HIS_AGENT_V2_PREFLIGHT_ENABLED` | Enables signed read-only V2 preflight | `false` |
| `HIS_AGENT_V2_AUDIENCE`, `HIS_AGENT_V2_KEY_ID`, `HIS_AGENT_V2_SIGNING_KEY_FILE` | V2 request identity/signing configuration | Empty; required only when V2 preflight is enabled |
| `HOST_NETWORK_SOCKET_PATH` | Optional local host-network read-only agent socket | Empty/disabled |

The optional host agent has its own systemd environment and is configured on the Linux host, not in `backend/.env`. Wi-Fi access-point scanning is disabled by default. To enable the bounded scan endpoint, set `HOST_AGENT_WIFI_SCAN_ENABLED=true` in the host agent's systemd environment, then restart `proxos-host-agent.service`. Leave it unset or `false` to keep scanning disabled. This flag does not enable Wi-Fi profile access, connection changes, VPN activation, or captive-portal authentication.

The HIS pre-production runner keyring contains public PEM keys only. Keep the corresponding private keys in a protected disposable validation runner, separate from ProxUI and the Proxmox target. The runner must sign the canonical evidence digest; an administrator cannot substitute an unsigned checklist. See [the HIS pre-production validation procedure](../installer/docs/HIS_AGENT_PREPROD_VALIDATION.md).

## Compose settings

These values belong in `deployment/.env`, not `backend/.env`.

| Variable | Purpose | Default |
|---|---|---|
| `PROXUI_BIND_ADDRESS` | Host address for the frontend listener | `127.0.0.1` |
| `PROXUI_MONGODB_IMAGE` | MongoDB image reference | `mongo:7`; pin a reviewed digest in production |
| `PROXUI_BACKEND_IMAGE` | Backend image reference | `proxui-backend:local`; use the release digest |
| `PROXUI_FRONTEND_IMAGE` | Frontend image reference | `proxui-frontend:local`; use the release digest |

The release workflow publishes immutable backend/frontend digests in `IMAGE_DIGESTS.txt`. MongoDB is an upstream dependency and must be pinned independently to a reviewed official image digest.

## Operational limitations

- The Compose deployment is a single-host baseline, not a high-availability cluster. Put HTTPS termination and ingress restrictions in a maintained reverse proxy/firewall.
- The HIS integration is read-only/status and plan/preview oriented. No remote installation, arbitrary shell or mutating deployment worker is enabled.
- Deployment approval records operator intent; it does not execute a deployment.
- Optional host and HIS agents remain disabled until their individual security and preproduction gates are completed.
- No formal Proxmox version support matrix is declared yet. Validate the target Proxmox release and API capabilities against the compatibility documentation before production adoption.
