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
SUBDOMAIN_ALL[PROXUI_SUBDOMAIN]="proxui"

swag_proxy_conf() {
    printf 'server_name %s;\n' "$(sd_fqdns "$1")"
}
auth_protects() { return 1; }

assert_not_published() {
    local output
    output="$(swag_lan_services_conf_blocks)"
    [[ "$output" == *"rm -f /opt/swag/config/nginx/site-confs/proxui.conf"* ]] || {
        echo "Expected ProxUI vhost removal while remote access is disabled." >&2
        exit 1
    }
    [[ "$output" != *"cat > /opt/swag/config/nginx/site-confs/proxui.conf"* ]] || {
        echo "ProxUI vhost was generated while remote access is disabled." >&2
        exit 1
    }
    ! subdomain_hosts cert | grep -qx 'proxui'
}

assert_published() {
    local output
    output="$(swag_lan_services_conf_blocks)"
    [[ "$output" == *"cat > /opt/swag/config/nginx/site-confs/proxui.conf"* ]] || {
        echo "Expected ProxUI vhost generation when remote access is enabled." >&2
        exit 1
    }
    [[ "$output" == *"server_name proxui.example.test;"* ]] || {
        echo "Expected ProxUI hostname in generated vhost." >&2
        exit 1
    }
    subdomain_hosts cert | grep -qx 'proxui'
}

assert_not_published
PROXUI_REMOTE_ACCESS=true
assert_published
echo "ProxUI remote-access opt-in tests passed."
