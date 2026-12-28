#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=../core/35-subdomains.sh
source "${ROOT}/core/35-subdomains.sh"
# shellcheck source=../ct/20-swag.sh
source "${ROOT}/ct/20-swag.sh"

ENABLE_PROXUI=true
PROXUI_SUBDOMAIN=proxui
PROXUI_IP=10.10.10.114
PROXUI_PORT=8080
DOCKER_IP=10.10.10.103
HOMEASSISTANT_HTTP_PORT=8123
MONITOR_IP=10.10.10.110
KUMA_PORT=3001
AI_IP=10.10.10.111
AI_WEB_PORT=8080
DOMAIN=example.test
ENABLE_DOCKER=false
ENABLE_MONITOR=false
ENABLE_AI=false
PROXUI_REMOTE_ACCESS=false
PROXUI_GATEWAY_TOKEN=
SUBDOMAIN_ALL[PROXUI_SUBDOMAIN]="proxui"

swag_proxy_conf() {
    printf 'server_name %s;\n' "$(sd_fqdns "$1")"
}
auth_protects() { return 1; }

assert_not_published() {
    local output
    output="$(swag_lan_services_conf_blocks)"
    [[ "$output" == *"rm -f /opt/swag/config/nginx/site-confs/proxui.conf"* ]] || {
        echo "Expected no public ProxUI vhost before the gateway token exists." >&2
        exit 1
    }
    ! subdomain_hosts cert | grep -qx 'proxui'
}

assert_gateway_published() {
    local output
    output="$(swag_lan_services_conf_blocks)"
    [[ "$output" == *"cat > /opt/swag/config/nginx/site-confs/proxui.conf"* ]] || {
        echo "Expected the ProxUI gateway vhost after provisioning its token." >&2
        exit 1
    }
    [[ "$output" == *"auth_request /_proxui_remote_gate;"* ]] || {
        echo "Expected the live access gate in the ProxUI vhost." >&2
        exit 1
    }
    [[ "$output" == *"auth_request off;"* ]] || {
        echo "Expected the internal auth subrequest location to disable recursive auth_request." >&2
        exit 1
    }
    [[ "$output" == *"proxy_read_timeout 3s;"* ]] || {
        echo "Expected a bounded gateway subrequest timeout." >&2
        exit 1
    }
    [[ "$output" == *"gateway-check"* && "$output" == *"$PROXUI_GATEWAY_TOKEN"* ]] || {
        echo "Expected the authenticated gateway subrequest." >&2
        exit 1
    }
    subdomain_hosts cert | grep -qx 'proxui'
}

assert_not_published
PROXUI_GATEWAY_TOKEN="$(printf 'a%.0s' {1..64})"
assert_gateway_published
# Le jeton généré/relus par l'installateur doit être propagé au générateur SWAG
# à la création comme lors d'une reconfiguration ultérieure du CT.
token_assignments="$(grep -Fc 'PROXUI_GATEWAY_TOKEN="$gateway_token"' "${ROOT}/ct/95-proxui.sh")"
[[ "$token_assignments" -ge 2 ]] || {
    echo "Expected the ProxUI gateway token to be propagated during create and reconfigure." >&2
    exit 1
}

echo "ProxUI live remote-access gateway tests passed."
