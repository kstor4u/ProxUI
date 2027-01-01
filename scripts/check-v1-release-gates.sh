#!/usr/bin/env bash
set -euo pipefail

tag="${1:-v1.0.0}"
roadmap="${2:-docs/ROADMAP_V10_V1.md}"
[[ "$tag" =~ ^v([0-9]+)\.[0-9]+\.[0-9]+([+-][0-9A-Za-z.-]+)?$ ]] || {
  echo "Invalid release tag: $tag" >&2
  exit 2
}
major="${BASH_REMATCH[1]}"
assert_safe_regular_file_path() {
  local raw_path="$1"
  local label="$2"
  local absolute="$raw_path"
  [[ "$absolute" == /* ]] || absolute="$PWD/$absolute"
  local IFS='/'
  local -a components
  read -r -a components <<< "$absolute"
  local current="/"
  local component
  for component in "${components[@]}"; do
    case "$component" in
      ""|".") continue ;;
      "..") echo "$label path must not contain '..'." >&2; return 1 ;;
    esac
    current="${current%/}/$component"
    [[ ! -L "$current" ]] || {
      echo "$label path contains a symlinked component." >&2
      return 1
    }
  done
  [[ -f "$absolute" ]] || {
    echo "$label path is not a regular file." >&2
    return 1
  }
}

if (( major < 1 )); then
  echo "V1.0 roadmap gates do not apply to $tag."
  exit 0
fi
assert_safe_regular_file_path "$roadmap" "V1.0 roadmap" || exit 2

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
