#!/usr/bin/env bash
# Verrou des actions ProxUI et branche suivie, avec un faux CT (aucun Proxmox requis).
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
source "${ROOT}/core/36-server-role.sh"
source "${ROOT}/ct/95-proxui.sh"

work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
mkdir -p "$work/source/backend" "$work/source/deployment" "$work/bin"
env_file="$work/source/backend/.env"
printf '#!/bin/sh\nexit 0\n' > "$work/bin/docker"
chmod +x "$work/bin/docker"

pct() {
    [[ "$1" == status ]] && return 0
    shift 3   # exec <id> --
    local -a args=()
    local a
    for a in "$@"; do args+=("${a//\/opt\/proxui/$work}"); done
    PATH="$work/bin:$PATH" "${args[@]}"
}
info() { printf '%s\n' "$*"; }
warn() { printf '%s\n' "$*"; }
die() { printf '%s\n' "$*" >&2; exit 1; }
PROXUI_ID=114

fail() { echo "$1" >&2; exit 1; }

printf 'A=1\n' > "$env_file"
[[ "$(proxui_mutations_status)" == *VERROUILL* ]] || fail "Sans réglage, les actions doivent être annoncées verrouillées."
proxui_mutations_ensure
grep -qx 'PROXMOX_MUTATIONS_DISABLED=true' "$env_file" || fail "Le réglage manquant doit être ajouté verrouillé."
proxui_mutations_enable >/dev/null
grep -qx 'PROXMOX_MUTATIONS_DISABLED=false' "$env_file" || fail "enable doit déverrouiller."
proxui_mutations_ensure
[[ "$(grep -c '^PROXMOX_MUTATIONS_DISABLED=' "$env_file")" == 1 ]] || fail "Le réglage ne doit pas être dupliqué."
grep -qx 'PROXMOX_MUTATIONS_DISABLED=false' "$env_file" || fail "ensure ne doit pas écraser le choix existant."
proxui_mutations_disable >/dev/null
grep -qx 'PROXMOX_MUTATIONS_DISABLED=true' "$env_file" || fail "disable doit verrouiller."

SERVER_ROLE=preprod; [[ "$(proxui_branch)" == preprod ]] || fail "Préprod : branche preprod attendue."
SERVER_ROLE=prod; [[ "$(proxui_branch)" == main ]] || fail "Production : branche main attendue."
echo "OK"
