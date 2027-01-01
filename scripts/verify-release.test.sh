#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin" "$tmp/release"
cat > "$tmp/bin/cosign" <<'MOCK'
#!/usr/bin/env bash
exit 0
MOCK
chmod +x "$tmp/bin/cosign"
export PATH="$tmp/bin:$PATH"

release="$tmp/release"
tag="v1.0.0"
archive="ProxUI-${tag}.tar.gz"
sbom="proxui-source-sbom.cdx.json"
printf 'archive\n' > "$release/$archive"
printf '{"bomFormat":"CycloneDX"}\n' > "$release/$sbom"
printf 'evidence\n' > "$release/V1_RELEASE_CANDIDATE_EVIDENCE.md"
for artifact in "$release/SHA256SUMS.sig" "$release/SHA256SUMS.pem" "$release/$sbom.sig" "$release/$sbom.pem" "$release/$archive.sig" "$release/$archive.pem"; do
  printf 'mock signature or certificate\n' > "$artifact"
done
backend="ghcr.io/kstor4u/proxui-backend@sha256:$(printf 'a%.0s' {1..64})"
frontend="ghcr.io/kstor4u/proxui-frontend@sha256:$(printf 'b%.0s' {1..64})"

write_checksums() {
  (cd "$release" && sha256sum "$archive" "$sbom" V1_RELEASE_CANDIDATE_EVIDENCE.md IMAGE_DIGESTS.txt > SHA256SUMS)
}
expect_rejected() {
  local label="$1"
  if bash "$root/scripts/verify-release.sh" "$release" "$tag" >/dev/null 2>&1; then
    echo "Expected verifier to reject $label." >&2
    exit 1
  fi
}

printf 'backend=%s\nfrontend=%s\n' "$backend" "$frontend" > "$release/IMAGE_DIGESTS.txt"
write_checksums
bash "$root/scripts/verify-release.sh" "$release" "$tag" >/dev/null

printf 'backend=%s\nbackend=%s\n' "$backend" "$backend" > "$release/IMAGE_DIGESTS.txt"
write_checksums
expect_rejected "duplicate backend records"

printf 'backend=%s\nfrontend=%s\nunknown=value\n' "$backend" "$frontend" > "$release/IMAGE_DIGESTS.txt"
write_checksums
expect_rejected "unknown or extra records"

printf 'frontend=%s\nbackend=%s\n' "$frontend" "$backend" > "$release/IMAGE_DIGESTS.txt"
write_checksums
expect_rejected "reordered records"

printf 'backend=%s\nfrontend=%s\n' "$backend" "$frontend" > "$release/IMAGE_DIGESTS.txt"
printf '\n' >> "$release/IMAGE_DIGESTS.txt"
write_checksums
expect_rejected "blank extra record"

# Reject symlinked artifacts even when their targets have valid checksums.
printf 'outside archive\n' > "$tmp/outside-archive"
rm "$release/$archive"
ln -s "$tmp/outside-archive" "$release/$archive"
write_checksums
expect_rejected "symlinked release archive"
rm "$release/$archive"
printf 'archive\n' > "$release/$archive"

# The release directory itself must be a real directory, not a symlink.
mv "$release" "$tmp/actual-release"
ln -s "$tmp/actual-release" "$release"
if bash "$root/scripts/verify-release.sh" "$release/" "$tag" >/dev/null 2>&1; then
  echo "Expected verifier to reject a symlinked release directory with a trailing slash." >&2
  exit 1
fi
rm "$release"
mv "$tmp/actual-release" "$release"

# Reject a symlinked ancestor even when the final release directory is real.
mkdir -p "$tmp/real-parent"
mv "$release" "$tmp/real-parent/release"
ln -s "$tmp/real-parent" "$tmp/release-parent-alias"
release="$tmp/release-parent-alias/release"
expect_rejected "symlinked release directory ancestor"

# Reject lexical traversal rather than silently normalising it.
if bash "$root/scripts/verify-release.sh" "$tmp/real-parent/../real-parent/release" "$tag" >/dev/null 2>&1; then
  echo "Expected verifier to reject a release path containing '..'." >&2
  exit 1
fi

echo "Release verifier strict manifest and path tests passed."
