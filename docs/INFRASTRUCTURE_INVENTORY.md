Proxmox storage and network inventory

The authenticated endpoint GET /api/proxmox/servers/:id/infrastructure returns a per-node, owner-scoped inventory of Proxmox storage and network interfaces.

Contract:
- The server connection is selected using both its ID and the authenticated owner ID.
- Proxmox API calls are GET-only and use the existing IPv4/CIDR allowlist and encrypted API token.
- Storage records come from the existing node storage API.
- Network records come from the Proxmox node network API and are filtered to a fixed set of descriptive fields.
- Per-node failures are represented as partial results; one unavailable API does not hide the other inventory.
- Responses are Cache-Control: no-store.
- No create/update/delete, bridge changes, storage enable/disable, host networking mutation, or arbitrary command is exposed.

The UI is an inventory and review surface only. Guest network configuration remains in its existing separate, admin-only workflow. Host-level network changes remain out of scope until a recoverable, independently validated procedure exists.
