# Roadmap

## V0.1 — MVP foundation

- [x] Local authentication, session management and first-admin bootstrap
- [x] Database-backed administrator/user authorization
- [x] Add Proxmox servers using scoped API tokens
- [x] Encrypt stored Proxmox credentials at rest (AES-256-GCM)
- [x] Strict Proxmox destination validation and IPv4 CIDR allowlist
- [x] Proxmox node, QEMU VM and LXC inventory
- [x] Storage overview and usage metrics
- [x] CPU, RAM and network metrics with historical RRD charts
- [x] VM/CT configuration summaries with safe-field allowlist
- [x] Confirmed administrator start, graceful shutdown and reboot actions
- [x] Proxmox task status, logs and persisted recent task history
- [x] French-first dashboard and user administration
- [x] Audit trail for authentication, user administration and Proxmox operations
- [x] Backend/frontend automated tests and GitHub Actions CI
- [x] Atomic protection against concurrent last-administrator demotion/deletion
- [x] CSRF protection for cookie-authenticated browser mutations (Origin, custom header and Fetch Metadata)
- [x] Role-based authorization review for every sensitive endpoint
- [ ] End-to-end tests against a disposable Proxmox environment
- [ ] Production TLS termination, firewall policy, automated backups and tested recovery
- [ ] Security review and operational sign-off

## Later

- [x] Multi-server resource overview with owner-scoped access and partial-failure handling
- [ ] Notifications and configurable alerts (Telegram storage thresholds are configurable; node, task and additional notification channels remain outstanding)
- [x] Proxmox VM/CT creation from validated storage/templates, optional QEMU ISO boot, cluster-wide ID checks, task tracking and audit
- [x] Proxmox VM/CT backup inventory, creation and restore to a new VM/CT ID
- [x] Proxmox VM/CT snapshot listing, creation, deletion and rollback API with admin authorization, task tracking and audit trail
- [x] Admin-only VM/CT configuration updates for name, CPU, RAM and autostart, restricted to stopped guests and audited
- [x] Admin-only edits to bridge, firewall and VLAN on an existing VM/CT network interface, restricted to stopped guests and audited
- [ ] More detailed storage and network management (storage operations and broader network configuration remain outstanding)
- [ ] Optional HIS adapter for explicitly supported workflows
- [x] Optional Telegram bot interface with Telegram-ID allowlist, role mapping, confirmation and audit
- [ ] English localization
- [ ] Host Wi-Fi, captive portal and VPN management: architecture defined in [HOST_NETWORK_DESIGN.md](HOST_NETWORK_DESIGN.md); read-only diagnostics implemented as an optional stage, pending disposable-VM validation. Write operations remain separate future stages.
