#!/usr/bin/env bash
set -euo pipefail

tag="${1:-v1.0.0}"
roadmap="${2:-docs/ROADMAP_V10_V1.md}"
[[ "$tag" =~ ^v([0-9]+)\.[0-9]+\.[0-9]+([+-][0-9A-Za-z.-]+)?$ ]] || {
  echo "Invalid release tag: $tag" >&2
  exit 2
}
major="${BASH_REMATCH[1]}"
if (( major < 1 )); then
  echo "V1.0 roadmap gates do not apply to $tag."
  exit 0
fi
[[ ! -L "$roadmap" && -f "$roadmap" ]] || { echo "V1.0 roadmap not found or is not a regular non-symlink file: $roadmap" >&2; exit 2; }

section="$(awk '
  /^## V1.0 — production readiness$/ { in_section = 1; found = 1; next }
  /^## Non-negotiable release invariants$/ { in_section = 0; found_end = 1 }
  in_section { print }
  END { if (!found || !found_end) exit 3 }
' "$roadmap")" || {
  echo "V1.0 release-gate section is missing." >&2
  exit 2
}

if ! grep -Eq '^[[:space:]]*-[[:space:]]+\[[ xX]\]' <<<"$section"; then
  echo "V1.0 release blocked: no checklist entries found." >&2
  exit 1
fi

if grep -nF '[ ]' <<<"$section"; then
  echo "V1.0 release blocked: mandatory roadmap gates remain unchecked." >&2
  exit 1
fi

echo "V1.0 roadmap gates are all checked for $tag."
