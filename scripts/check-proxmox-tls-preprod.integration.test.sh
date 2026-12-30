#!/usr/bin/env bash
set -Eeuo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
checker="$root/scripts/check-proxmox-tls-preprod.sh"
tmp="$(mktemp -d)"
server_pid=""

cleanup() {
  if [[ -n "$server_pid" ]]; then
    kill "$server_pid" 2>/dev/null || true
    wait "$server_pid" 2>/dev/null || true
  fi
  rm -rf "$tmp"
}
trap cleanup EXIT

command -v openssl >/dev/null 2>&1 || { echo "OpenSSL is required." >&2; exit 1; }
ip=127.0.0.1
port=8006

openssl req -x509 -newkey rsa:2048 -nodes -days 1 \
  -subj "/CN=ProxUI disposable test CA" \
  -keyout "$tmp/ca.key" -out "$tmp/ca.pem" >/dev/null 2>&1

make_server_cert() {
  local name="$1" san="$2" ca_prefix="${3:-ca}"
  openssl req -new -newkey rsa:2048 -nodes -subj "/CN=$name" \
    -keyout "$tmp/$name.key" -out "$tmp/$name.csr" >/dev/null 2>&1
  cat > "$tmp/$name.ext" <<EOF
basicConstraints=CA:FALSE
keyUsage=digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=$san
EOF
  openssl x509 -req -in "$tmp/$name.csr" -CA "$tmp/$ca_prefix.pem" -CAkey "$tmp/$ca_prefix.key" \
    -CAcreateserial -days 1 -sha256 -extfile "$tmp/$name.ext" \
    -out "$tmp/$name.pem" >/dev/null 2>&1
}

start_server() {
  local name="$1"
  openssl s_server -accept "$ip:$port" -cert "$tmp/$name.pem" -key "$tmp/$name.key" -quiet \
    >"$tmp/server-$name.log" 2>&1 &
  server_pid=$!
  for _ in $(seq 1 50); do
    if (echo >"/dev/tcp/$ip/$port") 2>/dev/null; then return 0; fi
    sleep 0.1
  done
  echo "Disposable TLS server did not start." >&2
  return 1
}

stop_server() {
  if [[ -n "$server_pid" ]]; then
    kill "$server_pid" 2>/dev/null || true
    wait "$server_pid" 2>/dev/null || true
    server_pid=""
  fi
}

make_server_cert valid "IP:$ip"
start_server valid
bash "$checker" "$ip" "$tmp/ca.pem" >/dev/null
stop_server

make_server_cert wrong-ip "IP:127.0.0.2"
start_server wrong-ip
if bash "$checker" "$ip" "$tmp/ca.pem" >/dev/null 2>&1; then
  echo "TLS preflight accepted a certificate with a mismatched IP SAN." >&2
  exit 1
fi
stop_server

openssl req -x509 -newkey rsa:2048 -nodes -days 1 \
  -subj "/CN=Untrusted disposable test CA" \
  -keyout "$tmp/other-ca.key" -out "$tmp/other-ca.pem" >/dev/null 2>&1
make_server_cert wrong-ca "IP:$ip" other-ca
start_server wrong-ca
if bash "$checker" "$ip" "$tmp/ca.pem" >/dev/null 2>&1; then
  echo "TLS preflight accepted a certificate issued by an untrusted CA." >&2
  exit 1
fi
stop_server

echo "PASS: TLS preproduction probe verifies trusted chains and exact IP SANs over real local TLS handshakes."
