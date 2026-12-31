#!/usr/bin/env bash
# build.sh : assemble les modules (ordre du MANIFEST) en un script unique sur la sortie standard.
#   ./build.sh > proxmox-homelab-install-vX.Y.Z.sh && chmod +x proxmox-homelab-install-vX.Y.Z.sh
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

modules=()
declare -A seen=()
while IFS= read -r mod || [[ -n "$mod" ]]; do
    [[ -z "$mod" || "${mod:0:1}" == "#" ]] && continue
    if [[ "$mod" == /* || "$mod" == *..* || ! "$mod" =~ ^[A-Za-z0-9._/-]+$ ]]; then
        echo "Chemin de module invalide dans MANIFEST : $mod" >&2
        exit 1
    fi
    if [[ -n "${seen[$mod]:-}" ]]; then
        echo "Module déclaré plusieurs fois dans MANIFEST : $mod" >&2
        exit 1
    fi
    if [[ ! -f "$mod" ]]; then
        echo "Module absent du MANIFEST : $mod" >&2
        exit 1
    fi
    seen["$mod"]=1
    modules+=("$mod")
done < MANIFEST

[[ "${#modules[@]}" -gt 0 ]] || { echo "MANIFEST ne contient aucun module." >&2; exit 1; }
for mod in "${modules[@]}"; do
    cat "$mod"
done
