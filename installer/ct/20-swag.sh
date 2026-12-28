###############################################################################
#                              SWAG                                           #
###############################################################################

# Conf nginx SWAG des sous-domaines JELLYFIN_SUBDOMAIN -> Jellyfin (affichée sur stdout).
swag_media_conf() {
    cat <<CONF
server {
    listen 443 ssl;
    listen [::]:443 ssl;

    server_name $(sd_fqdns JELLYFIN_SUBDOMAIN);

    include /config/nginx/ssl.conf;

    client_max_body_size 0;

    location / {
        include /config/nginx/proxy.conf;
        include /config/nginx/resolver.conf;
        proxy_pass http://${DOCKER_IP%%/*}:${JELLYFIN_HTTP_PORT};
    }
}
CONF
}

# Noms servis par l'application Node : sous-domaines NODE_SUBDOMAIN, plus le domaine nu si NODE_ROOT_DOMAIN.
swag_node_server_names() {
    local names
    names="$(sd_fqdns NODE_SUBDOMAIN)"
    [[ "${NODE_ROOT_DOMAIN:-false}" == "true" ]] && names+="${names:+ }${DOMAIN}"
    printf '%s' "$names"
}

# Conf nginx SWAG du sous-domaine NODE_SUBDOMAIN -> application Node (CT NODE).
swag_node_conf() {
    cat <<CONF
server {
    listen 443 ssl;
    listen [::]:443 ssl;

    server_name $(swag_node_server_names);

    include /config/nginx/ssl.conf;

    client_max_body_size 100M;

    location / {
        include /config/nginx/proxy.conf;
        include /config/nginx/resolver.conf;
        proxy_pass http://${NODE_IP%%/*}:${NODE_HTTP_PORT};
    }
}
CONF
}

# Répare/valide les confs nginx de SWAG : le proxy.conf des versions récentes définit déjà
# proxy_read_timeout / proxy_send_timeout ; les redéfinir dans une conf de site fait
# refuser nginx ("directive is duplicate") et TOUS les sites tombent en timeout.
# Usage : ./install.sh --run swag_nginx_fix
swag_nginx_fix() {
    info "SWAG : suppression des timeouts en double dans les confs de sites, test et rechargement de nginx..."
    pct exec "$SWAG_ID" -- bash -c '
        docker exec swag sh -c "sed -i -E \"/^[[:space:]]*proxy_(read|send)_timeout[[:space:]]/d\" /config/nginx/site-confs/*.conf" || true
        docker exec swag nginx -t' \
        || die "SWAG : nginx refuse encore la configuration (voir le message ci-dessus ; pct exec ${SWAG_ID} -- docker exec swag nginx -t)."
    pct exec "$SWAG_ID" -- docker restart swag >/dev/null
    info "SWAG : configuration nginx valide, conteneur redémarré."
}

# Conf nginx SWAG de ntfy (notifications) : connexions longues (SSE/WebSocket), sans mise en tampon.
swag_ntfy_conf() {
    cat <<CONF
server {
    listen 443 ssl;
    listen [::]:443 ssl;

    server_name $(sd_fqdns NTFY_SUBDOMAIN);

    include /config/nginx/ssl.conf;

    client_max_body_size 20M;

    location / {
        include /config/nginx/proxy.conf;
        include /config/nginx/resolver.conf;
        proxy_pass http://${MONITOR_IP%%/*}:${NTFY_PORT};
        proxy_buffering off;
        proxy_request_buffering off;
    }
}
CONF
}

# Confs nginx SWAG des serveurs de documents (Collabora / OnlyOffice).
# Pas de "$" ici (heredoc non protégé) : les en-têtes WebSocket viennent de proxy.conf.
swag_collabora_conf() {
    cat <<CONF
server {
    listen 443 ssl;
    listen [::]:443 ssl;

    server_name $(sd_fqdns COLLABORA_SUBDOMAIN);

    include /config/nginx/ssl.conf;

    client_max_body_size 100M;

    location / {
        include /config/nginx/proxy.conf;
        include /config/nginx/resolver.conf;
        proxy_pass http://${DOCKER_IP%%/*}:${COLLABORA_HTTP_PORT};
    }
}
CONF
}

swag_onlyoffice_conf() {
    cat <<CONF
server {
    listen 443 ssl;
    listen [::]:443 ssl;

    server_name $(sd_fqdns ONLYOFFICE_SUBDOMAIN);

    include /config/nginx/ssl.conf;

    client_max_body_size 100M;

    location / {
        include /config/nginx/proxy.conf;
        include /config/nginx/resolver.conf;
        proxy_pass http://${DOCKER_IP%%/*}:${ONLYOFFICE_HTTP_PORT};
    }
}
CONF
}

# Confs nginx des applications Docker (Nextcloud, Sync-in, Immich) : une conf par service, plusieurs noms possibles.
swag_app_conf() {   # $1 = variable de sous-domaine, $2 = port, $3 = taille max du corps
    cat <<CONF
server {
    listen 443 ssl;
    listen [::]:443 ssl;

    server_name $(sd_fqdns "$1");

    include /config/nginx/ssl.conf;

    client_max_body_size $3;

    location / {
        include /config/nginx/proxy.conf;
        include /config/nginx/resolver.conf;
        proxy_pass http://${DOCKER_IP%%/*}:$2;
    }
}
CONF
}

# Conf nginx générique : sous-domaine(s) d'une variable -> http://IP:PORT (WebSocket via proxy.conf de SWAG).
swag_proxy_conf() {   # $1 = variable de sous-domaine, $2 = IP, $3 = port, $4 = taille max du corps, $5 = "authelia" (facultatif)
    local auth_srv="" auth_loc=""
    if [[ "${5:-}" == "authelia" ]]; then
        auth_srv=$'\n'"    include /config/nginx/homelab-authelia-server.conf;"
        auth_loc=$'\n'"        include /config/nginx/homelab-authelia-location.conf;"
    fi
    cat <<CONF
server {
    listen 443 ssl;
    listen [::]:443 ssl;

    server_name $(sd_fqdns "$1");

    include /config/nginx/ssl.conf;

    client_max_body_size ${4:-50M};${auth_srv}

    location / {${auth_loc}
        include /config/nginx/proxy.conf;
        include /config/nginx/resolver.conf;
        proxy_pass http://$2:$3;
        proxy_buffering off;
    }
}
CONF
}

# Reverse proxy ProxUI : le vhost reste présent pour permettre le contrôle à chaud.
# SWAG demande au backend ProxUI si l'accès distant est autorisé à chaque requête.
swag_proxui_conf() {
    [[ "${PROXUI_GATEWAY_TOKEN:-}" =~ ^[a-f0-9]{64}$ ]] || { echo "SWAG ProxUI : jeton de passerelle absent ou invalide." >&2; return 1; }
    cat <<CONF
server {
    listen 443 ssl;
    listen [::]:443 ssl;

    server_name $(sd_fqdns PROXUI_SUBDOMAIN);
    include /config/nginx/ssl.conf;
    client_max_body_size 50M;

    auth_request /_proxui_remote_gate;
    location = /_proxui_remote_gate {
        internal;
        auth_request off;
        proxy_pass http://${PROXUI_IP%%/*}:${PROXUI_PORT}/api/remote-access/gateway-check;
        proxy_pass_request_body off;
        proxy_connect_timeout 3s;
        proxy_read_timeout 3s;
        proxy_send_timeout 3s;
        proxy_set_header Content-Length "";
        proxy_set_header X-ProxUI-Gateway-Token ${PROXUI_GATEWAY_TOKEN};
    }

    location / {
        include /config/nginx/proxy.conf;
        include /config/nginx/resolver.conf;
        proxy_pass http://${PROXUI_IP%%/*}:${PROXUI_PORT};
        proxy_buffering off;
    }
}
CONF
}

# Confs des services LAN par défaut (Home Assistant, Uptime Kuma, Open WebUI) : écrites seulement si leur
# sous-domaine est rempli ET le service actif ; sinon la conf (nom de fichier stable) est SUPPRIMÉE, pour qu'un
# nom retiré du fichier de réponses cesse d'être servi.
swag_lan_services_conf_blocks() {

    local out="" spec var file active ip port size auth conf

    for spec in \
        "HOMEASSISTANT_SUBDOMAIN|homeassistant|$([[ "${ENABLE_DOCKER:-false}" == "true" && "${ENABLE_HOMEASSISTANT:-false}" == "true" ]] && echo 1)|${DOCKER_IP%%/*}|${HOMEASSISTANT_HTTP_PORT}|50M" \
        "KUMA_SUBDOMAIN|kuma|$([[ "${ENABLE_MONITOR:-false}" == "true" && "${MONITOR_KUMA:-false}" == "true" ]] && echo 1)|${MONITOR_IP%%/*}|${KUMA_PORT}|10M" \
        "AI_SUBDOMAIN|ai|$([[ "${ENABLE_AI:-false}" == "true" ]] && echo 1)|${AI_IP%%/*}|${AI_WEB_PORT}|100M" \
        "PROXUI_SUBDOMAIN|proxui|$([[ "${ENABLE_PROXUI:-false}" == "true" && "${PROXUI_GATEWAY_TOKEN:-}" =~ ^[a-f0-9]{64}$ ]] && echo 1)|${PROXUI_IP%%/*}|${PROXUI_PORT}|50M"; do
        IFS='|' read -r var file active ip port size <<< "$spec"
        if [[ -n "$active" && -n "${SUBDOMAIN_ALL[$var]:-}" ]]; then
            if [[ "$file" == "proxui" ]]; then
                conf="$(swag_proxui_conf)" || return 1
            else
                auth=""
                auth_protects "$file" && auth="authelia"
                conf="$(swag_proxy_conf "$var" "$ip" "$port" "$size" "$auth")"
            fi
            out+="cat > /opt/swag/config/nginx/site-confs/${file}.conf <<'CONF_EOF'
${conf}
CONF_EOF
"
            if [[ "$file" == "proxui" ]]; then
                out+="chmod 600 /opt/swag/config/nginx/site-confs/proxui.conf
"
            fi
        else
            out+="rm -f /opt/swag/config/nginx/site-confs/${file}.conf
"
        fi
    done

    printf '%s' "$out"
}

# Home Assistant derrière un reverse proxy : sans « trusted_proxies » il répond « 400 Bad Request ». Ajoute la section
# http: à configuration.yaml (SWAG seulement) puis redémarre Home Assistant. Idempotent ; ne modifie jamais une section
# http: déjà présente (il l'affiche pour que tu la complètes). Appelée après SWAG et par repair_swag_subdomains.
homeassistant_proxy_trust() {

    [[ "${ENABLE_DOCKER:-false}" == "true" && "${ENABLE_HOMEASSISTANT:-false}" == "true" && -n "${HOMEASSISTANT_SUBDOMAIN:-}" ]] || return 0
    qm status "$DOCKER_ID" > /dev/null 2>&1 || { warn "Home Assistant : VM Docker ${DOCKER_ID} absente, autorisation du proxy ignorée."; return 0; }

    local swag_ip="${SWAG_IP%%/*}" script b64 out

    script="f=/config/configuration.yaml
[ -f \"\$f\" ] || { echo ABSENT; exit 0; }
grep -q 'homelab-swag-trusted' \"\$f\" && { echo DEJA; exit 0; }
grep -qE '^http:' \"\$f\" && { echo CONFLIT; exit 0; }
cp -a \"\$f\" \"\$f.bak.\$(date +%s)\"
printf '\n# homelab-swag-trusted : reverse proxy SWAG (ajouté par install.sh)\nhttp:\n  use_x_forwarded_for: true\n  trusted_proxies:\n    - ${swag_ip}\n' >> \"\$f\"
echo OK"
    b64="$(printf '%s\n' "$script" | base64 -w0)"

    out="$(vm_run "$DOCKER_ID" 120 "echo '${b64}' | base64 -d | docker exec -i homeassistant sh -s" | tr -d '\r' | tail -n 1)"

    case "$out" in
        OK)
            info "Home Assistant : SWAG (${swag_ip}) ajouté aux proxys de confiance (configuration.yaml, sauvegarde .bak). Redémarrage..."
            vm_run "$DOCKER_ID" 120 "docker restart homeassistant" > /dev/null || warn "Redémarrage de Home Assistant à faire : docker restart homeassistant (dans la VM ${DOCKER_ID})."
            ;;
        DEJA)
            info "Home Assistant : proxy SWAG déjà autorisé."
            ;;
        CONFLIT)
            warn "Home Assistant : configuration.yaml contient déjà une section « http: » (non modifiée). Ajoute-y : use_x_forwarded_for: true et, sous trusted_proxies, ${swag_ip} ; puis docker restart homeassistant."
            ;;
        ABSENT)
            warn "Home Assistant : configuration.yaml pas encore créé (ouvre une fois http://${LAN_IP}:${HOMEASSISTANT_HTTP_PORT}), puis relance : ./install.sh --run homeassistant_proxy_trust"
            ;;
        *)
            warn "Home Assistant : autorisation du proxy non confirmée (réponse : ${out:-aucune}). Relance : ./install.sh --run homeassistant_proxy_trust"
            ;;
    esac
    return 0
}

# Texte shell qui écrit TOUTES les confs de SWAG selon les services actifs et les sous-domaines choisis.
# Utilisé à l'installation et par repair_swag_subdomains. Les fichiers cloud/sync/photos/media gardent
# leur nom (continuité des installations existantes) ; node, ntfy, collabora et onlyoffice portent leur nom principal.
swag_conf_blocks() {

    local out="" f

    out+="cat > /opt/swag/config/nginx/site-confs/cloud.conf <<'CONF_EOF'
$(swag_app_conf NEXTCLOUD_SUBDOMAIN "$NEXTCLOUD_HTTP_PORT" 0)
CONF_EOF

cat > /opt/swag/config/nginx/site-confs/sync.conf <<'CONF_EOF'
$(swag_app_conf SYNCIN_SUBDOMAIN "$SYNCIN_HTTP_PORT" 0)
CONF_EOF

cat > /opt/swag/config/nginx/site-confs/photos.conf <<'CONF_EOF'
$(swag_app_conf IMMICH_SUBDOMAIN "$IMMICH_HTTP_PORT" 50000M)
CONF_EOF

"

    if [[ "$ENABLE_JELLYFIN" == "true" ]]; then
        out+="cat > /opt/swag/config/nginx/site-confs/media.conf <<'CONF_EOF'
$(swag_media_conf)
CONF_EOF
"
    fi

    if [[ "$ENABLE_COLLABORA" == "true" ]]; then
        out+="cat > /opt/swag/config/nginx/site-confs/${COLLABORA_SUBDOMAIN}.conf <<'CONF_EOF'
$(swag_collabora_conf)
CONF_EOF
"
    fi

    if [[ "$ENABLE_ONLYOFFICE" == "true" ]]; then
        out+="cat > /opt/swag/config/nginx/site-confs/${ONLYOFFICE_SUBDOMAIN}.conf <<'CONF_EOF'
$(swag_onlyoffice_conf)
CONF_EOF
"
    fi

    if [[ "$ENABLE_NODE" == "true" && -n "$(swag_node_server_names)" ]]; then
        out+="cat > /opt/swag/config/nginx/site-confs/${NODE_SUBDOMAIN:-node-root}.conf <<'CONF_EOF'
$(swag_node_conf)
CONF_EOF
"
    fi

    if [[ "${ENABLE_MONITOR:-false}" == "true" && "$MONITOR_NTFY" == "true" && -n "$NTFY_SUBDOMAIN" ]]; then
        out+="cat > /opt/swag/config/nginx/site-confs/${NTFY_SUBDOMAIN}.conf <<'CONF_EOF'
$(swag_ntfy_conf)
CONF_EOF
"
    fi

    out+="$(swag_lan_services_conf_blocks)"
    out+="$(swag_webapps_conf_blocks)"
    out+="$(swag_auth_conf_blocks)"
    out+="$(swag_maps_conf_blocks)"
    out+=$'\n'"$(swag_preprod_conf_blocks)"

    printf '%s' "$out"
}

# Renvoi HTTPS d'un sous-domaine vers le serveur de préproduction. Le certificat vu par le navigateur est
# celui de CE serveur ; nginx ne vérifie pas celui de la préproduction (réseau local).
swag_preprod_conf() {
    cat <<CONF
# Renvoi vers la préproduction : généré par l'installateur homelab.
server {
    listen 443 ssl;
    listen [::]:443 ssl;

    server_name $(sd_fqdns PREPROD_SUBDOMAIN);

    include /config/nginx/ssl.conf;

    client_max_body_size 0;

    location / {
        include /config/nginx/proxy.conf;
        include /config/nginx/resolver.conf;
        proxy_ssl_server_name on;
        proxy_ssl_name \$host;
        proxy_pass https://${PREPROD_IP}:443;
    }
}
CONF
}

# Écrit la conf de renvoi, ou la supprime si le renvoi n'est plus demandé (nom de fichier stable).
# Un ancien preprod.conf posé à la main vers la même IP est retiré (nom servi en double sinon).
swag_preprod_conf_blocks() {
    local dir=/opt/swag/config/nginx/site-confs
    if [[ -n "${PREPROD_IP:-}" && -n "${SUBDOMAIN_ALL[PREPROD_SUBDOMAIN]:-}" ]]; then
        cat <<BLOCK
if grep -qF 'proxy_pass https://${PREPROD_IP}:443;' ${dir}/preprod.conf 2> /dev/null; then rm -f ${dir}/preprod.conf; fi
cat > ${dir}/homelab-preprod.conf <<'CONF_EOF'
$(swag_preprod_conf)
CONF_EOF
BLOCK
    else
        echo "rm -f ${dir}/homelab-preprod.conf"
    fi
}

# Vérifie que Let's Encrypt a bien émis le certificat. Si l'émission échoue,
# SWAG démarre quand même avec un certificat AUTO-SIGNÉ (Firefox affiche
# MOZILLA_PKIX_ERROR_SELF_SIGNED_CERT) : sans cette vérification l'échec
# reste silencieux. N'interrompt jamais l'installation (simple avertissement).
# Script (exécuté dans le CT SWAG, AVANT tout démarrage du conteneur) qui prépare le certificat.
# preprod : certificat auto-signé placé là où SWAG attend celui de Let's Encrypt ; SWAG le trouve et
# n'appelle pas certbot. L'image supprime le certificat si ses paramètres ont changé depuis le dernier
# démarrage : .donoteditthisfile.conf est donc écrit d'après le docker-compose.yml.
# prod : retire un certificat auto-signé resté d'un passage en preprod (sinon certbot ne serait jamais appelé).
swag_cert_prepare_script() {

    printf 'SERVER_ROLE=%q\n' "${SERVER_ROLE:-prod}"
    cat <<'CERT_EOF'
SWAG_DIR="${SWAG_DIR:-/opt/swag}"
env_of() { sed -nE "s/^[[:space:]]*- $1=(.*)\$/\1/p" "$SWAG_DIR/docker-compose.yml" | head -n 1 | tr -d '"' | tr '[:upper:]' '[:lower:]'; }
URL="$(env_of URL)"
[[ -n "$URL" ]] || { echo "ERREUR: URL absente du docker-compose.yml de SWAG." >&2; exit 1; }
CFG="$SWAG_DIR/config"
LE="$CFG/etc/letsencrypt"
LIVE="$LE/live/$URL"
ours() { [[ -f "$LIVE/fullchain.pem" ]] && openssl x509 -in "$LIVE/fullchain.pem" -noout -subject | grep -q 'homelab-preprod'; }

if [[ "$SERVER_ROLE" != "preprod" ]]; then
    if ours; then rm -rf "$LIVE"; echo "SWAG : ancien certificat auto-signé de préproduction retiré."; fi
    exit 0
fi

SUBS="$(env_of SUBDOMAINS)"
EXTRA="$(env_of EXTRA_DOMAINS)"
mkdir -p "$LIVE"

# Un vrai certificat déjà présent est conservé (jamais écrasé).
if [[ ! -f "$LIVE/fullchain.pem" ]] || ours; then
    san="DNS:$URL"
    for h in ${SUBS//,/ }; do san+=",DNS:$h.$URL"; done
    for h in ${EXTRA//,/ }; do san+=",DNS:$h"; done
    if ! ours || [[ "$(cat "$LIVE/.san" 2>/dev/null)" != "$san" ]]; then
        openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj "/O=homelab-preprod/CN=preprod" \
            -addext "subjectAltName=$san" -keyout "$LIVE/privkey.pem" -out "$LIVE/fullchain.pem" 2>/dev/null \
            || { echo "ERREUR: certificat auto-signé impossible à créer." >&2; exit 1; }
        chmod 600 "$LIVE/privkey.pem"
        printf '%s' "$san" > "$LIVE/.san"
        echo "SWAG : certificat auto-signé de préproduction créé."
    fi
fi

echo "ORIGURL=\"$URL\" ORIGSUBDOMAINS=\"$SUBS\" ORIGONLY_SUBDOMAINS=\"false\" ORIGEXTRA_DOMAINS=\"$EXTRA\" ORIGVALIDATION=\"http\" ORIGDNSPLUGIN=\"\" ORIGPROPAGATION=\"\" ORIGSTAGING=\"false\" ORIGCERTPROVIDER=\"\" ORIGEMAIL=\"$(env_of EMAIL)\" ORIGCERT_PROFILE=\"\"" > "$CFG/.donoteditthisfile.conf"
CERT_EOF
}

# Prépare le certificat dans un SWAG existant (CT démarré).
swag_cert_prepare() {

    local script
    script="$(mktemp)"
    { echo '#!/usr/bin/env bash'; echo 'set -Eeuo pipefail'; swag_cert_prepare_script; } > "$script"
    pct_push_script "$SWAG_ID" "$script" /root/swag-cert.sh
    rm -f "$script"
    pct exec "$SWAG_ID" -- bash /root/swag-cert.sh || die "Préparation du certificat SWAG échouée."
}

# Utilisable seule : ./install.sh --run verify_swag_certificate
verify_swag_certificate() {

    local attempt

    if is_preprod; then
        info "SWAG : préproduction, certificat auto-signé (pas de Let's Encrypt)."
        return 0
    fi

    info "SWAG : attente de l'émission du certificat Let's Encrypt (jusqu'à 3 min)..."

    for ((attempt = 1; attempt <= 18; attempt++)); do

        if pct exec "$SWAG_ID" -- bash -c "docker exec swag openssl x509 -noout -issuer -in /config/etc/letsencrypt/live/${DOMAIN}/fullchain.pem 2>/dev/null | grep -qi \"Let's Encrypt\""; then
            info "SWAG : certificat Let's Encrypt émis pour ${DOMAIN} (et ses sous-domaines)."

            # Sauvegarde sur l'hôte : permet de réinstaller sans redemander de certificat.
            if declare -F swag_backup_certs >/dev/null; then
                swag_backup_certs || true
            fi

            return 0
        fi

        sleep 10
    done

    warn "SWAG : AUCUN certificat Let's Encrypt émis : SWAG sert un certificat auto-signé."
    warn "Raison probable (journaux SWAG) :"

    pct exec "$SWAG_ID" -- bash -c "
        docker logs swag 2>&1 | grep -iE 'error|failed|challenge|unauthorized|timeout|caa|too many|rate limit|retry after|invalid' | tail -n 12
        docker exec swag tail -n 60 /config/log/letsencrypt/letsencrypt.log 2>/dev/null | grep -iE 'detail|problem|too many|caa|retry after' | tail -n 8
    " || true

    warn "À vérifier : enregistrements A (${DOMAIN}, $(subdomain_hosts_csv | sed 's/,/, /g')$( [[ -n "$(webapps_extra_domains_csv)" ]] && printf ', %s' "$(webapps_extra_domains_csv | sed 's/,/, /g')")), redirection TCP 80 ET 443 de la box vers ${LAN_IP}."
    warn "Après correction : pct exec ${SWAG_ID} -- docker restart swag  (puis ./install.sh --run verify_swag_certificate)."
    warn "Rappel : Let's Encrypt limite à 5 échecs/heure et 5 certificats identiques/semaine (réinstallations répétées)."

    return 0
}

create_swag_ct() {

    check_auth_protect

    if pct status "$SWAG_ID" >/dev/null 2>&1; then

        warn "CT ${SWAG_ID} existe déjà. Création SWAG ignorée."

        return 0
    fi

    download_debian_lxc_template

    local TEMPLATE="$DOWNLOADED_TEMPLATE"

    info "Création du CT SWAG ${SWAG_ID}..."

    pct create "$SWAG_ID" \
        "$TEMPLATE" \
        --hostname "$SWAG_HOSTNAME" \
        --cores "$SWAG_CORES" \
        --memory "$SWAG_MEMORY" \
        --swap 512 \
        --rootfs "${GUEST_STORAGE}:${SWAG_DISK%G}" \
        --net0 "name=eth0,bridge=${PRIVATE_BRIDGE},firewall=1,gw=${SWAG_GATEWAY},ip=${SWAG_IP}" \
        --unprivileged 1 \
        --features "nesting=1,keyctl=1" \
        --onboot 1 \
        --password "$ROOT_PASSWORD"

    pct start "$SWAG_ID"

    pct_wait_for_network "$SWAG_ID"

    local SCRIPT
    SCRIPT="$(mktemp)"

    # Sous-domaines du certificat et confs nginx : voir core/35-subdomains.sh
    local SWAG_SUBDOMAINS SWAG_CONF_BLOCKS SWAG_EXTRA_DOMAINS SWAG_CERT_SCRIPT
    SWAG_SUBDOMAINS="$(subdomain_hosts_csv)"
    SWAG_EXTRA_DOMAINS="$(webapps_extra_domains_csv)"
    SWAG_CONF_BLOCKS="$(swag_conf_blocks)"
    SWAG_CERT_SCRIPT="$(swag_cert_prepare_script)"

    cat > "$SCRIPT" <<EOF
#!/usr/bin/env bash

set -Eeuo pipefail

export DEBIAN_FRONTEND=noninteractive

apt-get update

apt-get install -y \
    ca-certificates \
    curl \
    wget \
    gnupg

install -m 0755 -d /etc/apt/keyrings

curl -fsSL https://download.docker.com/linux/debian/gpg \
    -o /etc/apt/keyrings/docker.asc

chmod a+r /etc/apt/keyrings/docker.asc

cat > /etc/apt/sources.list.d/docker.sources <<'DOCKER_EOF'
Types: deb
URIs: https://download.docker.com/linux/debian
Suites: trixie
Components: stable
Signed-By: /etc/apt/keyrings/docker.asc
DOCKER_EOF

apt-get update

apt-get install -y \
    docker-ce \
    docker-ce-cli \
    containerd.io \
    docker-buildx-plugin \
    docker-compose-plugin

mkdir -p /opt/swag

cat > /opt/swag/docker-compose.yml <<'COMPOSE_EOF'
services:
  swag:
    image: lscr.io/linuxserver/swag:latest
    container_name: swag
    restart: unless-stopped
    cap_add:
      - NET_ADMIN
    environment:
      - PUID=0
      - PGID=0
      - TZ=Europe/Paris
      - URL=${DOMAIN}
      - SUBDOMAINS=${SWAG_SUBDOMAINS}
      - EXTRA_DOMAINS=${SWAG_EXTRA_DOMAINS}
      - VALIDATION=http
      - EMAIL=${LE_EMAIL}
      - STAGING=false
    volumes:
      - /opt/swag/config:/config
    ports:
      - "80:80"
      - "443:443"
COMPOSE_EOF

cd /opt/swag

docker compose pull

cat > /root/swag-cert.sh <<'SWAGCERT_EOF'
#!/usr/bin/env bash
set -Eeuo pipefail
${SWAG_CERT_SCRIPT}
SWAGCERT_EOF
bash /root/swag-cert.sh

docker compose up -d

for attempt in \$(seq 1 30); do

    if [[ -d /opt/swag/config/nginx/site-confs ]]; then
        break
    fi

    sleep 2
done

[[ -d /opt/swag/config/nginx/site-confs ]] \
    || { echo "ERREUR: /opt/swag/config/nginx/site-confs absent, confs reverse-proxy non générées."; exit 1; }

${SWAG_CONF_BLOCKS}
docker compose restart swag

docker compose ps
EOF

    pct_push_script \
        "$SWAG_ID" \
        "$SCRIPT" \
        "/root/install-swag.sh"

    pct exec "$SWAG_ID" -- \
        bash /root/install-swag.sh

    rm -f "$SCRIPT"

    info "SWAG installé dans le CT ${SWAG_ID}."

    verify_swag_certificate
}

