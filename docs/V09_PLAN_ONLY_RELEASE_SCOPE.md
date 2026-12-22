# ProxUI V0.9 release scope

V0.9 closes the catalog, trust, comparison, preview, approval and evidence-review workflow in **plan-only mode**. A reviewed or approved plan is not an execution authorization.

## Included in V0.9

- Owner-scoped application catalog, private data-only extensions, signed provenance and trust promotion.
- Strict declarative templates, dependency/conflict resolution, typed parameters and owner-scoped secret references.
- Fresh Proxmox inventory, capacity and backup evidence bound into deterministic plan digests.
- Live read-only deployment previews, current/desired comparison, effects, risks, rollback boundaries and bounded multi-target preview.
- Admin approval/revocation with digest revalidation, compare-and-set, audit timeline and export.
- HIS/ProxUI catalog comparison, status-only integration and explicit signed-receipt reconciliation.
- Signed target-bound adapter contracts, persistent replay stores and owner-scoped Ed25519 trust-key enrollment, activation, revocation and emergency trust stop.
- Allowlisted GitHub Releases and public OCI manifest version synchronization with cache and freshness.

## Explicitly outside the V0.9 execution boundary

- No remote installer, configuration, update, removal, shell, or agent dispatch is enabled.
- executionAvailable remains false. Approval only records a reviewed plan.
- APT package and service-probe sources remain policy-only; they have no synchronizer.
- DNS/TLS declarations are preview-only. ProxUI does not create DNS records, issue certificates, validate public propagation, or manage external routing.
- Capacity is observational. There is no tenant quota reservation or enforcement.
- Emergency stop revokes ProxUI trust for an adapter instance; stopping its remote systemd service and changing host firewall rules remain separate operator actions.

## V1.0 gates before any remote mutation

1. Complete disposable Proxmox pre-production using the exact supported guest types and adapter build.
2. Verify certificate/key rotation, revocation and emergency-stop behavior end-to-end, including host service and firewall response.
3. Add a separately reviewed, target-bound execution protocol with signed receipts, idempotency, postconditions and explicit recovery.
4. Add quota reservation and DNS/TLS providers only with their own allowlists, freshness, ownership and rollback evidence.
5. Keep execution disabled until every gate is green and an administrator gives an explicit GO.

## Release acceptance

- CI for the exact release commit is green.
- Owner isolation, strict schemas, deterministic digests, stale-evidence invalidation, replay rejection and explicit human reconciliation are covered by tests.
- No preview, approval, catalog definition or signed receipt can trigger a mutating action.