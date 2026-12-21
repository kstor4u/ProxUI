# ProxUI

ProxUI is an independent web application for managing Proxmox VE through its API, with a clear, French-first interface for homelabs.

> **Early development:** the MVP foundation is implemented, but this project is not yet production-ready. Review the security and deployment documentation before exposing an instance to any network.

## Stack

- Frontend: Vue 3, TypeScript, Vite, Pinia, Vue Router, PrimeVue, ECharts
- Backend: Node.js, TypeScript, Express, Socket.IO, Zod
- Database: MongoDB and Mongoose
- Tests: Vitest
- Deployment: Docker Compose and Nginx

## Layout

- frontend/ — Vue application and dashboard
- backend/ — authenticated API and Proxmox integration
- deployment/ — container orchestration and reverse proxy baseline
- docs/ — architecture, security and roadmap

## Implemented capabilities

- User login, session management, first-admin bootstrap and admin/user roles
- Per-user Proxmox server registration with encrypted API token secrets
- Proxmox node, QEMU VM, LXC container and storage inventory
- CPU, memory and network metrics with historical RRD charts
- VM/CT configuration summaries with an explicit safe-field allowlist
- Administrator-only start, graceful shutdown and reboot actions
- Proxmox task status, task logs and persisted recent task history
- Administrator audit log for authentication, user and infrastructure operations
- Read-only HIS service status probes through an mTLS agent (administrators only, audited; no install/remove operation is exposed)
- Vue dashboard with French UI, server selection and automatic refresh
- Backend/frontend build and test workflows in GitHub Actions

## Security boundaries

- The browser never connects directly to Proxmox and never receives Proxmox API tokens.
- Proxmox access uses HTTPS, IPv4 literals, explicit port 8006 and PROXMOX_ALLOWED_CIDRS; DNS names and IPv6 are currently unsupported.
- Proxmox API token secrets are encrypted at rest using AES-256-GCM. Keep PROXOS_ENCRYPTION_KEY outside Git and MongoDB.
- Session cookies are HttpOnly and SameSite strict; state-changing browser requests require the configured frontend Origin.
- User administration and infrastructure mutations require a database-backed administrator role.
- Proxmox actions are validated, audited and require explicit confirmation in the UI.
- Arbitrary shell execution and direct root access are not provided.

Read docs/SECURITY.md and docs/ARCHITECTURE.md before deployment.

## Development

Requirements: Node.js 20+, npm 10+, Docker with the Compose plugin.

Install dependencies in each application:

```bash
cd frontend && npm install
cd ../backend && npm install
```

Copy backend/.env.example to backend/.env and configure the required secrets and network allowlist. Configure the frontend environment as documented by its example file. Never commit secrets or production environment files.

Run the frontend and backend in separate terminals using npm run dev in their respective directories.

## Deployment status

The Compose setup is a development-oriented baseline, not a hardened production deployment. Before production use, configure TLS termination, restricted network access, persistent secret management, backups and recovery, container hardening, monitoring and an operational update strategy. MongoDB currently runs as a standalone instance; do not assume multi-document transaction support.

See deployment/README.md.

## Project status

The project is under active development. See docs/ROADMAP.md for completed and outstanding MVP work. CI success verifies builds and automated tests; it does not replace security review or end-to-end testing against a real Proxmox installation.

## License

No license has been selected yet. All rights remain with the copyright holders unless a license is added.

## Installateur Proxmox (HIS)

L'installateur du homelab et son agent mTLS vivent dans [`installer/`](installer/README.md) (anciennement dépôt HIS).
Une seule branche porte l'UI et le script : `main` = production, `preprod` = serveur de préproduction.
Le test `backend/src/services/his/installer-sync.test.ts` vérifie que le catalogue de l'UI reste aligné sur le schéma de l'installateur.
