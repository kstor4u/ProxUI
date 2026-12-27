#!/usr/bin/env bash
set -Eeuo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script="$script_dir/check-proxmox-tls-preprod.sh"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT
mkdir -p "$tmp_dir/bin"
: > "$tmp_dir/ca.pem"

fail() {
  printf 'FAIL: %s\n' "$1" >&2
  exit 1
}

expect_failure() {
  local label="$1"
  shift
  if PATH="$tmp_dir/bin:$PATH" bash "$script" "$@" >/dev/null 2>&1; then
    fail "$label unexpectedly succeeded"
  fi
}

cat > "$tmp_dir/bin/timeout" <<'STUB'
#!/usr/bin/env bash
set -Eeuo pipefail
printf '%s\n' "$@" > "$TLS_ARGS_CAPTURE"
exit "${TLS_STUB_STATUS:-0}"
STUB
chmod +x "$tmp_dir/bin/timeout"
export TLS_ARGS_CAPTURE="$tmp_dir/args.txt"

expect_failure "DNS hostname" proxmox.example "$tmp_dir/ca.pem"
expect_failure "IPv6 address" 2001:db8::1 "$tmp_dir/ca.pem"
expect_failure "invalid IPv4" 999.1.1.1 "$tmp_dir/ca.pem"
expect_failure "invalid port" 192.0.2.10 "$tmp_dir/ca.pem" 70000
expect_failure "non-Proxmox API port" 192.0.2.10 "$tmp_dir/ca.pem" 443
expect_failure "missing CA" 192.0.2.10 "$tmp_dir/missing-ca.pem"

PATH="$tmp_dir/bin:$PATH" bash "$script" 192.0.2.10 "$tmp_dir/ca.pem" 8006 >/dev/null
grep -Fxq '15s' "$TLS_ARGS_CAPTURE" || fail "timeout is not bounded"
grep -Fxq 'openssl' "$TLS_ARGS_CAPTURE" || fail "OpenSSL is not invoked"
grep -Fxq 's_client' "$TLS_ARGS_CAPTURE" || fail "OpenSSL TLS client is not invoked"
grep -Fxq -- '-verify_ip' "$TLS_ARGS_CAPTURE" || fail "IP-SAN verification is missing"
grep -Fxq '192.0.2.10' "$TLS_ARGS_CAPTURE" || fail "target IPv4 is not passed"
grep -Fxq -- '-verify_return_error' "$TLS_ARGS_CAPTURE" || fail "certificate errors are not fatal"
grep -Fxq -- '-CAfile' "$TLS_ARGS_CAPTURE" || fail "trusted CA is not passed"
if grep -Fxq -- '-servername' "$TLS_ARGS_CAPTURE"; then fail "unexpected DNS SNI option"; fi

if TLS_STUB_STATUS=1 PATH="$tmp_dir/bin:$PATH" bash "$script" 192.0.2.10 "$tmp_dir/ca.pem" >/dev/null 2>&1; then
  fail "TLS handshake failure was accepted"
fi

printf 'PASS: TLS preproduction check argument validation\n'
