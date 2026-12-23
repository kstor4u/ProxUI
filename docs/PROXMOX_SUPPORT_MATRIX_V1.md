# Proxmox VE support matrix — ProxUI V1.0

This matrix separates API implementation coverage from a certified deployment combination. A Proxmox version is not labelled certified solely because mocked API tests pass. Certification requires a disposable-cluster validation record for the exact ProxUI release, Proxmox build and enabled integration set.

## Compatibility policy

| Proxmox VE family | Policy | Notes |
| --- | --- | --- |
| 8.x | Primary compatibility target | Uses the documented `/api2/json` API surface for inventory, metrics, guest configuration, tasks, storage, snapshots and backups. Exact minor/build certification is a release-owner record. |
| 9.x | Compatibility unknown until recorded | Do not infer support from API similarity. Validate response shapes, permissions, guest/storage operations and TLS behavior before production use. |
| 7.x and earlier | Not in the V1 support target | No compatibility commitment; upgrade Proxmox before relying on V1 behavior. |
| Development/nightly builds | Unsupported | No stable compatibility contract. |

## Feature and access matrix

| Capability | ProxUI path | Required access / constraints | V1 status |
| --- | --- | --- | --- |
| Server connection | HTTPS API on TCP 8006 | IPv4 literal, explicit `PROXMOX_ALLOWED_CIDRS`, valid TLS certificate chain and matching IP SAN; redirects refused | Implemented |
| Inventory | Nodes, QEMU, LXC, storage, network bridges | Read-only API privileges sufficient for the selected resources | Implemented |
| Metrics | Node/guest RRD and status | Read-only API privileges | Implemented |
| Guest configuration | QEMU/LXC configuration reads | Read-only API privileges | Implemented |
| Guest lifecycle | Start, graceful shutdown, reboot | Explicit lifecycle privileges; no arbitrary task or command endpoint | Implemented |
| Guest provisioning | QEMU/LXC create and bounded configuration | Explicit provisioning privileges; capacity and parameter validation; review before mutation | Implemented |
| Snapshots | List/create/delete/restore supported snapshot operations | Snapshot privileges; destructive actions require explicit operator action and audit | Implemented |
| Backups | Inventory/create/restore-to-new-ID and evidence | Backup/restore privileges; restore target is separately identified | Implemented |
| Network changes | Guest bridge/VLAN/firewall configuration | Explicit guest configuration privileges; host network writes are not exposed through the browser | Implemented |
| Host network diagnostics | Optional local host-agent read-only probes | Local Unix socket and separately installed host agent; no remote host shell | Optional, disabled by default |
| HIS status | mTLS agent status/inspect/plan-only | Exact client identity, SAN, allowlist, signed bounded request/receipt | Optional, disabled by default |
| HIS/app installation or removal | Remote mutating adapter | Not enabled; separate disposable preproduction, independent security review and explicit human GO required | Disabled |

## TLS certification evidence gate

The API client uses the configured HTTPS endpoint and the platform TLS verifier; it does not provide a trust-all or certificate-validation bypass. A syntactically valid URL and a mocked API response are not evidence that a Proxmox certificate is trusted. For every release-specific certification record, attach redacted command output or equivalent test evidence for the exact endpoint and certificate presented by the disposable cluster.

Required positive cases:
- [ ] The certificate chain validates to the configured trust anchor.
- [ ] The certificate is within its validity period and its key usage/EKU is appropriate for a TLS server.
- [ ] The endpoint's literal IPv4 address is present as an IP subjectAltName; a DNS SAN or common-name-only match is not a substitute.
- [ ] The certificate is renewed/replaced and the new chain is accepted only when it chains to the configured trust anchor and retains the exact IP SAN.
- [ ] The Proxmox API endpoint remains HTTPS on TCP/8006 and redirects are refused.

Required negative cases:
- [ ] Self-signed/untrusted issuer is rejected.
- [ ] Expired and not-yet-valid certificates are rejected.
- [ ] Missing or mismatched IP SAN is rejected even when the certificate has a matching DNS SAN.
- [ ] A certificate for a different Proxmox IP is rejected.
- [ ] HTTP, alternate ports, hostnames, IPv6 literals and URL userinfo/path/query/fragment are rejected by target validation.
- [ ] A redirect to another host or scheme is refused.

Record the trust-anchor fingerprint, leaf certificate SHA-256 fingerprint, exact Proxmox IP, certificate validity dates, Proxmox build, ProxUI commit/image digests, test operator and UTC date. Never attach a private key or token. If any case is unknown, the endpoint is not certified for that release.

This gate is separate from application compatibility evaluation: `compatible` means declared version/architecture/guest/storage/bridge requirements match known inventory; it does not imply TLS certification or production approval.

## Guest and platform constraints

- Proxmox hosts must use the x86-64 architecture supported by the upstream Proxmox VE distribution.
- QEMU/KVM guests and LXC containers are represented separately; the selected guest type, numeric ID and node are bound into plans and receipts.
- Storage class, bridge, VLAN, guest ID, CPU, memory, disk, volume and port capacity are validated against the server-side inventory snapshot. Missing evidence is unknown and blocks approval.
- The V1 deployment planner does not promise arbitrary guest operating-system compatibility. Application catalog entries must declare their guest type, architecture, resources and dependencies.
- ProxUI does not manage Proxmox cluster quorum, host package upgrades, Ceph lifecycle, SDN fabric changes, physical NIC configuration or arbitrary host files.
- API tokens should be dedicated, least-privilege and scoped to the operations enabled for that account. Do not use root passwords or expose token secrets to the browser.

## Certification record template

For every supported production combination, record:

- ProxUI release tag and immutable backend/frontend image digests.
- Proxmox VE exact version/build, node architecture and cluster topology.
- Enabled feature set and exact API-token privilege profile.
- TLS certificate chain validation and IP SAN result.
- Results for inventory, guest lifecycle, provisioning, storage, snapshot, backup/restore and task visibility.
- Host-agent/HIS-agent state, certificate identities and revocation check where enabled.
- Test date, operator, evidence links, known limitations and rollback result.

Until a completed record is attached to a release, describe the row as a compatibility target, not a certified combination.
