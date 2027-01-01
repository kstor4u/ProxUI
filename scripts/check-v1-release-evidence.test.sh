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
Candidate version: v1.0.0-rc.1
Source repository: https://github.com/kstor4u/ProxUI
Candidate date (UTC): 2026-12-30
Release owner: release-owner
Previous supported version: v0.9.0
Proposed deployment environment identifier (non-secret): disposable-vm-01
Reviewer identity and organization: independent-reviewer / Example Security
Review date: 2026-12-30
Review scope / commit range: candidate SHA
Report reference (store the report in the approved restricted location; do not paste secrets here): vault://proxui/security/review
Findings summary and disposition: No unresolved findings; accepted risks are documented in the attached report.
Environment: disposable-proxmox
Proxmox VE exact version/build: 9.2.0
Node versions: pve-test-01
Guest types and IDs used: qemu/9001, lxc/9002
TLS certificate issuer / SAN profile: Test CA / IP SAN
Proxmox CA fingerprint (never include private keys): sha256:test-fingerprint
Validation date and operator: 2026-12-30 / operator-1
Disposable environment identifier: proxui-v1-rc
Operator: operator-1
Date: 2026-12-30
Decision owner: independent-release-owner
Decision timestamp (UTC): 2026-12-30T12:00:00Z
Evidence bundle location: vault://proxui/v1/candidate
Evidence bundle SHA-256: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
Conditions / accepted risks: None beyond the items recorded in the attached report.
EOF
bash "$checker" "$tmp/approved.md" "$sha" >/dev/null

ln -s "$tmp/approved.md" "$tmp/approved-symlink.md"
if bash "$checker" "$tmp/approved-symlink.md" "$sha" >/dev/null 2>&1; then
  echo "Expected a symlinked V1 evidence record to fail closed." >&2
  exit 1
fi

# Reject a symlinked ancestor even when the evidence file is regular.
mkdir -p "$tmp/real-parent"
cp "$tmp/approved.md" "$tmp/real-parent/evidence.md"
ln -s "$tmp/real-parent" "$tmp/parent-alias"
if bash "$checker" "$tmp/parent-alias/evidence.md" "$sha" >/dev/null 2>&1; then
  echo "Expected a symlinked evidence ancestor to fail closed." >&2
  exit 1
fi
if bash "$checker" "$tmp/real-parent/../real-parent/evidence.md" "$sha" >/dev/null 2>&1; then
  echo "Expected evidence parent traversal to fail closed." >&2
  exit 1
fi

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

sed '/APPROVED FOR RELEASE/a   -   [X]   **REJECTED** — candidate must not be deployed.' "$tmp/approved.md" > "$tmp/conflicting-decision.md"
if bash "$checker" "$tmp/conflicting-decision.md" "$sha" >/dev/null 2>&1; then
  echo "Expected contradictory final decisions to block release." >&2
  exit 1
fi

sed '/^Findings summary and disposition:/d' "$tmp/approved.md" > "$tmp/no-findings-disposition.md"
if bash "$checker" "$tmp/no-findings-disposition.md" "$sha" >/dev/null 2>&1; then
  echo "Expected missing findings disposition to block release." >&2
  exit 1
fi

sed 's/Decision owner: independent-release-owner/Decision owner:/' "$tmp/approved.md" > "$tmp/no-owner.md"
if bash "$checker" "$tmp/no-owner.md" "$sha" >/dev/null 2>&1; then
  echo "Expected missing decision owner to block release." >&2
  exit 1
fi

sed 's/Reviewer identity and organization: independent-reviewer \/ Example Security/Reviewer identity and organization: Pending reviewer assignment/' "$tmp/approved.md" > "$tmp/pending-reviewer.md"
if bash "$checker" "$tmp/pending-reviewer.md" "$sha" >/dev/null 2>&1; then
  echo "Expected descriptive pending placeholders to block release." >&2
  exit 1
fi

sed 's/Candidate version: v1.0.0-rc.1/Candidate version: [exact release version]/' "$tmp/approved.md" > "$tmp/bracket-placeholder.md"
if bash "$checker" "$tmp/bracket-placeholder.md" "$sha" >/dev/null 2>&1; then
  echo "Expected bracketed template placeholders to block release." >&2
  exit 1
fi

sed 's/Evidence bundle SHA-256: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/Evidence bundle SHA-256: invalid/' "$tmp/approved.md" > "$tmp/no-digest.md"
if bash "$checker" "$tmp/no-digest.md" "$sha" >/dev/null 2>&1; then
  echo "Expected invalid evidence bundle digest to block release." >&2
  exit 1
fi

sed '/^Candidate version:/a Candidate version: pending' "$tmp/approved.md" > "$tmp/duplicate-field.md"
if bash "$checker" "$tmp/duplicate-field.md" "$sha" >/dev/null 2>&1; then
  echo "Expected a duplicated required field to block release." >&2
  exit 1
fi

sed '/^- Full Git commit SHA:/a - Full Git commit SHA: 1123456789abcdef0123456789abcdef01234567' "$tmp/approved.md" > "$tmp/duplicate-sha.md"
if bash "$checker" "$tmp/duplicate-sha.md" "$sha" >/dev/null 2>&1; then
  echo "Expected duplicated candidate SHA fields to block release." >&2
  exit 1
fi

echo "V1 release evidence checker tests passed."
