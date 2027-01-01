#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
version="$(sed -n 's/^SCRIPT_VERSION="\\([^"]*\\)"/\\1/p' "$root/installer/core/00-config.sh")"
[[ -n "$version" ]] || { echo "Unable to read installer version." >&2; exit 1; }
grep -Fq "(${version})." "$root/installer/README.md" || { echo "Installer README version is stale." >&2; exit 1; }
bash "$root/installer/build.sh" > /dev/null
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
fixture="$tmp/fixture"
outside="$tmp/outside"
mkdir -p "$fixture/core" "$outside"
cp "$root/installer/build.sh" "$fixture/build.sh"
printf '# module one\\n' > "$fixture/core/one.sh"
printf '# module two\\n' > "$fixture/core/two.sh"
printf '# outside module\\n' > "$outside/escape.sh"
printf 'core/one.sh\\ncore/two.sh\\n' > "$fixture/MANIFEST"

bash "$fixture/build.sh" > "$tmp/first.sh"
bash "$fixture/build.sh" > "$tmp/second.sh"
cmp "$tmp/first.sh" "$tmp/second.sh"
grep -Fxq '# module one' "$tmp/first.sh"
grep -Fxq '# module two' "$tmp/first.sh"

expect_rejected() {
  local label="$1"
  if bash "$fixture/build.sh" >/dev/null 2>&1; then
    echo "Expected installer build to reject $label." >&2
    exit 1
  fi
}
printf 'core/one.sh\\ncore/one.sh\\n' > "$fixture/MANIFEST"
expect_rejected "duplicate module"
printf 'core/missing.sh\\n' > "$fixture/MANIFEST"
expect_rejected "missing module"
printf '../outside.sh\\n' > "$fixture/MANIFEST"
expect_rejected "path traversal"
ln -s "$outside/escape.sh" "$fixture/core/file-link.sh"
printf 'core/file-link.sh\\n' > "$fixture/MANIFEST"
expect_rejected "file symlink escaping installer root"
ln -s "$outside" "$fixture/external"
printf 'external/escape.sh\\n' > "$fixture/MANIFEST"
expect_rejected "directory symlink escaping installer root"
printf 'core/one.sh\\n' > "$outside/manifest"
rm "$fixture/MANIFEST"
ln -s "$outside/manifest" "$fixture/MANIFEST"
expect_rejected "symlinked manifest"
rm "$fixture/MANIFEST"
printf 'core/one.sh\\n' > "$fixture/MANIFEST"
: > "$fixture/MANIFEST"
expect_rejected "empty manifest"

echo "Installer manifest validation and reproducible build tests passed."
