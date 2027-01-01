#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo "Usage: $0 <release-directory> <tag>" >&2
  exit 2
}

[[ $# -eq 2 ]] || usage
release_dir="$1"
tag="$2"
while [[ "$release_dir" != "/" && "$release_dir" == */ ]]; do
  release_dir="${release_dir%/}"
done
# Check every lexical component before any verifier command follows the path.
# A real final directory is not sufficient if one of its parents is a symlink.
[[ "$release_dir" == /* ]] || release_dir="$PWD/$release_dir"
IFS='/' read -r -a release_components <<< "$release_dir"
current="/"
for component in "${release_components[@]}"; do
  case "$component" in
    ""|".") continue ;;
    "..") echo "Release directory path must not contain '..'." >&2; exit 1 ;;
  esac
  current="${current%/}/$component"
  [[ ! -L "$current" ]] || {
    echo "Symlinked release path components are not allowed." >&2
    exit 1
  }
done
[[ -d "$release_dir" ]] || usage
[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+([+-][0-9A-Za-z.-]+)?$ ]] || usage
command -v cosign >/dev/null 2>&1 || { echo "cosign is required." >&2; exit 1; }
command -v sha256sum >/dev/null 2>&1 || { echo "sha256sum is required." >&2; exit 1; }

archive="ProxUI-${tag}.tar.gz"
sbom="proxui-source-sbom.cdx.json"
identity="https://github.com/kstor4u/ProxUI/.github/workflows/release.yml@refs/tags/${tag}"
issuer="https://token.actions.githubusercontent.com"

for file in "$archive" "$sbom" IMAGE_DIGESTS.txt V1_RELEASE_CANDIDATE_EVIDENCE.md SHA256SUMS SHA256SUMS.sig SHA256SUMS.pem "$sbom.sig" "$sbom.pem" "$archive.sig" "$archive.pem"; do
  [[ ! -L "$release_dir/$file" && -f "$release_dir/$file" && -s "$release_dir/$file" ]] || {
    echo "Missing, non-regular or symlinked release artifact: $file" >&2
    exit 1
  }
done

cosign verify-blob \
  --signature "$release_dir/SHA256SUMS.sig" \
  --certificate "$release_dir/SHA256SUMS.pem" \
  --certificate-identity "$identity" \
  --certificate-oidc-issuer "$issuer" \
  "$release_dir/SHA256SUMS"

(
  cd "$release_dir"
  sha256sum --check SHA256SUMS
)

cosign verify-blob \
  --signature "$release_dir/$sbom.sig" \
  --certificate "$release_dir/$sbom.pem" \
  --certificate-identity "$identity" \
  --certificate-oidc-issuer "$issuer" \
  "$release_dir/$sbom"

cosign verify-blob \
  --signature "$release_dir/$archive.sig" \
  --certificate "$release_dir/$archive.pem" \
  --certificate-identity "$identity" \
  --certificate-oidc-issuer "$issuer" \
  "$release_dir/$archive"

# The digest manifest is intentionally a two-line, closed schema. Reject duplicate
# keys, unknown keys, blank lines and extra records rather than silently selecting
# the first matching value from an ambiguous manifest.
mapfile -t digest_lines < "$release_dir/IMAGE_DIGESTS.txt"
[[ "${#digest_lines[@]}" -eq 2 ]] || { echo "IMAGE_DIGESTS.txt must contain exactly two records." >&2; exit 1; }
[[ "${digest_lines[0]}" =~ ^backend=(ghcr\.io/kstor4u/proxui-backend@sha256:[a-f0-9]{64})$ ]] || { echo "Invalid or misplaced backend image digest record." >&2; exit 1; }
backend_ref="${BASH_REMATCH[1]}"
[[ "${digest_lines[1]}" =~ ^frontend=(ghcr\.io/kstor4u/proxui-frontend@sha256:[a-f0-9]{64})$ ]] || { echo "Invalid or misplaced frontend image digest record." >&2; exit 1; }
frontend_ref="${BASH_REMATCH[1]}"
[[ "$backend_ref" =~ ^ghcr\.io/kstor4u/proxui-backend@sha256:[a-f0-9]{64}$ ]] || { echo "Invalid backend image digest reference." >&2; exit 1; }
[[ "$frontend_ref" =~ ^ghcr\.io/kstor4u/proxui-frontend@sha256:[a-f0-9]{64}$ ]] || { echo "Invalid frontend image digest reference." >&2; exit 1; }

cosign verify --certificate-identity "$identity" --certificate-oidc-issuer "$issuer" "$backend_ref" >/dev/null
cosign verify --certificate-identity "$identity" --certificate-oidc-issuer "$issuer" "$frontend_ref" >/dev/null

echo "Release $tag: checksums, source artifacts, signatures and immutable image digests verified."
