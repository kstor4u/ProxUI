###############################################################################
#                         PROXUI (CT LXC dédié)                              #
###############################################################################

# ProxUI tourne dans un CT non privilégié avec Docker imbriqué. Il communique
# avec Proxmox par l'API HTTPS ; aucun socket Docker ni accès root hôte n'est monté.
# L'interface est publiée uniquement derrière SWAG (HTTPS).

create_proxui_ct() {
    if pct status "$PROXUI_ID" >/dev/null 2>&1; then
        warn "CT ProxUI ${PROXUI_ID} existe déjà : synchronisation des gestionnaires privés et des certificats."
        reconfigure_proxui
        return 0
    fi

    [[ -n "$PROXUI_SUBDOMAIN" ]] || die "PROXUI_SUBDOMAIN doit être défini pour fournir HTTPS via SWAG."
    [[ "$ENABLE_SWAG" == "true" ]] || die "ProxUI nécessite SWAG actif pour terminer TLS. Active ENABLE_SWAG."
    [[ -n "$DOMAIN" ]] || die "DOMAIN doit être défini pour ProxUI."

    download_debian_lxc_template
    info "Création du CT ProxUI ${PROXUI_ID} (non privilégié)..."
    pct create "$PROXUI_ID" "$DOWNLOADED_TEMPLATE" \
        --hostname "$PROXUI_HOSTNAME" --cores "$PROXUI_CORES" \
        --memory "$PROXUI_MEMORY" --swap 1024 \
        --rootfs "${GUEST_STORAGE}:${PROXUI_DISK%G}" \
        --net0 "name=eth0,bridge=${PRIVATE_BRIDGE},firewall=1,gw=${PROXUI_GATEWAY},ip=${PROXUI_IP}" \
        --unprivileged 1 --features "nesting=1" --onboot 1 --password "$ROOT_PASSWORD"
    pct start "$PROXUI_ID"
    pct_wait_for_network "$PROXUI_ID"
    deploy_proxui_ssh_api

<<<<<<< main
    local work env_file session_secret encryption_key gateway_token origin wg_api_token wg_manager_url wg_ca_file ssh_api_token ssh_manager_url manager_ca_file
=======
    local work env_file session_secret encryption_key gateway_token origin
>>>>>>> preprod
    work="$(mktemp -d)"
    env_file="${work}/proxui.env"
    session_secret="$(openssl rand -base64 48)"
    encryption_key="$(openssl rand -base64 32)"
<<<<<<< main
    gateway_token="$(openssl rand -hex 32)"
    wg_api_token=""
    wg_manager_url=""
    wg_ca_file=""
    ssh_api_token="$(sed -n 's/^SSH_API_TOKEN=//p' /etc/proxui/ssh-api.env | tr -d '\r\n')"
    [[ "$ssh_api_token" =~ ^[a-f0-9]{64}$ ]] || die "Gestionnaire SSH ProxUI : jeton absent ou invalide."
    ssh_manager_url="https://${PRIVATE_GW}:8766"
    manager_ca_file="${work}/manager-ca.pem"
    : > "$manager_ca_file"
    cat /etc/proxui/ssh-api.crt >> "$manager_ca_file"
    if [[ "${ENABLE_WIREGUARD:-false}" == "true" ]] && pct status "${WG_ID}" >/dev/null 2>&1; then
        wg_api_token="$(pct exec "${WG_ID}" -- bash -lc "sed -n 's/^WG_API_TOKEN=//p' /etc/wireguard/proxui-api.env" 2>/dev/null | tr -d '\r\n')"
        if [[ "$wg_api_token" =~ ^[a-f0-9]{64}$ ]]; then
            wg_manager_url="https://${WG_IP%%/*}:8765"
            wg_ca_file="${work}/wg-manager-ca.pem"
            pct pull "${WG_ID}" /etc/wireguard/proxui-api.crt "$wg_ca_file" || die "WireGuard : certificat TLS du gestionnaire introuvable."
        else
            warn "WireGuard : jeton de gestion absent ; gestion des appareils indisponible."
        fi
    fi
    if [[ "${PROXUI_REMOTE_ACCESS:-false}" == "true" ]]; then
        origin="https://${PROXUI_SUBDOMAIN}.${DOMAIN}"
    else
        origin="http://${PROXUI_IP%%/*}:${PROXUI_PORT}"
    fi
=======
    gateway_token="$(openssl rand -hex 32)"
    if [[ "${PROXUI_REMOTE_ACCESS:-false}" == "true" ]]; then
        origin="https://${PROXUI_SUBDOMAIN}.${DOMAIN}"
    else
        origin="http://${PROXUI_IP%%/*}:${PROXUI_PORT}"
    fi
>>>>>>> preprod
    cat > "$env_file" <<EOF_ENV
NODE_ENV=production
PORT=3000
MONGODB_URI=mongodb://mongodb:27017/proxos
FRONTEND_ORIGIN=${origin}
<<<<<<< main
FRONTEND_ORIGINS=https://${PROXUI_SUBDOMAIN}.${DOMAIN}
PROXUI_GATEWAY_TOKEN=${gateway_token}
PROXUI_REMOTE_ACCESS_DEFAULT=${PROXUI_REMOTE_ACCESS:-false}
WG_MANAGER_URL=${wg_manager_url}
WG_MANAGER_TOKEN=${wg_api_token}
SSH_MANAGER_URL=${ssh_manager_url}
SSH_MANAGER_TOKEN=${ssh_api_token}
NODE_EXTRA_CA_CERTS=/run/secrets/manager-ca.pem
=======
FRONTEND_ORIGINS=https://${PROXUI_SUBDOMAIN}.${DOMAIN}
PROXUI_GATEWAY_TOKEN=${gateway_token}
PROXUI_REMOTE_ACCESS_DEFAULT=${PROXUI_REMOTE_ACCESS:-false}
>>>>>>> preprod
SESSION_SECRET=${session_secret}
SESSION_MAX_AGE_MS=86400000
BOOTSTRAP_ADMIN_ENABLED=true
PROXMOX_TEST_ENDPOINT_ENABLED=false
PROXMOX_ALLOWED_CIDRS=${PRIVATE_GW}/32
PROXOS_ENCRYPTION_KEY=${encryption_key}
TELEGRAM_BOT_TOKEN=
TELEGRAM_USER_MAP={}
EOF_ENV
    chmod 600 "$env_file"

    cat > "${work}/install-proxui.sh" <<'EOF_INSTALL'
#!/usr/bin/env bash
set -Eeuo pipefail
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y ca-certificates curl git gnupg
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
. /etc/os-release
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian ${VERSION_CODENAME} stable" > /etc/apt/sources.list.d/docker.list
apt-get update
apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
mkdir -p /opt/proxui/backend
git clone --depth 1 https://github.com/kstor4u/ProxUI.git /opt/proxui/source
cp /root/proxui.env /opt/proxui/source/backend/.env
chmod 600 /opt/proxui/source/backend/.env
mkdir -p /opt/proxui/source/deployment/secrets
: > /opt/proxui/source/deployment/secrets/manager-ca.pem
if [[ -s /root/manager-ca.pem ]]; then cp /root/manager-ca.pem /opt/proxui/source/deployment/secrets/manager-ca.pem; fi
chmod 644 /opt/proxui/source/deployment/secrets/manager-ca.pem
# SWAG atteint l'interface via le réseau privé du CT ; aucun port n'est publié sur Internet directement.
printf 'PROXUI_BIND_ADDRESS=0.0.0.0\n' > /opt/proxui/source/deployment/.env
chmod 600 /opt/proxui/source/deployment/.env
cd /opt/proxui/source/deployment
docker compose up -d --build
docker compose ps
EOF_INSTALL
    pct push "$PROXUI_ID" "$env_file" /root/proxui.env --perms 0600
    if [[ -n "$wg_ca_file" ]]; then cat "$wg_ca_file" >> "$manager_ca_file"; fi
    pct push "$PROXUI_ID" "$manager_ca_file" /root/manager-ca.pem --perms 0644
    pct push "$PROXUI_ID" "${work}/install-proxui.sh" /root/install-proxui.sh
    pct exec "$PROXUI_ID" -- chmod 700 /root/install-proxui.sh
    rm -rf "$work"
    pct exec "$PROXUI_ID" -- bash /root/install-proxui.sh \
        || die "Installation ProxUI échouée. Diagnostic : pct exec ${PROXUI_ID} -- bash -lc 'cd /opt/proxui/source/deployment && docker compose logs --tail=100'."

    info "ProxUI installé dans le CT ${PROXUI_ID}. URL HTTPS prévue : ${origin}"
    info "Le premier compte administrateur doit être créé pendant que BOOTSTRAP_ADMIN_ENABLED=true."
    info "Après création, désactive le bootstrap : ./install.sh --run proxui_bootstrap_disable"
    if [[ "$ENABLE_SWAG" == "true" ]]; then
        repair_swag_subdomains || die "ProxUI installé, mais le coupe-circuit SWAG n’a pas pu être provisionné. Accès distant non considéré comme sécurisé."
    fi
    verify_proxui
}

reconfigure_proxui() {
    pct status "$PROXUI_ID" >/dev/null 2>&1 || die "CT ProxUI ${PROXUI_ID} absent."
    pct status "$PROXUI_ID" | grep -q running || pct start "$PROXUI_ID"
<<<<<<< main
    deploy_proxui_ssh_api
    local origin gateway_token public_origin wg_api_token wg_manager_url wg_ca_tmp ssh_api_token ssh_manager_url manager_ca_tmp
    wg_api_token=""
    wg_manager_url=""
    ssh_api_token="$(sed -n 's/^SSH_API_TOKEN=//p' /etc/proxui/ssh-api.env | tr -d '\r\n')"
    [[ "$ssh_api_token" =~ ^[a-f0-9]{64}$ ]] || die "Gestionnaire SSH ProxUI : jeton absent ou invalide."
    ssh_manager_url="https://${PRIVATE_GW}:8766"
    manager_ca_tmp="$(mktemp)"
    cat /etc/proxui/ssh-api.crt > "$manager_ca_tmp"
    if [[ "${ENABLE_WIREGUARD:-false}" == "true" ]] && pct status "${WG_ID}" >/dev/null 2>&1; then
        wg_api_token="$(pct exec "${WG_ID}" -- bash -lc "sed -n 's/^WG_API_TOKEN=//p' /etc/wireguard/proxui-api.env" 2>/dev/null | tr -d '\r\n')"
        [[ "$wg_api_token" =~ ^[a-f0-9]{64}$ ]] || die "WireGuard : jeton de gestion absent ; gestion des appareils non configurée."
        wg_manager_url="https://${WG_IP%%/*}:8765"
        wg_ca_tmp="$(mktemp)"
        pct pull "${WG_ID}" /etc/wireguard/proxui-api.crt "$wg_ca_tmp" || die "WireGuard : certificat TLS du gestionnaire introuvable."
        cat "$wg_ca_tmp" >> "$manager_ca_tmp"
        rm -f "$wg_ca_tmp"
    fi
    pct exec "$PROXUI_ID" -- mkdir -p /opt/proxui/source/deployment/secrets
    pct push "$PROXUI_ID" "$manager_ca_tmp" /opt/proxui/source/deployment/secrets/manager-ca.pem --perms 0644
    rm -f "$manager_ca_tmp"
    public_origin="https://${PROXUI_SUBDOMAIN}.${DOMAIN}"
    if [[ "${PROXUI_REMOTE_ACCESS:-false}" == "true" ]]; then origin="$public_origin"; else origin="http://${PROXUI_IP%%/*}:${PROXUI_PORT}"; fi
    gateway_token="$(pct exec "$PROXUI_ID" -- bash -lc "sed -n 's/^PROXUI_GATEWAY_TOKEN=//p' /opt/proxui/source/backend/.env" 2>/dev/null | tr -d '\r\n')"
    if [[ ! "$gateway_token" =~ ^[a-f0-9]{64}$ ]]; then
        gateway_token="$(openssl rand -hex 32)"
        pct exec "$PROXUI_ID" -- bash -lc "printf '\\nPROXUI_GATEWAY_TOKEN=%s\\n' '$gateway_token' >> /opt/proxui/source/backend/.env"
    fi
    info "ProxUI : synchronisation des origines navigateur, du jeton SWAG et du reverse proxy."
    pct exec "$PROXUI_ID" -- env "FRONTEND_ORIGIN=$origin" "PUBLIC_ORIGIN=$public_origin" "REMOTE_DEFAULT=${PROXUI_REMOTE_ACCESS:-false}" "WG_MANAGER_URL=$wg_manager_url" "WG_MANAGER_TOKEN=$wg_api_token" "SSH_MANAGER_URL=$ssh_manager_url" "SSH_MANAGER_TOKEN=$ssh_api_token" "NODE_EXTRA_CA_CERTS=/run/secrets/manager-ca.pem" bash -lc '
        set -e
        f=/opt/proxui/source/backend/.env
        set_env() { key="$1"; value="$2"; if grep -q "^${key}=" "$f"; then sed -i "s|^${key}=.*|${key}=${value}|" "$f"; else printf "\n%s=%s\n" "$key" "$value" >> "$f"; fi; }
        set_env FRONTEND_ORIGIN "$FRONTEND_ORIGIN"
        set_env FRONTEND_ORIGINS "$PUBLIC_ORIGIN"
        set_env PROXUI_REMOTE_ACCESS_DEFAULT "$REMOTE_DEFAULT"
        set_env WG_MANAGER_URL "$WG_MANAGER_URL"
        set_env WG_MANAGER_TOKEN "$WG_MANAGER_TOKEN"
        set_env SSH_MANAGER_URL "$SSH_MANAGER_URL"
        set_env SSH_MANAGER_TOKEN "$SSH_MANAGER_TOKEN"
        set_env NODE_EXTRA_CA_CERTS "$NODE_EXTRA_CA_CERTS"
        cd /opt/proxui/source/deployment
        docker compose up -d --force-recreate backend
    '
    repair_swag_subdomains || die "ProxUI : mise à jour SWAG échouée ; accès distant non confirmé."
=======
    local origin gateway_token public_origin
    public_origin="https://${PROXUI_SUBDOMAIN}.${DOMAIN}"
    if [[ "${PROXUI_REMOTE_ACCESS:-false}" == "true" ]]; then origin="$public_origin"; else origin="http://${PROXUI_IP%%/*}:${PROXUI_PORT}"; fi
    gateway_token="$(pct exec "$PROXUI_ID" -- bash -lc "sed -n 's/^PROXUI_GATEWAY_TOKEN=//p' /opt/proxui/source/backend/.env" 2>/dev/null | tr -d '\r\n')"
    if [[ ! "$gateway_token" =~ ^[a-f0-9]{64}$ ]]; then
        gateway_token="$(openssl rand -hex 32)"
        pct exec "$PROXUI_ID" -- bash -lc "printf '\\nPROXUI_GATEWAY_TOKEN=%s\\n' '$gateway_token' >> /opt/proxui/source/backend/.env"
    fi
    info "ProxUI : synchronisation des origines navigateur, du jeton SWAG et du reverse proxy."
    pct exec "$PROXUI_ID" -- bash -lc "set -e; f=/opt/proxui/source/backend/.env; sed -i 's|^FRONTEND_ORIGIN=.*|FRONTEND_ORIGIN=${origin}|' \"\$f\"; grep -q '^PROXUI_REMOTE_ACCESS_DEFAULT=' \"\$f\" && sed -i 's|^PROXUI_REMOTE_ACCESS_DEFAULT=.*|PROXUI_REMOTE_ACCESS_DEFAULT=${PROXUI_REMOTE_ACCESS:-false}|' \"\$f\" || printf '\\nPROXUI_REMOTE_ACCESS_DEFAULT=${PROXUI_REMOTE_ACCESS:-false}\\n' >> \"\$f\"; grep -q '^FRONTEND_ORIGINS=' \"\$f\" && sed -i 's|^FRONTEND_ORIGINS=.*|FRONTEND_ORIGINS=${public_origin}|' \"\$f\" || printf '\\nFRONTEND_ORIGINS=${public_origin}\\n' >> \"\$f\"; cd /opt/proxui/source/deployment; docker compose up -d --force-recreate backend"
    repair_swag_subdomains || die "ProxUI : mise à jour SWAG échouée ; accès distant non confirmé."
>>>>>>> preprod
    verify_proxui
}

proxui_update() {
    pct status "$PROXUI_ID" >/dev/null 2>&1 || die "CT ProxUI ${PROXUI_ID} absent."
    pct exec "$PROXUI_ID" -- bash -lc 'mkdir -p /opt/proxui/source/deployment/secrets; [[ -f /opt/proxui/source/deployment/secrets/manager-ca.pem ]] || : > /opt/proxui/source/deployment/secrets/manager-ca.pem; chmod 644 /opt/proxui/source/deployment/secrets/manager-ca.pem; cd /opt/proxui/source && git pull --ff-only && cd deployment && docker compose up -d --build'
    verify_proxui
}

proxui_bootstrap_disable() {
    pct status "$PROXUI_ID" >/dev/null 2>&1 || die "CT ProxUI ${PROXUI_ID} absent."
    pct exec "$PROXUI_ID" -- bash -lc '
        set -e
        f=/opt/proxui/source/backend/.env
        sed -i "s/^BOOTSTRAP_ADMIN_ENABLED=.*/BOOTSTRAP_ADMIN_ENABLED=false/" "$f"
        cd /opt/proxui/source/deployment
        docker compose up -d --force-recreate backend
    '
    info "ProxUI : création du premier administrateur désactivée."
}

proxui_status() {
    pct status "$PROXUI_ID" || return 1
    pct exec "$PROXUI_ID" -- bash -lc 'cd /opt/proxui/source/deployment && docker compose ps'
}

verify_proxui() {
    local code="" url
    if [[ "${PROXUI_REMOTE_ACCESS:-false}" == "true" ]]; then
        url="https://${PROXUI_SUBDOMAIN}.${DOMAIN}/"
    else
        url="http://${PROXUI_IP%%/*}:${PROXUI_PORT}/"
    fi
    for _ in {1..18}; do
        code="$(curl -ksS -o /dev/null -w '%{http_code}' --max-time 5 "$url" 2>/dev/null || true)"
        [[ "$code" =~ ^(200|301|302|307)$ ]] && break
        sleep 5
    done
    if [[ "$code" =~ ^(200|301|302|307)$ ]]; then
        info "ProxUI : interface joignable sur ${url} (HTTP ${code})."
    else
        warn "ProxUI : interface non vérifiée sur ${url} (dernier code : ${code:-aucun}). Vérifie le CT, le pare-feu et ./install.sh --run proxui_status."
    fi
    return 0
}
