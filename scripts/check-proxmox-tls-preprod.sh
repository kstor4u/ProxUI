#!/usr/bin/env bash
set -Eeuo pipefail

usage() {
  printf 'Usage: %s <proxmox-ipv4> <trusted-ca-file> [port]\n' "${0##*/}" >&2
}

fail() {
  printf 'TLS preproduction check: %s\n' "$1" >&2
  exit 1
}

if [[ $# -lt 2 || $# -gt 3 ]]; then
  usage
  exit 2
fi

host="$1"
ca_file="$2"
port="${3:-8006}"

if ! python3 - "$host" <<'PY'
import ipaddress
import sys
try:
    ipaddress.IPv4Address(sys.argv[1])
except ipaddress.AddressValueError:
    raise SystemExit(1)
PY
then
  fail "une adresse IPv4 littérale est obligatoire (pas de nom DNS)."
fi

if [[ ! "$port" =~ ^[0-9]{1,5}$ ]] || (( 10#$port < 1 || 10#$port > 65535 )); then
  fail "port TCP invalide."
fi

if [[ ! -f "$ca_file" || ! -r "$ca_file" ]]; then
  fail "fichier CA absent ou illisible."
fi

command -v timeout >/dev/null 2>&1 || fail "commande timeout indisponible."
command -v openssl >/dev/null 2>&1 || fail "commande openssl indisponible."

printf 'Vérification TLS Proxmox sur %s:%s (chaîne CA + IP-SAN)…\n' "$host" "$port"
if ! timeout 15s openssl s_client \
  -connect "$host:$port" \
  -verify_ip "$host" \
  -CAfile "$ca_file" \
  -verify_return_error \
  -brief </dev/null; then
  fail "échec de la chaîne de confiance, de l’IP-SAN ou du handshake TLS."
fi

printf 'TLS preproduction check: chaîne de confiance et IP-SAN valides.\n'
