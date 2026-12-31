#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
checker="$root/scripts/check-v1-release-evidence.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
sha="0123456789abcdef0123456789abcdef01234567"

cat > "$tmp/approved.md" <<EOF
- Full Git commit SHA: $sha
- [x] Security review completed
- [x] Off-host restore completed
- [x] **APPROVED FOR RELEASE** — release artifacts may be published.
Decision owner: independent-release-owner
Decision timestamp (UTC): 2026-12-30T12:00:00Z
Evidence bundle location: vault://proxui/v1/candidate
EOF
bash "$checker" "$tmp/approved.md" "$sha" >/dev/null

if bash "$checker" "$tmp/approved.md" "1123456789abcdef0123456789abcdef01234567" >/dev/null 2>&1; then
  echo "Expected a candidate SHA mismatch to block release." >&2
  exit 1
fi

sed 's/\[x\] Off-host restore/\[ \] Off-host restore/' "$tmp/approved.md" > "$tmp/pending.md"
if bash "$checker" "$tmp/pending.md" "$sha" >/dev/null 2>&1; then
  echo "Expected pending evidence to block release." >&2
  exit 1
fi

sed 's/APPROVED FOR RELEASE/CONDITIONAL/' "$tmp/approved.md" > "$tmp/conditional.md"
if bash "$checker" "$tmp/conditional.md" "$sha" >/dev/null 2>&1; then
  echo "Expected conditional approval to block release." >&2
  exit 1
fi

sed 's/Decision owner: independent-release-owner/Decision owner:/' "$tmp/approved.md" > "$tmp/no-owner.md"
if bash "$checker" "$tmp/no-owner.md" "$sha" >/dev/null 2>&1; then
  echo "Expected missing decision owner to block release." >&2
  exit 1
fi

echo "V1 release evidence checker tests passed."
