# Architecture

## Runtime boundaries

The Vue frontend communicates with the ProxUI API over HTTPS (REST) and Socket.IO. The backend owns authentication, authorization, validation, audit logging, persistence and all communication with Proxmox VE.

The browser must never receive Proxmox API credentials and must never call a Proxmox node directly.

## Application modules

- `proxmox`: typed API client, node inventory, validated QEMU/LXC provisioning from active storage, templates and optional ISO boot, guest operations, snapshots, backups and task tracking.
- `his`: optional adapter for selected HIS capabilities; no arbitrary shell execution.
- `monitoring`: polling/streaming, normalization and retention policy.
- `workers`: bounded background jobs for long-running operations.
- `telegram`: optional long-polling bot adapter with ProxUI account mapping and role-checked commands.

The authenticated `GET /api/proxmox/overview` endpoint aggregates read-only node, VM, container, CPU and memory summaries for the current user's registered servers. It limits per-request concurrency and returns partial results when a node is unavailable; it never includes Proxmox credentials or guest configuration.

Telegram storage alerts use one subscription per mapped ProxUI account. Warning and critical thresholds are configurable through the private bot chat and apply only to servers owned by that account.

## HIS installer boundary

The canonical HIS source lives in `installer/` in this repository. The modular Bash files and `MANIFEST` remain the editable source; `build.sh` creates the legacy monolithic installer in the same order. Keep the existing shell loading semantics and local installer interface compatible.

ProxUI is the UI/orchestration layer; HIS remains the installation/configuration engine. The UI catalogue is checked against the installer answer schema. Do not duplicate installer business logic in the backend.

The optional HIS agent is a separate mTLS service on the Proxmox host. Its remote protocol currently exposes only a fixed set of read-only status probes. The backend validates target addresses, certificates, response schemas and service capabilities. Install, reconfigure, remove and arbitrary shell execution are not remotely available. Agent installation, certificate provisioning, firewall changes and service activation are separate operational steps and remain gated by `installer/docs/HIS_AGENT_PREPROD_VALIDATION.md`.

The former standalone HIS repository is historical only. New development must happen in `ProxUI/installer/`.

## Host network boundary

The first host-network tranche is implemented as optional, read-only interface and NetworkManager diagnostics. A separate, unprivileged systemd agent on the Linux ProxUI host connects to the Express API through a narrowly scoped Unix socket. The frontend and backend expose the result to administrators only. The Compose overlay remains disabled by default until the exact host profile has passed the disposable-VM validation and security review. Wi-Fi scanning or changes, captive portal interaction, VPNs and routes are not implemented.

The security boundaries and phased delivery gates are documented in [Host network management](HOST_NETWORK_DESIGN.md) and [the disposable VM validation procedure](HOST_NETWORK_VM_VALIDATION.md).

## Data

MongoDB stores application users, server connection metadata, encrypted credentials, preferences, task history and audit events. High-frequency metrics should not be persisted indefinitely at raw sampling frequency.

## Security

Use least-privilege Proxmox API tokens, encryption at rest with keys kept outside MongoDB, strict input schemas, per-action authorization, audit logs, TLS and explicit confirmation for disruptive actions. The optional Telegram adapter maps Telegram IDs to ProxUI accounts and re-checks current roles before every command.
