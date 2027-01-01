# Forgejo installable service profile

**Status: design and acceptance contract only. This profile is not an executable installer or a trusted catalog release.**

## Purpose

Provide a self-hosted Git forge for ProxUI-managed homelabs. The first supported profile is a single-instance Forgejo deployment for personal and small-team repositories. CI runners, public multi-tenant hosting, federated hosting and automatic repository migration are out of scope.

## Network boundary

- Serve the web UI and Git-over-HTTPS through the configured reverse proxy with TLS.
- Keep the Forgejo SSH Git endpoint on a private service network or VPN-reachable address. Do not publish the SSH endpoint directly to the public Internet by default.
- Treat web and SSH ports as distinct service endpoints; the preview must show the exact guest port, host binding, protocol and exposure scope.
- Do not modify router, firewall or DNS state automatically. Present required DNS and reverse-proxy changes as an operator-reviewed plan.
- Require a unique external URL and an explicit SSH clone URL before deployment approval.

## Persistent state and secrets

- Persist the Forgejo application data directory, including repositories, attachments, LFS objects, packages and configuration, on an explicitly selected persistent volume.
- If an external database is selected, store its connection material only as owner-scoped secret references. Do not embed credentials in catalog definitions, templates, logs or exports.
- Keep the application secret key, internal token and database credentials in the ProxUI secret system; rotation and recovery procedures must be documented.
- Declare backup coverage for both the database and filesystem data. A database-only backup is not a complete Forgejo backup.
- Require a verified backup before upgrades that change persistent data formats.

## Deployment preview requirements

A trusted template must declare, at minimum:

- Supported guest type and architecture, minimum and recommended CPU, memory and disk.
- Exact image or package identity pinned by immutable digest/version, with publisher and license metadata.
- Web and SSH ports, protocol and exposure scope.
- Persistent data volume and mount path.
- Public web hostname, private/VPN SSH hostname or address, and reverse-proxy/TLS integration.
- Database mode and any dependency, without plaintext credentials.
- Required backup policy, retention expectations and restore prerequisites.
- Upgrade strategy, health checks, rollback limitations and compatibility boundaries.

Preview must report unresolved DNS, TLS, port, storage, dependency and backup requirements. No installation or network mutation may occur merely because a catalog entry or template is trusted.

## Operational acceptance

| Area | Acceptance evidence |
|---|---|
| Initial install | Disposable guest deployment completes from an approved immutable template; service becomes healthy |
| Web access | HTTPS works through the configured reverse proxy; direct unencrypted public access is rejected or disabled |
| Git access | Clone, fetch and push succeed over HTTPS; SSH Git operations succeed only from the declared private/VPN scope |
| Isolation | No Docker socket, host root filesystem or unrelated host secrets are mounted into the service |
| Persistence | Reboot/recreate preserves repositories, LFS, attachments, packages and configuration |
| Backup | Application data and database are captured consistently; backup integrity is verified |
| Restore | Restore into an isolated disposable guest recovers repositories and can complete clone/fetch/push checks |
| Upgrade | Supported upgrade path is tested against a disposable copy with a documented rollback or recovery procedure |
| Removal | Preview identifies retained data and external dependencies; destructive removal requires explicit approval |

## Release sequence

1. Add a declarative, unverified Forgejo catalog entry and template with no execution capability.
2. Review and pin the upstream artifact by digest; verify publisher, provenance and license.
3. Implement a dedicated adapter using the existing deployment-preview and approval contracts. Do not add arbitrary shell hooks to catalog metadata.
4. Add unit, property, security and disposable-container integration tests for rendering, secret handling, ports, volumes, upgrade and backup policy.
5. Complete independent security review and disposable Proxmox preproduction validation before enabling installation.

## Explicit non-goals

- No public exposure of the Forgejo SSH endpoint by default.
- No CI runner installation in the first profile.
- No arbitrary custom install scripts or user-supplied shell commands.
- No automatic router configuration, port forwarding or public DNS mutation.
- No claim of backup/restore support until a full application-data restore drill passes.

