# ProxUI

ProxUI is a French-first web application for managing a Proxmox VE homelab through the Proxmox API. The repository also contains the HIS homelab installer and its optional read-only mTLS status agent.

> **Development status:** automated builds and tests are active, but this project is not production-ready. A successful CI run does not replace deployment, security and recovery validation on a disposable Proxmox environment.

## Stack

- Frontend: Vue 3, TypeScript, Vite, Pinia, Vue Router, PrimeVue and ECharts
- Backend: Node.js, TypeScript, Express, Socket.IO, Zod
- Database: MongoDB and Mongoose
- Host diagnostics: optional unprivileged TypeScript agent
- HIS installer/agent: modular Bash installer and Python mTLS status agent
- Deployment: Docker Compose and Nginx

## Repository layout

- `frontend/` — Vue application and dashboard
- `backend/` — authenticated API, Proxmox integration and HIS adapter
- `host-agent/` — optional read-only Linux host network diagnostics
- `installer/` — canonical HIS installer, modules, monolith builder, backup-server tools and mTLS status agent
- `deployment/` — container orchestration and optional agent overlays
- `docs/` — architecture, security, validation procedures and roadmap

**Source of truth:** HIS is maintained in `installer/` in this repository. The former standalone `kstor4u/HIS` repository is retained only as a historical reference and must not receive new development.

## Implemented capabilities

### Proxmox management

- User authentication, session management, first-admin bootstrap and admin/user roles
- Per-user Proxmox server registration with encrypted API token secrets
- Multi-server node, QEMU VM, LXC container and storage inventory
- CPU, memory and network metrics with historical RRD charts
- VM/CT configuration summaries with explicit safe-field allowlists
- Administrator-only start, graceful shutdown and reboot actions
- Proxmox task status, task logs and persisted recent task history
- VM/CT creation from validated storage/templates, optional QEMU ISO boot and cluster-wide ID checks
- VM/CT snapshots, backup inventory, backup creation and restore to a new guest ID
- Restricted VM/CT CPU, RAM, name, autostart and network-interface configuration
- Telegram notifications and account-scoped storage alerts

### Application catalog and deployment review

- Versioned, signed catalog trust and declarative VM/CT resource templates
- Server-side deployment previews bound to live Proxmox inventory, catalog/template/policy digests, storage capacity, dependencies and backup evidence
- DNS/TLS requirements are declared and reviewed without claiming to provision or validate external records/certificates
- Owner-scoped approval, revocation, expiry, timeline and JSON/Markdown review exports
- Bounded multi-node batch previews with optional stop-on-first-error; deployment execution remains disabled

### HIS integration

- HIS installer maintained as modular Bash sources under `installer/`
- Reproducible monolithic installer generated from `installer/MANIFEST` by `installer/build.sh`
- UI catalogue checked against the installer answer schema
- Optional mTLS connection from ProxUI to the HIS agent for a fixed allowlist of read-only service status probes
- Agent operations are limited to `status`; install, reconfigure and remove are not remotely exposed
- Agent installation is disabled by default; certificates, firewall and live-host validation require a separate explicit procedure

### Remote access and device credentials

- Optional HTTPS publication through SWAG, disabled by default and controlled by an administrator from the UI; disabling it blocks the public gateway without removing local access.
- WireGuard device profiles with server-generated client credentials, downloadable configuration and QR provisioning, plus peer revocation. Profiles are policy-scoped (LAN, backup, Internet or Tor) and depend on the matching HIS/WireGuard installer configuration.
- WireGuard private client configuration is cleared from the interface after download, when another QR/configuration is opened, and when the device-management panel is left; the server retains the peer configuration until explicit revocation so it can be re-exported.
- Per-device SSH authorization and revocation. ProxUI accepts public keys only; private SSH keys must be generated and retained on the client device. SSH is intended to remain reachable through the private network/VPN, not through the public HTTPS gateway.
- The installer provisions the private, authenticated management endpoints used by ProxUI. Device-management controls remain unavailable when their corresponding host-side manager is not configured.

### Host diagnostics

- Optional read-only Linux host network diagnostics through a dedicated unprivileged agent and Unix socket
- Wi-Fi interface discovery and bounded access-point scans; scans are read-only and rate-limited
- VPN tunnel status and NetworkManager captive-portal state reporting, with localized user guidance
- No Wi-Fi profile secrets are read, no network configuration is changed, and no VPN connection/disconnection or captive-portal authentication is performed

## Security boundaries

- The browser never connects directly to Proxmox and never receives Proxmox API tokens.
- Proxmox access uses HTTPS, IPv4 literals, explicit port 8006 and `PROXMOX_ALLOWED_CIDRS`; DNS names and IPv6 are currently unsupported.
- Proxmox API token and application secrets are encrypted at rest using AES-256-GCM with a versioned keyring. Keep every active/recovery key outside Git, container images and MongoDB.
- Session cookies are HttpOnly and SameSite strict; state-changing browser requests require the configured frontend Origin.
- User administration and infrastructure mutations require a database-backed administrator role.
- Proxmox actions are validated, audited and require explicit confirmation in the UI.
- The HIS agent accepts only mTLS-authenticated, bounded status requests and dispatches fixed local probes; it does not expose a remote shell or arbitrary command interface.
- HIS and host-network agents remain optional and disabled until their dedicated pre-production validation gates pass.

Read `docs/SECURITY.md`, `docs/ARCHITECTURE.md`, `docs/CONFIGURATION_REFERENCE_V1.md`, `docs/PRODUCTION_RUNBOOK_V1.md`, `docs/RELEASE_CHECKLIST_V1.md`, `docs/ADAPTER_PROTOCOL_V2.md` and `installer/docs/HIS_AGENT_PREPROD_VALIDATION.md` before deployment.

## Development

Requirements: Node.js 22.12+, npm 10+, Python 3 and Docker with the Compose plugin. CI and container images use Node.js 22; the optional host agent requires Node.js 22.12 or newer.

Install dependencies in each application:

```bash
cd frontend && npm ci
cd ../backend && npm ci
cd ../host-agent && npm ci
```

Copy `backend/.env.example` to `backend/.env` and configure the required secrets and network allowlist. Configure frontend and optional agent settings as documented by their example files. Never commit secrets or production environment files.

Run frontend and backend in separate terminals using `npm run dev` in their respective directories.

Validate the HIS installer:

```bash
cd installer
./build.sh > /tmp/proxmox-homelab-install.sh
bash -n /tmp/proxmox-homelab-install.sh
python3 -m unittest discover -s agent/tests -v
```

## CI and deployment status

GitHub Actions validates workflow definitions, frontend, backend, host-agent and container builds, dependency audits, HIS Bash syntax, installer manifest/build consistency and HIS agent tests. Tagged releases wait for successful CI on the exact commit before publishing signed artifacts and immutable images.

The Compose setup is a hardened single-host baseline, not a production certification or high-availability platform. Before production use, complete the independent security review and disposable install/upgrade/restore drills, configure TLS termination and restricted network access, and follow the V1 production runbook. MongoDB currently runs as a standalone instance; do not assume multi-document transaction support.

A green CI run does not replace the independent security review, disposable Proxmox certification, off-host restore drill or end-to-end validation required by the V1.0 release gates.

See `deployment/README.md`, `docs/ROADMAP.md`, `docs/ROADMAP_V10_V1.md` and the V1.0 release documents linked above.

## Branch policy

`main` is the canonical integration branch. The `preprod` ref is currently divergent from `main` and must not be assumed to be synchronized or deployed. Reconcile it through an audited integration and CI run before using it as a release candidate. Do not treat either branch as proof that a live installation has been validated.

## License

No license has been selected yet. All rights remain with the copyright holders unless a license is added.
