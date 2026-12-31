#!/usr/bin/env bash
set -euo pipefail

evidence="${1:-docs/V1_RELEASE_CANDIDATE_EVIDENCE.md}"
expected_sha="${2:-${GITHUB_SHA:-}}"

[[ -f "$evidence" ]] || { echo "V1 evidence record not found: $evidence" >&2; exit 2; }
[[ "$expected_sha" =~ ^[0-9a-f]{40}$ ]] || {
  echo "Expected release commit SHA must be a full 40-character lowercase SHA." >&2
  exit 2
}

if ! grep -Fxq -- "- Full Git commit SHA: $expected_sha" "$evidence"; then
  echo "V1 release blocked: evidence record does not identify the exact release commit." >&2
  exit 1
fi

if grep -nF '[ ]' "$evidence"; then
  echo "V1 release blocked: mandatory evidence checklist items remain open." >&2
  exit 1
fi

if ! grep -Fxq -- '- [x] **APPROVED FOR RELEASE** — release artifacts may be published.' "$evidence"; then
  echo "V1 release blocked: the exact candidate has no explicit release approval." >&2
  exit 1
fi

for field in "Decision owner:" "Decision timestamp (UTC):" "Evidence bundle location:"; do
  value="$(sed -n "s/^$field[[:space:]]*//p" "$evidence" | head -n 1)"
  if [[ -z "$value" || "$value" == "Pending" || "$value" == "TBD" ]]; then
    echo "V1 release blocked: missing evidence field: $field" >&2
    exit 1
  fi
done

echo "V1 release evidence is complete and approved for commit $expected_sha."
