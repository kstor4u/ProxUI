# V0.9 version source collectors

ProxUI currently supports bounded synchronization for two source kinds:

- `github-release`: exact owner/repository entries from the server-configured GitHub repository allowlist.
- `oci-registry`: exact public OCI registry hosts from the server-configured registry host allowlist.

## OCI source identity

Use the form `registry.example/namespace/image:tag`, for example `ghcr.io/acme/paperless:1.4.2`. The registry hostname must appear in the server-owned `registryHosts` allowlist. Ports, arbitrary URLs, userinfo, query strings, fragments, path traversal and redirects are not accepted.

The collector requests only the manifest endpoint over HTTPS. It does not pull layers, create containers, run image code, authenticate to private registries or modify a Proxmox guest. A registry that requires authentication is reported unavailable.

Version evidence prefers the `org.opencontainers.image.version` annotation, then a SemVer tag. For mutable tags such as `latest`, the collector records the immutable SHA-256 manifest digest instead. Digest values are evidence identifiers, not SemVer versions.

## Safety and freshness

- Redirects are rejected.
- Requests have a bounded timeout and response body size.
- Only JSON OCI/Docker schema-v2 manifests are accepted.
- The collector does not accept a URL supplied by the browser.
- Evidence is owner-scoped, timestamped and cached with the policy's maximum age.
- Failed refreshes preserve the last successful observation but mark its freshness/error state; they do not silently replace it.

APT package indexes and service-specific probes remain policy-only until dedicated bounded collectors are added.
