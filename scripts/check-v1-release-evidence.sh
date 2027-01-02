#!/usr/bin/env bash
set -euo pipefail

evidence="${1:-docs/V1_RELEASE_CANDIDATE_EVIDENCE.md}"
expected_sha="${2:-${GITHUB_SHA:-}}"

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

assert_safe_regular_file_path "$evidence" "V1 evidence record" || exit 2
[[ "$expected_sha" =~ ^[0-9a-f]{40}$ ]] || {
  echo "Expected release commit SHA must be a full 40-character lowercase SHA." >&2
  exit 2
}

sha_field_count="$(awk 'index($0, "- Full Git commit SHA:") == 1 { count++ } END { print count + 0 }' "$evidence")"
if [[ "$sha_field_count" -ne 1 ]] || ! grep -Fxq -- "- Full Git commit SHA: $expected_sha" "$evidence"; then
  echo "V1 release blocked: evidence record must identify the exact release commit exactly once." >&2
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

# A release record cannot approve and reject (or conditionally approve) the same candidate.
if grep -Eq '^[[:space:]]*-[[:space:]]+\[[xX]\][[:space:]]+\*\*(REJECTED|CONDITIONAL)\*\*' "$evidence"; then
  echo "V1 release blocked: the final decision contains a rejection or conditional approval." >&2
  exit 1
fi

required_fields=(
  "Candidate version:"
  "Source repository:"
  "Candidate date (UTC):"
  "Release owner:"
  "Previous supported version:"
  "Proposed deployment environment identifier (non-secret):"
  "Reviewer identity and organization:"
  "Review date:"
  "Review scope / commit range:"
  "Report reference (store the report in the approved restricted location; do not paste secrets here):"
  "Findings summary and disposition:"
  "Environment:"
  "Proxmox VE exact version/build:"
  "Node versions:"
  "Guest types and IDs used:"
  "TLS certificate issuer / SAN profile:"
  "Proxmox CA fingerprint (never include private keys):"
  "Validation date and operator:"
  "Disposable environment identifier:"
  "Operator:"
  "Date:"
  "Decision owner:"
  "Decision timestamp (UTC):"
  "Evidence bundle location:"
  "Evidence bundle SHA-256:"
  "Conditions / accepted risks:"
)
for field in "${required_fields[@]}"; do
  field_count="$(awk -v prefix="$field" 'index($0, prefix) == 1 { count++ } END { print count + 0 }' "$evidence")"
  if [[ "$field_count" -ne 1 ]]; then
    echo "V1 release blocked: required evidence field is missing or duplicated: $field" >&2
    exit 1
  fi
  value="$(awk -v prefix="$field" 'index($0, prefix) == 1 { value = substr($0, length(prefix) + 1); sub(/^[[:space:]]+/, "", value); print value; exit }' "$evidence")"
  normalized_value="${value,,}"
  if [[ -z "$value" || "$normalized_value" == pending* || "$normalized_value" == tbd* || "$value" == *"["* || "$value" == *"]"* || "$normalized_value" == *"todo"* || "$normalized_value" == *"to be completed"* ]]; then
    echo "V1 release blocked: missing or placeholder evidence field: $field" >&2
    exit 1
  fi
done

bundle_digest="$(sed -n 's|^Evidence bundle SHA-256:[[:space:]]*||p' "$evidence" | head -n 1)"
[[ "$bundle_digest" =~ ^[0-9a-f]{64}$ ]] || { echo "V1 release blocked: evidence bundle SHA-256 is missing or invalid." >&2; exit 1; }

echo "V1 release evidence is complete and approved for commit $expected_sha."
