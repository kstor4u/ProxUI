# ProxUI V1.0 release checklist

This procedure is intentionally operator-driven. Creating a Git tag publishes release artifacts; do not tag a branch head or an unreviewed commit.

## 1. Select and sign the release commit

1. Merge all intended changes into `main`.
2. Confirm the working tree is clean and the exact `main` commit is the reviewed release candidate.
3. Confirm every required CI job succeeded for that exact commit SHA: workflow lint, frontend, backend, host-agent, HIS-agent, dependency audit and container/Compose validation.
4. Create an annotated, signed tag on that exact commit:

~~~bash
git fetch origin
git checkout --detach origin/main
git status --short
git rev-parse HEAD
git tag -s v1.0.0 -m "ProxUI v1.0.0"
git tag -v v1.0.0
git push origin v1.0.0
~~~

Use the release version approved by the maintainers; do not reuse an existing tag. Keep the signing key offline and publish the signing-key fingerprint through a separately trusted channel.

## 2. Verify publication

The tag workflow waits for successful CI on the exact tagged commit before it builds or publishes. It then:

- Publishes multi-architecture backend and frontend images to GHCR.
- Generates image SBOM/provenance attestations and a CycloneDX source SBOM.
- Signs immutable image digests and release files with keyless Cosign.
- Publishes a source archive, SBOM, `IMAGE_DIGESTS.txt`, checksums and signature/certificate pairs.
- Generates GitHub release notes.
- Requires Gitleaks to find no tracked-source secrets and Trivy to report no fixed HIGH/CRITICAL vulnerabilities in the backend and frontend images.

Download all release assets into one directory and run `bash scripts/verify-release.sh <release-directory> <tag>` with Cosign installed. This verifies the signed checksums, source archive, SBOM and immutable GHCR image signatures. Confirm the GitHub release tag resolves to the same commit SHA that passed CI. Then follow [the production runbook](PRODUCTION_RUNBOOK_V1.md).

## 3. Evidence bundle required for the exact candidate

Freeze the code candidate first. Complete and approve the evidence record in a subsequent commit on `main`, naming the frozen candidate's full SHA. The release workflow reads the evidence record from `main` and verifies that it matches the tagged code commit; this avoids the impossible requirement for a commit to contain its own SHA.

Complete one [V1.0 release-candidate evidence record](V1_RELEASE_CANDIDATE_EVIDENCE.md) for the exact full commit SHA. Attach release-specific evidence for all of the following:

- [ ] Proxmox API resilience CI and fault-injection results for timeout, disconnect, malformed response and service unavailability.
- [ ] Encrypted off-host MongoDB backup, matching SHA-256 checksum, independent retention controls and successful isolated restore with application-level checks.
- [ ] Proxmox TLS positive/negative matrix for the exact host IP, trust chain, certificate validity and IP subjectAltName, including renewal and redirect rejection.
- [ ] Independent security review covering authentication, session/CSRF controls, owner isolation, secret lifecycle, Proxmox TLS and HIS mTLS/replay protection.
- [ ] Clean installation, supported upgrade, rollback and MongoDB migration/recovery idempotency evidence.
- [ ] Source and image SBOMs, provenance, immutable image digests, checksums and Cosign verification output.

Unknown, missing or failed evidence means **NO-GO**. A documentation checklist or green CI alone is not evidence that a disposable Proxmox exercise, off-host restore or independent security review has passed.

## 4. Production approval gate

Do not deploy merely because the release workflow succeeded. Before production:

- Complete the independent security review and record findings/accepted risks.
- Review the [Proxmox support matrix](PROXMOX_SUPPORT_MATRIX_V1.md); publish exact certified Proxmox builds only when a release-specific validation record is attached.
- Complete clean-install, supported-upgrade, rollback and MongoDB restore drills on a disposable environment.
- Review the exact release digests, configuration changes, migration behavior, backup freshness and rollback plan.
- Confirm the Proxmox target ranges and ingress/egress firewall rules.
- Obtain explicit operator approval for the exact production change window.

Remote mutating HIS/application deployment remains disabled. No release tag or CI result overrides the separate preproduction, security-review and human-GO gates.
