# Deployment

The Compose stack is a hardened single-host starting point, not a complete production platform. It keeps MongoDB private to the Compose network, does not publish the backend port, runs both the API and frontend as unprivileged users, adds health checks, drops unnecessary frontend capabilities, and binds the frontend to host loopback.

## Requirements

- Docker Engine with the Compose plugin
- A dedicated host or VM for ProxUI
- A reverse proxy or ingress that terminates HTTPS before exposing the UI

## First installation

1. Copy `backend/.env.example` to `backend/.env`.
2. Generate independent secrets and set them in the environment file:

   ```bash
   openssl rand -base64 48
   openssl rand -base64 32
   ```

   Use the first value for `SESSION_SECRET` and the second for `PROXOS_ENCRYPTION_KEY`. Keep both outside source control and store protected offline recovery copies.
3. Set `NODE_ENV=production` and the exact public HTTPS origin in `FRONTEND_ORIGIN` (scheme and host, with a port only when non-standard).
4. Set `MONGODB_URI=mongodb://mongodb:27017/proxos` for the Compose network.
5. Set `PROXMOX_ALLOWED_CIDRS` to the narrowest management subnet or host ranges required. Do not leave it empty if Proxmox access is expected.
6. Keep `BOOTSTRAP_ADMIN_ENABLED=false` by default. For first-run setup, enable it only for the protected initial setup window, create the first administrator, then immediately disable it and restart the backend.
7. Start the stack from this directory:

   ```bash
   docker compose up -d --build
   docker compose ps
   docker compose logs --tail=100 backend frontend
   ```

The UI is available to a reverse proxy on `127.0.0.1:8080`. Configure that proxy to serve the exact origin configured in `FRONTEND_ORIGIN`, forward WebSocket upgrades for `/socket.io/`, and redirect HTTP to HTTPS. Do not expose the application over plain HTTP to an untrusted network. The backend is reachable only from the Compose network.

## Optional host network diagnostics (read-only)

The host network agent is optional and disabled by default. It supports Linux hosts with systemd and NetworkManager and exposes bounded, read-only diagnostics: interface/connectivity state, protected-route snapshots, VPN tunnel status, and a WireGuard profile preflight that checks proposed routes without staging a profile. It can also request a rate-limited Wi-Fi access-point scan when `HOST_AGENT_WIFI_SCAN_ENABLED=true`; this asks NetworkManager to scan but does not read saved Wi-Fi credentials or modify connection profiles. The UI restricts these operations to administrators. When NetworkManager or the agent is unavailable, endpoints return a bounded unavailable status. Captive-portal state is reported with localized guidance only; ProxUI does not authenticate or bypass the portal.

The agent runs outside Docker as the dedicated unprivileged `proxos-net-agent` service account, using the system D-Bus socket to read NetworkManager status and device properties. Its implemented protocol issues only the documented read calls and has no shell or network-write endpoint. This is not an OS-enforced D-Bus/Polkit restriction: effective rights come from the host policy and must be inspected as described below. Install Node.js 22.12 or newer on the host. Build the package and install its runtime files:

```bash
cd host-agent
npm ci
npm test
npm run build
sudo install -d -o root -g root -m 0755 /opt/proxos/host-agent
sudo cp -R dist package.json package-lock.json /opt/proxos/host-agent/
sudo chown -R root:root /opt/proxos/host-agent
sudo npm ci --omit=dev --prefix /opt/proxos/host-agent
sudo groupadd --system proxos-net-agent
sudo useradd --system --gid proxos-net-agent --home-dir /nonexistent --shell /usr/sbin/nologin proxos-net-agent
sudo cp systemd/proxos-host-agent.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now proxos-host-agent.service
```

systemd creates `/run/proxos-network-agent` as `proxos-net-agent:proxos-net-agent` mode `0750` and `/var/lib/proxos-network-agent` as the private persistent state directory with mode `0700`. The state directory is reserved for host-agent credentials and is not mounted into Docker or exported through the ProxUI API. The service's `UMask=0007` and explicit socket `chmod(0660)` make the socket owned by `proxos-net-agent:proxos-net-agent`; its group write permission allows Unix-socket connections. Keep this group dedicated to the ProxOS backend. The overlay mounts only this directory read-only and adds its numeric GID to the backend container. This prevents filesystem writes through the mount; it does not prevent connecting to the socket. Docker rootless mode or user-namespace remapping may change effective UID/GID access, so verify these permissions on a disposable Linux VM before enabling the overlay.

Then obtain the numeric group ID and start Compose with the optional overlay:

```bash
export PROXOS_NETWORK_AGENT_GID="$(getent group proxos-net-agent | cut -d: -f3)"
docker compose -f deployment/docker-compose.yml -f deployment/docker-compose.host-network.yml up -d --build
```

The overlay grants only the backend a read-only mount of the dedicated runtime directory and the socket group's supplemental GID. It does not mount the D-Bus socket into Docker. The API checks the current persisted user role on each request; the `GET` status endpoint is safe/read-only and therefore does not require mutation CSRF headers. Restart the backend after installing/enabling the host service. If the socket is missing, backend health and normal ProxOS functions remain independent; this diagnostic returns unavailable. Do not grant the service or backend elevated capabilities to make diagnostics work.

The agent uses an explicit NetworkManager D-Bus method/property allowlist, bounded request/response sizes, scan cooldowns and whole-operation timeouts. Wi-Fi scan requests are the only active discovery operation; no connection profile is created, modified or deleted. This is not a D-Bus sandbox: the service account's actual D-Bus/Polkit rights remain those configured by the host. Review those rights on the supported Linux/NetworkManager matrix before enabling the agent; this first tranche does not install a custom D-Bus or Polkit policy.

Before enabling this optional overlay on any host profile, complete the [disposable Linux VM validation procedure](../docs/HOST_NETWORK_VM_VALIDATION.md). It checks exact OS/systemd/NetworkManager and container versions, effective D-Bus/Polkit permissions, host/container UID/GID and socket access (including rootless/user-namespace modes), request rejection, and unchanged network state. The support matrix remains pending until a human records a GO for the exact tested tuple. Do not start Wi-Fi scanning or any write feature before that validation and a separate review.

This is still a non-mutating management boundary: Wi-Fi scanning, VPN status and WireGuard preflight do not configure the host network. Wi-Fi profile management, VPN activation/disconnection and captive-portal authentication remain disabled. The WireGuard transaction journal/watchdog and checkpoint rollback components are not connected to production startup; no tunnel activation or NetworkManager configuration write is exposed. These future write capabilities require a complete rollback/reachability chain, separate review and disposable Linux VM certification.


## Optional HIS status agent over mTLS (read-only)

The ProxUI backend now has an optional mTLS client for the HIS host agent. It is **disabled by default**: leave all `HIS_AGENT_*` values empty until the HIS service, certificates, firewall policy, and live interoperability tests have been reviewed. The current integration permits only the 13 fixed HIS `status` probes. Installation, reconfiguration, removal, arbitrary commands, and HIS modes are not exposed.

The API routes are:
- `GET /api/his/services` — catalogue plus read-only agent availability.
- `POST /api/his/services/:serviceId/status` — administrator-only status request; returns a queued job.
- `GET /api/his/jobs/:jobId` — administrator-only job status/result.

The client accepts only an HTTPS IPv4 literal on port `9443`, requires the target to be inside the explicit `HIS_AGENT_ALLOWED_CIDRS` allowlist, validates the server certificate against the configured CA, and presents its own client certificate. It does not follow redirects. The backend validates the response schema and bounds response size/time.

### Certificate files and Compose overlay

The optional overlay mounts a certificate directory read-only into the backend container. The backend runs as the unprivileged `node` user (UID/GID 1000), so create the directory and files inside the ProxUI CT with that owner:

```bash
install -d -o 1000 -g 1000 -m 0700 /opt/proxui/secrets/his-agent
chown 1000:1000 /opt/proxui/secrets/his-agent/ca.crt \
  /opt/proxui/secrets/his-agent/client.crt \
  /opt/proxui/secrets/his-agent/client.key
chmod 0644 /opt/proxui/secrets/his-agent/ca.crt \
  /opt/proxui/secrets/his-agent/client.crt
chmod 0600 /opt/proxui/secrets/his-agent/client.key
```

Copy certificates into that directory only through a trusted administrative channel. Never commit private keys or place the CA private key on ProxUI. The directory must be owned by UID 1000 and not be writable by other users; the client key must be owned by UID 1000 and mode 0600. The backend rejects symlinks, unsafe file permissions, and files owned by another user.

Set these values in `backend/.env` after the certificates exist (replace the example address with the actual Proxmox host address reachable from the ProxUI CT):

```dotenv
HIS_AGENT_URL=https://<PROXMOX_HOST_IP>:9443
HIS_AGENT_ALLOWED_CIDRS=<PROXMOX_HOST_IP>/32
HIS_AGENT_CA_FILE=/run/secrets/his-agent/ca.crt
HIS_AGENT_CERT_FILE=/run/secrets/his-agent/client.crt
HIS_AGENT_KEY_FILE=/run/secrets/his-agent/client.key
```

On the HIS host, configure `HIS_ALLOWED_CLIENT_CN` to the exact Common Name in `client.crt`. The HIS server certificate must contain the host IP in its IP Subject Alternative Name. The client CA file must trust that server certificate, and the server's client CA must trust the ProxUI client certificate. Use a dedicated CA for this agent rather than a general-purpose machine CA.

Then, from the directory containing the Compose files, start with the optional overlay:

```bash
docker compose -f deployment/docker-compose.yml \
  -f deployment/docker-compose.his-agent.yml up -d --build
```

The overlay is not included in the default deployment. Do not open port 9443 to the Internet; restrict it at the Proxmox host firewall to the ProxUI CT address only. The server source currently defaults to loopback and has no installed systemd service or certificate provisioning automation. Do not set `HIS_AGENT_URL` or expose the listener until that host-side deployment work is complete and validated on a disposable pre-production environment. A successful CI run is not a live mTLS test.

## Backups and recovery

Back up MongoDB and the encryption key together. Without the matching `PROXOS_ENCRYPTION_KEY`, encrypted Proxmox credentials cannot be recovered.

Example logical backup (run from this directory):

```bash
mkdir -p backups
docker compose exec -T mongodb mongodump --db proxos --archive --gzip > "backups/proxos-$(date +%F-%H%M%S).archive.gz"
```

Protect backup files as secrets: they contain user data, sessions, audit records, and encrypted infrastructure credentials. Copy them off-host and apply an appropriate retention policy.

Example restore into a stopped application stack (this replaces data in the target database):

```bash
docker compose stop backend frontend
gzip -dc backups/REPLACE_WITH_BACKUP.archive.gz | docker compose exec -T mongodb mongorestore --drop --archive --gzip
docker compose start backend frontend
```

Test restore procedures on an isolated instance before relying on them. Keep a separate protected recovery copy of the exact encryption key and production environment settings. Do not put backups, `.env` files, or secret material in Git.

## Proxmox guest backups

From a VM or container detail in the dashboard, administrators can list available backup archives on active Proxmox storages that advertise backup content, start a vzdump backup in snapshot mode with Zstandard compression, and restore an archive to a new VM/CT ID. The restore workflow checks that the archive belongs to the selected source guest, refuses an ID already present on the node, and requests unique network identifiers. Operations are tracked as Proxmox tasks and written to the audit log.

These controls are on-demand, not a scheduler or retention manager. Configure and monitor Proxmox storage capacity and backup retention separately. The API token needs the relevant backup, storage-content read, and guest restore permissions; keep the token least-privileged.

## VM and container provisioning

Administrators can create a basic QEMU VM or unprivileged LXC container from the dashboard. The wizard loads active node storages, available LXC templates and ISO images from Proxmox, then submits only a small allowlisted configuration: CPU, memory, disk size, storage, optional QEMU install ISO, bridge, and guest identity. New guests are created stopped; VM IDs are checked across all cluster nodes before submission. No guest password is collected or persisted. Install LXC templates on a template-capable Proxmox storage before creating containers. The Proxmox API token needs the relevant VM/CT allocation, storage allocation/content-read, and network permissions.

This initial provisioning workflow does not yet install an operating system into QEMU VMs, manage cloud-init, or configure advanced hardware. QEMU VMs can optionally boot from a selected ISO (the ISO is attached as a virtual CD-ROM and prioritized in the boot order); without an ISO, they have an empty virtual disk and must be installed/configured separately.

Administrators can edit the bridge, firewall flag and optional VLAN tag of an existing VM/CT network interface from its detail view. Only interfaces already present in the Proxmox configuration are offered; the guest must be stopped. The API validates the interface name and values, changes only those fields on that interface, and records the operation in the audit log. Creating/removing interfaces and advanced network options are not supported.

## Optional Telegram bot

The bot is disabled by default. To enable it, create a bot with BotFather, then set both values in `backend/.env`:

```dotenv
TELEGRAM_BOT_TOKEN=your-bot-token
TELEGRAM_USER_MAP='{"123456789":"admin@example.com","987654321":"user@example.com"}'
```

Replace the numeric keys with the actual Telegram user IDs and the values with existing ProxOS account emails. The bot resolves the account on every command, so the current ProxOS role is always used. Keep the token and mapping private; never commit them. Restart the backend after changing the mapping.

The bot uses outbound HTTPS long polling to `api.telegram.org`; no inbound webhook port is needed. This first version supports one backend replica per bot token. It only responds in private chats.

Commands:
- `/servers` — list servers owned by the mapped ProxOS account.
- `/status SERVER_ID` — Proxmox version and node status.
- `/vms SERVER_ID` — QEMU/LXC inventory.
- `/alerts on|off` — enable or disable storage alerts for the mapped account's servers.
- `/alerts thresholds` — show current thresholds; `/alerts thresholds 75 90` sets warning and critical percentages.
- `/tasks SERVER_ID` — recent ProxOS-tracked tasks.
- `/startvm SERVER_ID NODE qemu|lxc VMID`, `/shutdownvm ...`, `/rebootvm ...` — administrator-only actions.
- `/confirm CODE` — confirm a pending action within 60 seconds; `/cancel CODE` cancels it.

The confirmation code is bound to the Telegram ID and ProxOS account that requested the action. Successful actions are added to task history and the audit log. Restrict outbound network access to the required Proxmox management ranges and `api.telegram.org`.

Storage alert thresholds are stored per ProxOS account and apply to all servers owned by that account. The warning threshold must be an integer from 1 to 99 and the critical threshold must be greater than the warning threshold and at most 100. New subscriptions keep the existing defaults of 80% and 90%; setting thresholds does not enable alerts.

## Operations

- Check readiness with `docker compose ps`; backend health depends on MongoDB and the API health endpoint.
- Review logs with `docker compose logs -f backend frontend mongodb`.
- Update with `git pull` followed by `docker compose up -d --build`; take and verify a backup first.
- Restrict outbound access from the ProxOS host/container to the required Proxmox management networks and infrastructure services.
- Keep Docker, the host OS, MongoDB and Node base images patched. Pin image digests for environments that require reproducible deployments.
- Monitor disk capacity, backup completion, container restarts and authentication failures.

This baseline does not provide automated backup scheduling, off-site replication, disaster-recovery guarantees, or a full host firewall policy. Complete those controls and a security review before production use.
