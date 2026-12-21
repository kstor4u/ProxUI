# Architecture

## Runtime boundaries

The Vue frontend communicates with the ProxUI API over HTTPS (REST) and Socket.IO. The backend owns authentication, authorization, validation, audit logging, persistence and all communication with Proxmox VE.

The browser must never receive Proxmox API credentials and must never call a Proxmox node directly.

## Initial modules

- `proxmox`: typed API client, node inventory, validated QEMU/LXC provisioning from active storage, templates and optional ISO boot, guest operations, snapshots, backups and task tracking.
- `his`: optional adapter for selected HIS capabilities; no arbitrary shell execution.
- `monitoring`: polling/streaming, normalization and retention policy.
- `workers`: bounded background jobs for long-running operations.
- `telegram`: optional long-polling bot adapter with ProxUI account mapping and role-checked commands.

The authenticated `GET /api/proxmox/overview` endpoint aggregates read-only node, VM, container, CPU and memory summaries for the current user's registered servers. It limits per-request concurrency and returns partial results when a node is unavailable; it never includes Proxmox credentials or guest configuration.

Telegram storage alerts use one subscription per mapped ProxUI account. Warning and critical thresholds are configurable through the private bot chat and apply only to servers owned by that account.

## Proposed host network boundary

Host Wi-Fi, captive portal and VPN management are not implemented. The first stage adds only read-only diagnostics through a separate, unprivileged systemd agent on the Linux ProxUI host, connected to the Express API through a narrowly mounted Unix socket. The design and phased delivery gates are documented in [Host network management](HOST_NETWORK_DESIGN.md). No host network access should be enabled outside the optional read-only diagnostics overlay, and that overlay must remain disabled until disposable-VM validation and a security review are complete.

The authenticated `GET /api/proxmox/overview` endpoint aggregates read-only node, VM, container, CPU and memory summaries for the current user's registered servers. It limits per-request concurrency and returns partial results when a node is unavailable; it never includes Proxmox credentials or guest configuration.

Telegram storage alerts use one subscription per mapped ProxOS account. Warning and critical thresholds are configurable through the private bot chat and apply only to servers owned by that account.

## Data

MongoDB stores application users, server connection metadata, encrypted credentials, preferences, task history and audit events. High-frequency metrics should not be persisted indefinitely at raw sampling frequency.

## Security

Use least-privilege Proxmox API tokens, encryption at rest with keys kept outside MongoDB, strict input schemas, per-action authorization, audit logs, TLS and explicit confirmation for disruptive actions. The optional Telegram adapter maps Telegram IDs to ProxUI accounts and re-checks current roles before every command.
