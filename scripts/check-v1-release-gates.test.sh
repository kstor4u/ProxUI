#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
checker="$root/scripts/check-v1-release-gates.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

cat > "$tmp/open.md" <<'EOF'
## V1.0 — production readiness
- [x] Completed control
- [ ] Pending independent review
- [x] Inline completed item; [ ] off-host restore pending
## Non-negotiable release invariants
EOF
if bash "$checker" v1.0.0 "$tmp/open.md" >/dev/null 2>&1; then
  echo "Expected an open V1.0 gate to block release." >&2
  exit 1
fi

cat > "$tmp/closed.md" <<'EOF'
## V1.0 — production readiness
- [x] Completed control
- [x] Independent review
## Non-negotiable release invariants
EOF
bash "$checker" v1.0.0 "$tmp/closed.md" >/dev/null

ln -s "$tmp/closed.md" "$tmp/closed-symlink.md"
if bash "$checker" v1.0.0 "$tmp/closed-symlink.md" >/dev/null 2>&1; then
  echo "Expected a symlinked V1.0 roadmap to fail closed." >&2
  exit 1
fi

# Reject a symlinked ancestor even when the roadmap itself is a regular file.
mkdir -p "$tmp/real-parent"
cp "$tmp/closed.md" "$tmp/real-parent/roadmap.md"
ln -s "$tmp/real-parent" "$tmp/parent-alias"
if bash "$checker" v1.0.0 "$tmp/parent-alias/roadmap.md" >/dev/null 2>&1; then
  echo "Expected a symlinked roadmap ancestor to fail closed." >&2
  exit 1
fi
if bash "$checker" v1.0.0 "$tmp/real-parent/../real-parent/roadmap.md" >/dev/null 2>&1; then
  echo "Expected roadmap parent traversal to fail closed." >&2
  exit 1
fi

# Earlier release lines must not be blocked by V1.0-only gates.
bash "$checker" v0.10.0 "$tmp/open.md" >/dev/null

cat > "$tmp/missing.md" <<'EOF'
## Other section
- [ ] Not a V1.0 gate
EOF
if bash "$checker" v1.0.0 "$tmp/missing.md" >/dev/null 2>&1; then
  echo "Expected a missing V1.0 section to fail closed." >&2
  exit 1
fi

cat > "$tmp/empty-section.md" <<'EOF'
## V1.0 — production readiness
No release gates listed.
## Non-negotiable release invariants
EOF
if bash "$checker" v1.0.0 "$tmp/empty-section.md" >/dev/null 2>&1; then
  echo "Expected an empty V1.0 checklist to fail closed." >&2
  exit 1
fi

cat > "$tmp/missing-end.md" <<'EOF'
## V1.0 — production readiness
- [x] Looks complete but section terminator is missing
EOF
if bash "$checker" v1.0.0 "$tmp/missing-end.md" >/dev/null 2>&1; then
  echo "Expected a missing V1.0 section terminator to fail closed." >&2
  exit 1
fi

echo "V1.0 release-gate checker tests passed."
