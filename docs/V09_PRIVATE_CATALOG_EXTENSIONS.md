# V0.9 private application catalog extensions

ProxUI private extensions are declarative catalog entries owned by one ProxUI account. They are metadata and review inputs, not executable plugins.

## Ownership and namespaces

- Every catalog entry and deployment template is stored with an immutable owner ID. List, read, trust and template operations always filter by the authenticated owner.
- A private extension should use a stable application ID under the owner's namespace, for example `homelab-paperless-addon` or `local-monitoring-exporter`.
- For entries whose source kind is `local`, use a bounded locator such as `private:homelab-paperless-addon`. The locator is an identity only; it is never interpreted as a filesystem path, URL, shell command or download location.
- A user cannot read, overwrite, trust or promote another owner's entry by guessing its application ID, template ID or version.

## Definition contract

- Use the strict versioned application catalog schema and declarative template schema.
- Allowed data includes version, publisher, license, categories, compatibility, bounded CPU/memory/disk requirements, dependencies, storage classes, bridges, VLAN/firewall declarations, ports and volume mount paths.
- Do not add scripts, shell snippets, arbitrary URLs as source locators, lifecycle hooks, Docker socket access, arbitrary host paths, or executable payloads.
- Secrets are represented only by opaque owner-scoped secret references. Plaintext secret values never belong in a catalog definition, template, digest, audit event or export.

## Trust and promotion

1. Create a private entry as `unverified`; creation never makes it executable.
2. Review publisher, license, source identity, digest, compatibility and dependency graph.
3. Sign the exact schema version, application ID, version and definition digest with an offline Ed25519 signing key.
4. Verify the signature against the server-configured trust keyring. The key ID is not a user-provided trust anchor.
5. Promote only the exact matching digest to `trusted`; changed definitions produce a new digest and require a new signature/review.
6. Mark rejected or withdrawn definitions `rejected` and do not use them in a deployment preview.

Trust is scoped to the owner's catalog record and exact digest. A trusted catalog entry does not authorize installation or remote execution.

## Template promotion

- A deployment template must bind to an exact application version and immutable spec digest.
- Template trust is a separate explicit administrator decision tied to the exact spec digest.
- Parameters are validated against the declarative schema; secret parameters accept opaque references only.
- Dependency resolution must be deterministic and must fail closed on missing, conflicting, cyclic or unsupported definitions.
- Preview approval, if enabled in a later tranche, must re-collect live evidence and compare the exact plan digest before recording a review decision.

## Sharing and export

- Sharing a private extension requires an explicit export by its owner and a separate import/review by the recipient. Database IDs, owner IDs, secret references and private signature material must not be copied as authority.
- Import always creates an unverified record under the recipient's owner scope. The recipient independently reviews and verifies trust.
- No private extension may install, configure, update or remove services by itself.

## Security boundary

Private extensions are data-only. ProxUI's browser never talks directly to Proxmox, and catalog definitions never become shell commands. All installation, reconfiguration, removal and remote mutating adapter paths remain disabled until a separately versioned protocol, disposable pre-production, independent security review and explicit human GO are complete.