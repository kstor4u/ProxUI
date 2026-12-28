###############################################################################
#                       WIREGUARD (CT VPN + SORTIES VPN)                      #
###############################################################################

# Architecture
# ------------
#  - Un CT LXC (WG_ID) sur le bridge privé fait tourner le serveur WireGuard
#    (interface wg0, réseau VPN WG_NET). L'hôte redirige UDP WG_PORT vers lui ;
#    la box doit rediriger UDP WG_PORT vers l'IP LAN de l'hôte.
#  - Chaque appareil = un "pair" avec un PROFIL qui fixe ses droits :
#        lan       : le réseau privé des VM + l'hôte (Samba, SSH, Proxmox...)
#        backup    : uniquement la VM FILES, ports WG_BACKUP_PORTS (sauvegardes)
#        internet  : Internet uniquement, AUCUN accès au LAN ni aux VM
#        tor       : Internet UNIQUEMENT à travers le réseau Tor (client Tor dans le CT) :
#                    tout le TCP est redirigé de force vers Tor, le DNS aussi ; le reste
#                    (UDP, QUIC, ICMP...) est bloqué ; aucune sortie directe possible
#                    même si Tor est arrêté. Voir ENABLE_TOR.
#    Les droits sont appliqués par le pare-feu du CT (chaîne WG_FWD), pas par
#    la confiance accordée au client. Les pairs ne se voient pas entre eux.
#  - CLIENT TOR : avec ENABLE_TOR, le CT fait tourner un client Tor (jamais un relais) :
#        TransPort 9040 + DNSPort 5353 sur l'adresse VPN du serveur (profil tor),
#        proxy SOCKS5 9050 (WG_TOR_SOCKS) pour les VM/CT du réseau privé (adresse du CT)
#        et pour les pairs du profil lan (adresse VPN du serveur) : socks5h://ADRESSE:9050
#  - SORTIES VPN : des configurations WireGuard d'un fournisseur (une par pays)
#    sont importées comme interfaces wx-<nom>. Un pair "internet" peut être
#    rattaché à une sortie (routage par IP source). Si la sortie tombe, le
#    trafic du pair est BLOQUÉ (jamais de repli sur l'IP du homelab).
#
# Gestion courante (depuis l'hôte) : ./install.sh --run wg_<commande> ...
#   wg_add_peer <nom> <lan|backup|internet> [--exit <sortie>] [--pubkey <clé>]
#   wg_add_device <appareil> [sortie...]   (un pair internet par sortie)
#   wg_show_peer <nom>      wg_remove_peer <nom>     wg_list_peers
#   wg_add_exit <nom> <fichier.conf>       wg_list_exits    wg_test_exits
#   wg_set_exit <pair> <sortie|direct>     wg_status        wg_update_cli
#   wg_tor_setup (installe/réapplique le client Tor)   wg_test_tor (Tor actif ? IP de sortie)

# Chemin ABSOLU obligatoire : "pct exec" n'a pas /usr/local/sbin dans son PATH.
WG_CLI="/usr/local/sbin/wg-homelab"

# Valeurs par défaut calculées à l'exécution (LAN_IP / DOMAIN peuvent changer
# pendant la configuration interactive).
wg_endpoint()     { printf '%s' "${WG_ENDPOINT:-$DOMAIN}"; }
wg_lan_routes()   { printf '%s' "${WG_LAN_ROUTES:-${PRIVATE_NET},${LAN_IP}/32}"; }
# Profil backup : la VM FILES, et l'hôte Proxmox (rrsync du tirage) quand ENABLE_BACKUP_PULL est actif.
wg_backup_dests() {
    if [[ -n "${WG_BACKUP_DESTS:-}" ]]; then
        printf '%s' "$WG_BACKUP_DESTS"
    elif [[ "${ENABLE_BACKUP_PULL:-false}" == "true" ]]; then
        printf '%s,%s' "${FILES_IP%%/*}" "$PRIVATE_GW"
    else
        printf '%s' "${FILES_IP%%/*}"
    fi
}

# ----------------------------------------------------------------------------
# Hôte : module noyau + redirection UDP
# ----------------------------------------------------------------------------

configure_wireguard_host() {

    info "WireGuard : préparation de l'hôte..."

    modprobe wireguard 2>/dev/null \
        || die "Module noyau 'wireguard' indisponible sur l'hôte Proxmox (uname -r : $(uname -r))."

    echo wireguard > /etc/modules-load.d/wireguard.conf

    info "WireGuard : redirection UDP ${WG_PORT} de l'hôte vers le CT :"

    add_dnat_forward "$WG_PORT" "${WG_IP%%/*}" "$WG_PORT" udp

    netfilter-persistent save

    iptables -t nat -C PREROUTING \
        -d "${LAN_IP}" \
        -p udp --dport "$WG_PORT" \
        -j DNAT --to-destination "${WG_IP%%/*}:${WG_PORT}" \
        || die "La règle DNAT WireGuard (UDP ${WG_PORT}) n'est pas présente."
}

# ----------------------------------------------------------------------------
# Script de gestion exécuté DANS le CT : /usr/local/sbin/wg-homelab
# (quoted heredoc : rien n'est interprété par l'hôte)
# ----------------------------------------------------------------------------

wireguard_cli_script() {
    cat <<'WGCLI'
#!/usr/bin/env bash
# wg-homelab : gestion du serveur WireGuard du homelab (exécuté dans le CT).
set -Eeuo pipefail

# Lancé par "pct exec" (PATH minimal) ou par wg-quick : PATH explicite.
export PATH="${PATH:+${PATH}:}/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

WGDIR="${WGDIR:-/etc/wireguard}"
CONF="${WGDIR}/wg0.conf"
PEERS="${WGDIR}/peers.list"      # nom profil ip clé_publique sortie
EXITS="${WGDIR}/exits.list"      # nom id_table
CLIENTS="${WGDIR}/clients"
PSKDIR="${WGDIR}/psk"
IFACE="wg0"
EXT_IF="${EXT_IF:-eth0}"
PRIV_NETS="10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 169.254.0.0/16 100.64.0.0/10"
PRIO_EXIT_MIN=11000              # règles "oif wx-*"   : 11000-11099
PRIO_PEER_MIN=11100              # règles par pair     : 11100-11999
PRIO_MAX=11999
TOR_TRANSPORT=9040               # Tor : proxy transparent (profil tor)
TOR_DNSPORT=5353                 # Tor : résolveur DNS
TOR_SOCKS=9050                   # Tor : proxy SOCKS5

# shellcheck disable=SC1091
source "${WGDIR}/homelab.env"
WG_TOR="${WG_TOR:-false}"
WG_TOR_SOCKS="${WG_TOR_SOCKS:-false}"

umask 077
touch "$PEERS" "$EXITS"

die() { echo "ERREUR : $*" >&2; exit 1; }

in_list() { awk -v n="$2" '$1==n{f=1} END{exit !f}' "$1"; }

# ----------------------------------------------------------------- pare-feu
clear_rules() {
    local p
    for p in $(ip rule show | awk -F: -v a="$PRIO_EXIT_MIN" -v b="$PRIO_MAX" '$1+0>=a && $1+0<=b {print $1+0}'); do
        ip rule del priority "$p" 2>/dev/null || true
    done
}

exit_is_up() { ip link show "wx-$1" >/dev/null 2>&1; }

fw_up() {
    local c name profile ip pub xit tid dest net prio

    sysctl -qw net.ipv4.ip_forward=1 2>/dev/null || true
    sysctl -qw net.ipv4.conf.all.rp_filter=2 net.ipv4.conf.default.rp_filter=2 2>/dev/null || true

    for c in WG_FWD WG_IN WG_EXIN; do
        iptables -N "$c" 2>/dev/null || true
        iptables -F "$c"
    done

    # Profil tor : redirection forcée vers Tor (table nat)
    iptables -t nat -N WG_TOR 2>/dev/null || true
    iptables -t nat -F WG_TOR
    iptables -t nat -C PREROUTING -i "$IFACE" -j WG_TOR 2>/dev/null \
        || iptables -t nat -I PREROUTING 1 -i "$IFACE" -j WG_TOR

    iptables -C FORWARD -i "$IFACE" -j WG_FWD 2>/dev/null \
        || iptables -I FORWARD 1 -i "$IFACE" -j WG_FWD
    iptables -C FORWARD -o "$IFACE" -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT 2>/dev/null \
        || iptables -I FORWARD 2 -o "$IFACE" -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT
    iptables -C INPUT -i "$IFACE" -j WG_IN 2>/dev/null \
        || iptables -I INPUT 1 -i "$IFACE" -j WG_IN
    iptables -C INPUT -i 'wx-+' -j WG_EXIN 2>/dev/null \
        || iptables -I INPUT 1 -i 'wx-+' -j WG_EXIN
    iptables -t nat -C POSTROUTING -s "$WG_NET" -o "$EXT_IF" -j MASQUERADE 2>/dev/null \
        || iptables -t nat -A POSTROUTING -s "$WG_NET" -o "$EXT_IF" -j MASQUERADE

    # Le CT lui-même : les pairs ne peuvent que le pinguer ; rien n'entre par les sorties VPN.
    iptables -A WG_IN -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT
    iptables -A WG_IN -p icmp --icmp-type echo-request -j ACCEPT
    iptables -A WG_IN -j DROP
    iptables -A WG_EXIN -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT
    iptables -A WG_EXIN -j DROP

    clear_rules

    # Sorties VPN : une table de routage par sortie. Sortie tombée => "unreachable"
    # (le trafic des pairs rattachés est coupé, il ne repart jamais en direct).
    while read -r name tid; do
        [[ -n "${name:-}" ]] || continue
        iptables -t nat -C POSTROUTING -s "$WG_NET" -o "wx-${name}" -j MASQUERADE 2>/dev/null \
            || iptables -t nat -A POSTROUTING -s "$WG_NET" -o "wx-${name}" -j MASQUERADE
        if exit_is_up "$name"; then
            ip route replace default dev "wx-${name}" table "$tid"
            sysctl -qw "net.ipv4.conf.wx-${name}.rp_filter=2" 2>/dev/null || true
        else
            ip route replace unreachable default table "$tid"
        fi
        ip rule add oif "wx-${name}" table "$tid" priority $((PRIO_EXIT_MIN + tid - 100)) 2>/dev/null || true
    done < "$EXITS"

    prio="$PRIO_PEER_MIN"

    while read -r name profile ip pub xit; do
        [[ -n "${name:-}" ]] || continue
        xit="${xit:-direct}"
        case "$profile" in
            lan)
                for dest in ${WG_LAN_ROUTES//,/ }; do
                    iptables -A WG_FWD -s "${ip}/32" -d "$dest" -j ACCEPT
                done
                # Proxy SOCKS5 de Tor, joignable à l'adresse VPN du serveur
                if [[ "$WG_TOR" == "true" && "$WG_TOR_SOCKS" == "true" ]]; then
                    iptables -I WG_IN 1 -s "${ip}/32" -p tcp --dport "$TOR_SOCKS" -j ACCEPT
                fi
                ;;
            tor)
                # TCP -> TransPort de Tor, DNS (UDP 53) -> DNSPort ; tout le reste est bloqué.
                # Si Tor est arrêté, les connexions échouent : jamais de repli sur l'IP du homelab.
                iptables -t nat -A WG_TOR -s "${ip}/32" -p udp --dport 53 -j REDIRECT --to-ports "$TOR_DNSPORT"
                iptables -t nat -A WG_TOR -s "${ip}/32" -p tcp --syn -j REDIRECT --to-ports "$TOR_TRANSPORT"
                iptables -I WG_IN 1 -s "${ip}/32" -p udp --dport "$TOR_DNSPORT" -j ACCEPT
                iptables -I WG_IN 1 -s "${ip}/32" -p tcp --dport "$TOR_TRANSPORT" -j ACCEPT
                iptables -A WG_FWD -s "${ip}/32" -j DROP
                ;;
            backup)
                for dest in ${WG_BACKUP_DESTS//,/ }; do
                    iptables -A WG_FWD -s "${ip}/32" -d "$dest" -p tcp -m multiport --dports "$WG_BACKUP_PORTS" -j ACCEPT
                done
                ;;
            internet)
                if [[ -n "${WG_DNS_LOCAL:-}" ]]; then
                    iptables -A WG_FWD -s "${ip}/32" -d "$WG_DNS_LOCAL" -p udp --dport 53 -j ACCEPT
                    iptables -A WG_FWD -s "${ip}/32" -d "$WG_DNS_LOCAL" -p tcp --dport 53 -j ACCEPT
                fi
                for net in $PRIV_NETS; do
                    iptables -A WG_FWD -s "${ip}/32" -d "$net" -j DROP
                done
                if [[ "$xit" == "direct" ]]; then
                    iptables -A WG_FWD -s "${ip}/32" -o "$EXT_IF" -j ACCEPT
                else
                    tid="$(awk -v n="$xit" '$1==n{print $2}' "$EXITS")"
                    if [[ -n "$tid" ]]; then
                        iptables -A WG_FWD -s "${ip}/32" -o "wx-${xit}" -j ACCEPT
                        ip rule add from "${ip}/32" table "$tid" priority "$prio"
                        prio=$((prio + 1))
                    fi
                fi
                ;;
        esac
    done < "$PEERS"

    iptables -A WG_FWD -j DROP
    iptables -P FORWARD DROP
}

fw_down() {
    local name tid
    iptables -D FORWARD -i "$IFACE" -j WG_FWD 2>/dev/null || true
    iptables -D FORWARD -o "$IFACE" -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT 2>/dev/null || true
    iptables -D INPUT -i "$IFACE" -j WG_IN 2>/dev/null || true
    iptables -D INPUT -i 'wx-+' -j WG_EXIN 2>/dev/null || true
    iptables -t nat -D POSTROUTING -s "$WG_NET" -o "$EXT_IF" -j MASQUERADE 2>/dev/null || true
    iptables -t nat -D PREROUTING -i "$IFACE" -j WG_TOR 2>/dev/null || true
    iptables -t nat -F WG_TOR 2>/dev/null || true
    iptables -t nat -X WG_TOR 2>/dev/null || true
    while read -r name tid; do
        [[ -n "${name:-}" ]] || continue
        iptables -t nat -D POSTROUTING -s "$WG_NET" -o "wx-${name}" -j MASQUERADE 2>/dev/null || true
        ip route flush table "$tid" 2>/dev/null || true
    done < "$EXITS"
    clear_rules
    for c in WG_FWD WG_IN WG_EXIN; do
        iptables -F "$c" 2>/dev/null || true
        iptables -X "$c" 2>/dev/null || true
    done
}

apply() {
    if wg show "$IFACE" >/dev/null 2>&1; then
        wg syncconf "$IFACE" <(wg-quick strip "$IFACE")
        fw_up
    fi
}

# ------------------------------------------------------------------- pairs
next_ip() {
    local base="${WG_SERVER_IP%.*}" n
    for n in $(seq 2 254); do
        if ! awk -v ip="${base}.${n}" '$3==ip{f=1} END{exit !f}' "$PEERS"; then
            echo "${base}.${n}"
            return
        fi
    done
    die "plus d'adresse libre dans ${WG_NET}"
}

cmd_add() {
    local name="${1:-}" profile="${2:-}" xit="direct" client_pub="" priv pub psk ip srv_pub routes="" dns_line="" d

    [[ $# -ge 2 ]] || die "usage : add <nom> <lan|backup|internet|tor> [--exit <sortie>] [--pubkey <clé>]"
    shift 2

    while (($#)); do
        case "$1" in
            --exit)   xit="${2:-}";        shift 2 ;;
            --pubkey) client_pub="${2:-}"; shift 2 ;;
            *) die "option inconnue : $1" ;;
        esac
    done

    [[ "$name" =~ ^[a-z0-9][a-z0-9_-]{0,31}$ ]] || die "nom invalide : « ${name} » (a-z minuscules, 0-9, - et _ ; 32 caractères max, sans espace ni point)"
    case "$profile" in lan | backup | internet | tor) ;; *) die "profil inconnu : '${profile}' (lan | backup | internet | tor)" ;; esac
    [[ "$profile" != "tor" || "$WG_TOR" == "true" ]] || die "profil tor indisponible : ENABLE_TOR=false (puis ./install.sh --run wg_tor_setup)"
    in_list "$PEERS" "$name" && die "le pair '${name}' existe déjà"

    if [[ "$xit" != "direct" ]]; then
        [[ "$profile" == "internet" ]] || die "--exit ne s'applique qu'au profil internet"
        in_list "$EXITS" "$xit" || die "sortie inconnue : '${xit}' (voir : wg-homelab exit-list)"
    fi

    ip="$(next_ip)"
    srv_pub="$(cat "${WGDIR}/server.pub")"

    if [[ -n "$client_pub" ]]; then
        pub="$client_pub"
        priv=""
    else
        priv="$(wg genkey)"
        pub="$(wg pubkey <<< "$priv")"
    fi
    psk="$(wg genpsk)"

    printf '%s\n' "$psk" > "${PSKDIR}/${name}"

    {
        echo "# BEGIN peer:${name}"
        echo "[Peer]"
        echo "PublicKey = ${pub}"
        echo "PresharedKey = ${psk}"
        echo "AllowedIPs = ${ip}/32"
        echo "# END peer:${name}"
    } >> "$CONF"

    echo "${name} ${profile} ${ip} ${pub} ${xit}" >> "$PEERS"

    case "$profile" in
        lan)
            routes="${WG_SERVER_IP}/32"
            for d in ${WG_LAN_ROUTES//,/ }; do routes+=", ${d}"; done
            [[ -n "${WG_DNS_LOCAL:-}" ]] && dns_line="DNS = ${WG_DNS_LOCAL}"
            ;;
        backup)
            routes="${WG_SERVER_IP}/32"
            for d in ${WG_BACKUP_DESTS//,/ }; do routes+=", ${d}/32"; done
            ;;
        internet)
            routes="0.0.0.0/0, ::/0"
            dns_line="DNS = ${WG_DNS}"
            ;;
        tor)
            routes="0.0.0.0/0, ::/0"
            dns_line="DNS = ${WG_SERVER_IP}"      # résolu par Tor (UDP 53 redirigé vers le DNSPort)
            ;;
    esac

    {
        echo "[Interface]"
        echo "PrivateKey = ${priv:-<CLE_PRIVEE_DU_CLIENT>}"
        echo "Address = ${ip}/32"
        echo "MTU = ${WG_MTU}"
        [[ -n "$dns_line" ]] && echo "$dns_line"
        echo
        echo "[Peer]"
        echo "PublicKey = ${srv_pub}"
        echo "PresharedKey = ${psk}"
        echo "Endpoint = ${WG_ENDPOINT}:${WG_PORT}"
        echo "AllowedIPs = ${routes}"
        echo "PersistentKeepalive = 25"
    } > "${CLIENTS}/${name}.conf"

    apply

    echo "Pair '${name}' créé : profil ${profile}, IP VPN ${ip}, sortie ${xit}."
    echo "Configuration client : wg-homelab show ${name}"
}

cmd_add_device() {
    local dev="${1:-}" t en
    local -a targets=()

    [[ -n "$dev" ]] || die "usage : add-device <appareil> [sortie...]"
    shift

    if (($# > 0)); then
        targets=("$@")
    else
        targets=(direct)
        while read -r en _; do
            [[ -n "${en:-}" ]] && targets+=("$en")
        done < "$EXITS"
        [[ "$WG_TOR" == "true" ]] && targets+=(tor)
    fi

    for t in "${targets[@]}"; do
        if [[ "$t" == "tor" ]]; then
            cmd_add "${dev}-tor" tor
        else
            cmd_add "${dev}-${t}" internet --exit "$t"
        fi
    done
}

cmd_remove() {
    local name="${1:-}"
    [[ -n "$name" ]] || die "usage : remove <nom>"
    in_list "$PEERS" "$name" || die "pair inconnu : ${name}"

    sed -i "/^# BEGIN peer:${name}\$/,/^# END peer:${name}\$/d" "$CONF"
    awk -v n="$name" '$1!=n' "$PEERS" > "${PEERS}.tmp"
    cat "${PEERS}.tmp" > "$PEERS"
    rm -f "${PEERS}.tmp" "${CLIENTS}/${name}.conf" "${PSKDIR}/${name}"

    apply
    echo "Pair '${name}' supprimé (accès révoqué)."
}

cmd_show() {
    local f="${CLIENTS}/${1:-}.conf"
    [[ -n "${1:-}" && -f "$f" ]] || die "configuration introuvable pour '${1:-}'"
    cat "$f"
    if command -v qrencode >/dev/null 2>&1; then
        echo
        qrencode -t ansiutf8 < "$f"
    fi
}

cmd_set_exit() {
    local name="${1:-}" xit="${2:-}"
    [[ -n "$name" && -n "$xit" ]] || die "usage : set-exit <pair> <sortie|direct>"
    in_list "$PEERS" "$name" || die "pair inconnu : ${name}"
    [[ "$(awk -v n="$name" '$1==n{print $2}' "$PEERS")" == "internet" ]] || die "seuls les pairs du profil internet ont une sortie"
    if [[ "$xit" != "direct" ]]; then
        in_list "$EXITS" "$xit" || die "sortie inconnue : ${xit}"
    fi

    awk -v n="$name" -v x="$xit" '$1==n{$5=x} {print}' "$PEERS" > "${PEERS}.tmp"
    cat "${PEERS}.tmp" > "$PEERS"
    rm -f "${PEERS}.tmp"

    apply
    echo "Le pair '${name}' sort maintenant par : ${xit} (aucun changement côté client)."
}

cmd_list() {
    local name profile ip pub xit hs
    printf '%-22s %-9s %-14s %-10s %s\n' PAIR PROFIL IP_VPN SORTIE HANDSHAKE
    while read -r name profile ip pub xit; do
        [[ -n "${name:-}" ]] || continue
        hs="$(wg show "$IFACE" latest-handshakes 2>/dev/null | awk -v k="$pub" '$1==k{print $2}')"
        if [[ -z "$hs" || "$hs" == "0" ]]; then
            hs="jamais"
        else
            hs="$(date -d "@${hs}" '+%F %T')"
        fi
        printf '%-22s %-9s %-14s %-10s %s\n' "$name" "$profile" "$ip" "${xit:-direct}" "$hs"
    done < "$PEERS"
}

# ----------------------------------------------------------- sorties VPN
cmd_exit_add() {
    local name="${1:-}" file="${2:-}" tid out

    [[ "$name" =~ ^[a-z0-9][a-z0-9-]{0,9}$ ]] || die "nom de sortie invalide (a-z, 0-9, - ; 10 caractères max)"
    [[ -f "$file" ]] || die "fichier introuvable : ${file}"
    in_list "$EXITS" "$name" && die "la sortie '${name}' existe déjà"
    grep -q '^\[Peer\]' "$file" && grep -qi '^PrivateKey' "$file" || die "ce n'est pas une configuration WireGuard complète"

    tid=101
    while awk -v t="$tid" '$2==t{f=1} END{exit !f}' "$EXITS"; do tid=$((tid + 1)); done
    ((tid <= 199)) || die "trop de sorties (99 maximum)"

    out="${WGDIR}/wx-${name}.conf"

    # Neutralise la config du fournisseur : pas de route automatique (Table = off),
    # pas de DNS, pas de PostUp/Down, pas d'adresse IPv6 ; routage géré par fw-up.
    awk -v mtu="$WG_MTU" '
        /^\[Interface\]/ {
            print
            print "Table = off"
            print "MTU = " mtu
            print "PostUp = /usr/local/sbin/wg-homelab fw-up"
            print "PostDown = /usr/local/sbin/wg-homelab fw-up"
            ini = 1; next
        }
        /^\[Peer\]/ { ini = 0 }
        ini && tolower($0) ~ /^[[:space:]]*(dns|table|postup|postdown|preup|predown|saveconfig|mtu)[[:space:]]*=/ { next }
        ini && tolower($0) ~ /^[[:space:]]*address[[:space:]]*=/ {
            sub(/^[^=]*=[[:space:]]*/, "")
            n = split($0, a, /[[:space:]]*,[[:space:]]*/)
            keep = ""
            for (i = 1; i <= n; i++) if (a[i] !~ /:/ && a[i] != "") keep = keep (keep == "" ? "" : ", ") a[i]
            if (keep != "") print "Address = " keep
            next
        }
        { print }
    ' "$file" > "$out"

    grep -q '^Address' "$out" || { rm -f "$out"; die "aucune adresse IPv4 dans ce fichier"; }

    echo "${name} ${tid}" >> "$EXITS"

    systemctl enable "wg-quick@wx-${name}" >/dev/null 2>&1 || true
    systemctl restart "wg-quick@wx-${name}" \
        || { echo "Échec du démarrage : journalctl -u wg-quick@wx-${name}" >&2; fw_up; exit 1; }

    fw_up
    sleep 3
    echo "Sortie '${name}' ajoutée (table ${tid})."
    wg show "wx-${name}" latest-handshakes 2>/dev/null || true
    echo "Test : wg-homelab exit-test"
}

cmd_exit_remove() {
    local name="${1:-}"
    [[ -n "$name" ]] || die "usage : exit-remove <sortie>"
    in_list "$EXITS" "$name" || die "sortie inconnue : ${name}"
    if awk -v n="$name" '$5==n{f=1} END{exit !f}' "$PEERS"; then
        die "des pairs utilisent encore cette sortie : réassigne-les d'abord (set-exit <pair> direct)"
    fi

    systemctl disable --now "wg-quick@wx-${name}" >/dev/null 2>&1 || true
    awk -v n="$name" '$1!=n' "$EXITS" > "${EXITS}.tmp"
    cat "${EXITS}.tmp" > "$EXITS"
    rm -f "${EXITS}.tmp" "${WGDIR}/wx-${name}.conf"
    fw_up
    echo "Sortie '${name}' supprimée."
}

cmd_exit_list() {
    local name tid state hs
    printf '%-12s %-7s %-8s %s\n' SORTIE TABLE ETAT HANDSHAKE
    while read -r name tid; do
        [[ -n "${name:-}" ]] || continue
        if exit_is_up "$name"; then state="active"; else state="ARRETEE"; fi
        hs="$(wg show "wx-${name}" latest-handshakes 2>/dev/null | awk '{print $2}' | head -n 1)"
        if [[ -z "$hs" || "$hs" == "0" ]]; then hs="jamais"; else hs="$(date -d "@${hs}" '+%F %T')"; fi
        printf '%-12s %-7s %-8s %s\n' "$name" "$tid" "$state" "$hs"
    done < "$EXITS"
}

cmd_exit_test() {
    local name tid ip
    ip="$(curl -s --max-time 10 https://api.ipify.org || true)"
    printf '%-12s %s\n' "direct" "${ip:-échec}"
    while read -r name tid; do
        [[ -n "${name:-}" ]] || continue
        ip="$(curl -s --interface "wx-${name}" --max-time 10 https://api.ipify.org || true)"
        printf '%-12s %s\n' "$name" "${ip:-échec (sortie arrêtée ou fournisseur injoignable)}"
    done < "$EXITS"
}

cmd_tor_test() {
    [[ "$WG_TOR" == "true" ]] || die "Tor désactivé (ENABLE_TOR=false)"
    if systemctl is-active --quiet tor@default; then echo "Service Tor : actif"; else echo "Service Tor : ARRÊTÉ (journalctl -u tor@default)"; fi
    journalctl -u tor@default --no-pager 2>/dev/null | grep -o 'Bootstrapped [0-9]*%.*' | tail -n 1 || true
    echo "IP de sortie vue par check.torproject.org (via Tor) :"
    curl -s --max-time 60 --socks5-hostname "127.0.0.1:${TOR_SOCKS}" https://check.torproject.org/api/ip \
        || echo "échec : circuit Tor non établi (réseau du CT ? voir le journal ci-dessus)"
    echo
}

cmd_status() {
    wg show
    echo
    cmd_list
    echo
    cmd_exit_list
    if [[ "$WG_TOR" == "true" ]]; then
        echo
        printf 'Tor : %s\n' "$(systemctl is-active tor@default 2>/dev/null || true)"
    fi
}

usage() {
    cat <<'EOF'
wg-homelab <commande>
  add <nom> <lan|backup|internet|tor> [--exit <sortie>] [--pubkey <clé>]
  add-device <appareil> [sortie...]    un pair internet par sortie (+ direct, + tor si activé)
  tor-test          Tor actif ? IP de sortie
  remove <nom>      show <nom>      list      set-exit <pair> <sortie|direct>
  exit-add <nom> <fichier.conf>   exit-remove <nom>   exit-list   exit-test
  status            fw-up           fw-down
EOF
}

case "${1:-}" in
    add)         shift; cmd_add "$@" ;;
    add-device)  shift; cmd_add_device "$@" ;;
    remove)      shift; cmd_remove "$@" ;;
    show)        shift; cmd_show "$@" ;;
    list)        cmd_list ;;
    set-exit)    shift; cmd_set_exit "$@" ;;
    exit-add)    shift; cmd_exit_add "$@" ;;
    exit-remove) shift; cmd_exit_remove "$@" ;;
    exit-list)   cmd_exit_list ;;
    exit-test)   cmd_exit_test ;;
    status)      cmd_status ;;
    tor-test)    cmd_tor_test ;;
    fw-up)       fw_up ;;
    fw-down)     fw_down ;;
    *)           usage ;;
esac
WGCLI
}

# ----------------------------------------------------------------------------
# Script d'installation exécuté DANS le CT
# ----------------------------------------------------------------------------

wireguard_install_script() {
    cat <<'WGINSTALL'
#!/usr/bin/env bash
set -Eeuo pipefail
export DEBIAN_FRONTEND=noninteractive

# shellcheck disable=SC1091
source /etc/wireguard/homelab.env

apt-get update
apt-get install -y --no-install-recommends wireguard-tools iproute2 iptables qrencode curl ca-certificates

# Test explicite : l'interface WireGuard noyau doit pouvoir être créée dans le CT.
if ! ip link add wgtest type wireguard 2>/dev/null; then
    echo "ERREUR : impossible de créer une interface WireGuard dans ce CT." >&2
    echo "  - sur l'hôte : modprobe wireguard ; lsmod | grep wireguard" >&2
    echo "  - sinon relancer avec WG_UNPRIVILEGED=0 (CT privilégié)" >&2
    exit 42
fi
ip link del wgtest

umask 077
install -d -m 700 /etc/wireguard/clients /etc/wireguard/psk

if [[ ! -f /etc/wireguard/server.key ]]; then
    wg genkey > /etc/wireguard/server.key
    wg pubkey < /etc/wireguard/server.key > /etc/wireguard/server.pub
fi

touch /etc/wireguard/peers.list /etc/wireguard/exits.list

if [[ ! -f /etc/wireguard/wg0.conf ]]; then
    cat > /etc/wireguard/wg0.conf <<WGCONF
[Interface]
Address = ${WG_SERVER_IP}/24
ListenPort = ${WG_PORT}
PrivateKey = $(cat /etc/wireguard/server.key)
MTU = ${WG_MTU}
PostUp = /usr/local/sbin/wg-homelab fw-up
PostDown = /usr/local/sbin/wg-homelab fw-down

WGCONF
fi

# Redémarre automatiquement un tunnel (serveur ou sortie VPN) qui échoue au démarrage.
install -d /etc/systemd/system/wg-quick@.service.d
cat > /etc/systemd/system/wg-quick@.service.d/restart.conf <<'DROPIN'
[Service]
Restart=on-failure
RestartSec=30
DROPIN
systemctl daemon-reload

systemctl enable wg-quick@wg0
systemctl restart wg-quick@wg0
systemctl is-active --quiet wg-quick@wg0

wg show wg0
WGINSTALL
}

# Script exécuté DANS le CT : installe/configure le client Tor (idempotent) ou le désactive.
wireguard_tor_script() {
    cat <<'WGTOR'
#!/usr/bin/env bash
set -Eeuo pipefail
export DEBIAN_FRONTEND=noninteractive
# shellcheck disable=SC1091
source /etc/wireguard/homelab.env

if [[ "${WG_TOR:-false}" != "true" ]]; then
    if systemctl list-unit-files tor@default.service >/dev/null 2>&1; then
        systemctl disable --now tor@default.service tor.service >/dev/null 2>&1 || true
        echo "Tor désactivé dans le CT (les pairs du profil tor n'ont plus de sortie)."
    fi
    exit 0
fi

apt-get update -qq
apt-get install -y --no-install-recommends tor curl ca-certificates

# Client uniquement : jamais de relais ni de sortie. Les ports sont liés aux adresses du CT,
# aucun n'est redirigé depuis l'extérieur.
{
    echo "# Géré par l'installateur homelab : ne pas modifier."
    echo "ClientOnly 1"
    echo "SocksPort 127.0.0.1:9050"
    echo "TransPort ${WG_SERVER_IP}:9040"
    echo "DNSPort ${WG_SERVER_IP}:5353"
    echo "AutomapHostsOnResolve 1"
    echo "VirtualAddrNetworkIPv4 10.192.0.0/10"
    if [[ "${WG_TOR_SOCKS:-true}" == "true" ]]; then
        echo "SocksPort ${WG_CT_IP}:9050"
        echo "SocksPort ${WG_SERVER_IP}:9050"
        echo "SocksPolicy accept 127.0.0.1"
        echo "SocksPolicy accept ${WG_PRIVATE_NET}"
        echo "SocksPolicy accept ${WG_NET}"
        echo "SocksPolicy reject *"
    fi
} > /etc/tor/torrc

# Tor attend l'adresse VPN du serveur : démarré après wg0, relancé avec lui.
install -d /etc/systemd/system/tor@default.service.d
cat > /etc/systemd/system/tor@default.service.d/wireguard.conf <<'DROPIN'
[Unit]
After=wg-quick@wg0.service
Requires=wg-quick@wg0.service

[Service]
Restart=on-failure
RestartSec=20
DROPIN
systemctl daemon-reload
systemctl enable tor.service tor@default.service >/dev/null 2>&1 || true
systemctl restart tor@default.service
sleep 3
systemctl is-active --quiet tor@default.service || { echo "ERREUR : Tor ne démarre pas (journalctl -u tor@default)" >&2; exit 1; }
echo "Tor : client actif (TransPort ${WG_SERVER_IP}:9040, DNS :5353$([[ "${WG_TOR_SOCKS:-true}" == "true" ]] && echo ", SOCKS5 :9050"))."
WGTOR
}

# Fichier d'environnement du CT (valeurs de l'hôte, sans aucun secret).
wireguard_env_file() {
    cat <<EOF
WG_ENDPOINT="$(wg_endpoint)"
WG_PORT="${WG_PORT}"
WG_NET="${WG_NET}"
WG_SERVER_IP="${WG_SERVER_IP}"
WG_MTU="${WG_MTU}"
WG_DNS="$(wg_dns_value)"
WG_DNS_LOCAL="$([[ "${ENABLE_DNS:-false}" == "true" && "${DNS_FOR_WG:-true}" == "true" ]] && printf '%s' "${DNS_IP%%/*}")"
WG_LAN_ROUTES="$(wg_lan_routes)"
WG_BACKUP_DESTS="$(wg_backup_dests)"
WG_BACKUP_PORTS="${WG_BACKUP_PORTS}"
WG_TOR="${ENABLE_TOR:-false}"
WG_TOR_SOCKS="${WG_TOR_SOCKS:-true}"
WG_CT_IP="${WG_IP%%/*}"
WG_PRIVATE_NET="${PRIVATE_NET}"
EOF
}

wireguard_api_server_script() {
    cat <<'PYAPI'
#!/usr/bin/env python3
"""Narrow ProxUI control API for the homelab WireGuard server.

Only the ProxUI CT address and a 256-bit bearer token are accepted. The API
exposes fixed peer operations; it never accepts commands, paths or shell text.
"""
from __future__ import annotations

import hashlib
import hmac
import ipaddress
import json
import os
import re
import ssl
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

BIND = os.environ.get("WG_API_BIND", "0.0.0.0")
PORT = int(os.environ.get("WG_API_PORT", "8765"))
TOKEN = os.environ.get("WG_API_TOKEN", "")
ALLOWED_IP = os.environ.get("WG_API_ALLOWED_IP", "")
CLI = "/usr/local/sbin/wg-homelab"
CLIENTS = Path("/etc/wireguard/clients")
PEERS = Path("/etc/wireguard/peers.list")
CERT_PATH = Path("/etc/wireguard/proxui-api.crt")
KEY_PATH = Path("/etc/wireguard/proxui-api.key")
NAME = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")
PROFILES = {"lan", "backup", "internet", "tor"}
MAX_BODY = 4096
NONCES: dict[str, float] = {}
NONCE_LOCK = threading.Lock()


def configured() -> bool:
    try:
        address = ipaddress.ip_address(ALLOWED_IP)
    except ValueError:
        return False
    allowed_networks = (ipaddress.ip_network("10.0.0.0/8"), ipaddress.ip_network("172.16.0.0/12"), ipaddress.ip_network("192.168.0.0/16"))
    return address.version == 4 and any(address in network for network in allowed_networks) and bool(re.fullmatch(r"[a-f0-9]{64}", TOKEN))


def read_body(handler: BaseHTTPRequestHandler) -> bytes:
    length = handler.headers.get("Content-Length", "0")
    if length == "0":
        return b""
    if not re.fullmatch(r"[1-9][0-9]{0,3}", length) or int(length) > MAX_BODY:
        raise ValueError("invalid_body_size")
    raw = handler.rfile.read(int(length))
    if len(raw) != int(length):
        raise ValueError("invalid_body_size")
    return raw


def parse_json(raw: bytes) -> dict:
    value = json.loads(raw.decode("utf-8", errors="strict"))
    if not isinstance(value, dict):
        raise ValueError("invalid_body")
    return value


def authorized(handler: BaseHTTPRequestHandler, raw_body: bytes) -> bool:
    try:
        peer = str(ipaddress.ip_address(handler.client_address[0]))
        timestamp = handler.headers.get("X-WG-Timestamp", "")
        nonce = handler.headers.get("X-WG-Nonce", "")
        signature = handler.headers.get("X-WG-Signature", "")
        if peer != ALLOWED_IP or not re.fullmatch(r"[0-9]{13}", timestamp):
            return False
        if abs(time.time() * 1000 - int(timestamp)) > 30_000:
            return False
        if not re.fullmatch(r"[a-f0-9]{32}", nonce) or not re.fullmatch(r"[a-f0-9]{64}", signature):
            return False
        canonical = "\n".join((handler.command, urlsplit(handler.path).path, timestamp, nonce, hashlib.sha256(raw_body).hexdigest()))
        expected = hmac.new(bytes.fromhex(TOKEN), canonical.encode("utf-8"), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(signature, expected):
            return False
        now = time.time()
        with NONCE_LOCK:
            for old_nonce, expires in list(NONCES.items()):
                if expires < now:
                    NONCES.pop(old_nonce, None)
            if nonce in NONCES:
                return False
            NONCES[nonce] = now + 60
        return True
    except (ValueError, TypeError):
        return False


def run_cli(*args: str) -> None:
    result = subprocess.run(
        [CLI, *args], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL, shell=False, timeout=30, check=False,
        env={"PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "LANG": "C"},
    )
    if result.returncode != 0:
        raise RuntimeError("wireguard_operation_failed")


def peer_list() -> list[dict[str, str]]:
    result: list[dict[str, str]] = []
    if not PEERS.exists():
        return result
    for line in PEERS.read_text(encoding="utf-8").splitlines():
        parts = line.split()
        if len(parts) != 5 or not NAME.fullmatch(parts[0]) or parts[1] not in PROFILES:
            continue
        result.append({"name": parts[0], "profile": parts[1], "address": parts[2], "exit": parts[4]})
    return result


class Handler(BaseHTTPRequestHandler):
    server_version = "ProxUI-WireGuard/1"
    sys_version = ""

    def log_message(self, _format: str, *args: object) -> None:
        # Never log headers, bodies, keys or config material.
        return

    def send_json(self, status: int, value: object) -> None:
        raw = json.dumps(value, separators=(",", ":"), ensure_ascii=True).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Pragma", "no-cache")
        self.end_headers()
        self.wfile.write(raw)

    def send_text(self, status: int, value: str) -> None:
        raw = value.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Pragma", "no-cache")
        self.end_headers()
        self.wfile.write(raw)

    def send_png(self, value: bytes) -> None:
        self.send_response(200)
        self.send_header("Content-Type", "image/png")
        self.send_header("Content-Length", str(len(value)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Pragma", "no-cache")
        self.end_headers()
        self.wfile.write(value)

    def do_GET(self) -> None:
        if not configured():
            self.send_json(503, {"error": "manager_not_configured"})
            return
        try:
            raw_body = read_body(self)
        except ValueError:
            self.send_json(400, {"error": "invalid_body"})
            return
        if raw_body or not authorized(self, raw_body):
            self.send_json(403, {"error": "forbidden"})
            return
        path = urlsplit(self.path).path
        if path == "/v1/peers":
            self.send_json(200, {"peers": peer_list()})
            return
        qr_match = re.fullmatch(r"/v1/peers/([a-z0-9][a-z0-9_-]{0,31})/qr", path)
        if qr_match:
            config = CLIENTS / (qr_match.group(1) + ".conf")
            if not config.is_file() or config.is_symlink():
                self.send_json(404, {"error": "peer_not_found"})
                return
            try:
                result = subprocess.run(
                    ["/usr/bin/qrencode", "-t", "PNG", "-o", "-"],
                    input=config.read_bytes(), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                    shell=False, timeout=5, check=False,
                    env={"PATH": "/usr/bin:/bin", "LANG": "C"},
                )
                if result.returncode != 0 or not result.stdout.startswith(b"\x89PNG\r\n\x1a\n") or len(result.stdout) > 262144:
                    raise RuntimeError("qr_generation_failed")
                self.send_png(result.stdout)
            except (OSError, RuntimeError, subprocess.TimeoutExpired):
                self.send_json(503, {"error": "qr_generation_failed"})
            return
        match = re.fullmatch(r"/v1/peers/([a-z0-9][a-z0-9_-]{0,31})/config", path)
        if match:
            name = match.group(1)
            config = CLIENTS / (name + ".conf")
            if not config.is_file() or config.is_symlink():
                self.send_json(404, {"error": "peer_not_found"})
                return
            self.send_text(200, config.read_text(encoding="utf-8"))
            return
        self.send_json(404, {"error": "not_found"})

    def do_POST(self) -> None:
        if not configured():
            self.send_json(503, {"error": "manager_not_configured"})
            return
        try:
            raw_body = read_body(self)
        except ValueError:
            self.send_json(400, {"error": "invalid_body"})
            return
        if not authorized(self, raw_body):
            self.send_json(403, {"error": "forbidden"})
            return
        if urlsplit(self.path).path != "/v1/peers":
            self.send_json(404, {"error": "not_found"})
            return
        try:
            body = parse_json(raw_body)
            if set(body) != {"name", "profile"}:
                raise ValueError("invalid_fields")
            name, profile = body["name"], body["profile"]
            if not isinstance(name, str) or not NAME.fullmatch(name):
                raise ValueError("invalid_name")
            if not isinstance(profile, str) or profile not in PROFILES:
                raise ValueError("invalid_profile")
            if any(peer["name"] == name for peer in peer_list()):
                self.send_json(409, {"error": "peer_exists"})
                return
            run_cli("add", name, profile)
            config = CLIENTS / (name + ".conf")
            if not config.is_file() or config.is_symlink():
                run_cli("remove", name)
                raise RuntimeError("peer_config_unavailable")
            # This is the only response that contains the client private key.
            # It is never persisted by ProxUI and is marked non-cacheable.
            self.send_text(201, config.read_text(encoding="utf-8"))
        except (ValueError, UnicodeDecodeError, json.JSONDecodeError):
            self.send_json(400, {"error": "invalid_request"})
        except (OSError, RuntimeError, subprocess.TimeoutExpired):
            self.send_json(503, {"error": "wireguard_operation_failed"})

    def do_DELETE(self) -> None:
        if not configured():
            self.send_json(503, {"error": "manager_not_configured"})
            return
        try:
            raw_body = read_body(self)
        except ValueError:
            self.send_json(400, {"error": "invalid_body"})
            return
        if raw_body or not authorized(self, raw_body):
            self.send_json(403, {"error": "forbidden"})
            return
        path = urlsplit(self.path).path
        match = re.fullmatch(r"/v1/peers/([a-z0-9][a-z0-9_-]{0,31})", path)
        if not match:
            self.send_json(404, {"error": "not_found"})
            return
        name = match.group(1)
        if not any(peer["name"] == name for peer in peer_list()):
            self.send_json(404, {"error": "peer_not_found"})
            return
        try:
            run_cli("remove", name)
            self.send_response(204)
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
        except (OSError, RuntimeError, subprocess.TimeoutExpired):
            self.send_json(503, {"error": "wireguard_operation_failed"})

    def do_PUT(self) -> None:
        self.send_json(405, {"error": "method_not_allowed"})

    def do_PATCH(self) -> None:
        self.send_json(405, {"error": "method_not_allowed"})


if __name__ == "__main__":
    if not configured():
        raise SystemExit("WG API configuration is invalid")
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.load_cert_chain(certfile=str(CERT_PATH), keyfile=str(KEY_PATH))
    server = ThreadingHTTPServer((BIND, PORT), Handler)
    server.socket = context.wrap_socket(server.socket, server_side=True)
    server.serve_forever()

PYAPI
}
# Installe le control-plane HTTP privé du CT WireGuard. Le secret reste dans
# un fichier root-only du CT et dans le .env root-only de ProxUI.
wg_proxui_api_install() {
    local token env_tmp unit_tmp api_tmp cert_tmp server_ip
    token="$(pct exec "$WG_ID" -- bash -lc "sed -n 's/^WG_API_TOKEN=//p' /etc/wireguard/proxui-api.env" 2>/dev/null | tr -d '\r\n')"
    if [[ ! "$token" =~ ^[a-f0-9]{64}$ ]]; then token="$(openssl rand -hex 32)"; fi
    [[ "${PROXUI_IP:-}" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}(/([0-9]|[12][0-9]|3[0-2]))?$ ]] || die "PROXUI_IP doit être une adresse IPv4 valide pour sécuriser l'API WireGuard."
    env_tmp="$(mktemp)"
    cat > "$env_tmp" <<EOF_WGAPI
WG_API_BIND=0.0.0.0
WG_API_PORT=8765
WG_API_TOKEN=$token
WG_API_ALLOWED_IP=${PROXUI_IP%%/*}
EOF_WGAPI
    pct push "$WG_ID" "$env_tmp" /etc/wireguard/proxui-api.env --perms 0600
    rm -f "$env_tmp"
    server_ip="${WG_IP%%/*}"
    [[ "$server_ip" =~ ^[0-9.]+$ ]] || die "WG_IP doit être une IPv4 valide pour le certificat TLS de gestion."
    cert_tmp="$(mktemp)"
    cat > "$cert_tmp" <<EOF_WGCERT
#!/usr/bin/env bash
set -Eeuo pipefail
if [[ ! -s /etc/wireguard/proxui-api.crt || ! -s /etc/wireguard/proxui-api.key ]] || ! openssl x509 -in /etc/wireguard/proxui-api.crt -noout -ext subjectAltName 2>/dev/null | grep -Fq "IP Address:$server_ip"; then
    openssl req -x509 -newkey rsa:3072 -sha256 -nodes -days 3650 \
        -keyout /etc/wireguard/proxui-api.key -out /etc/wireguard/proxui-api.crt \
        -subj "/CN=wireguard-manager" \
        -addext "subjectAltName=IP:$server_ip" \
        -addext "basicConstraints=critical,CA:TRUE" \
        -addext "keyUsage=critical,digitalSignature,keyEncipherment,keyCertSign" \
        -addext "extendedKeyUsage=serverAuth"
fi
chmod 0600 /etc/wireguard/proxui-api.key
chmod 0644 /etc/wireguard/proxui-api.crt
EOF_WGCERT
    pct push "$WG_ID" "$cert_tmp" /root/wg-api-cert.sh --perms 0700
    rm -f "$cert_tmp"
    pct exec "$WG_ID" -- /root/wg-api-cert.sh
    pct exec "$WG_ID" -- rm -f /root/wg-api-cert.sh
    api_tmp="$(mktemp)"
    wireguard_api_server_script > "$api_tmp"
    pct push "$WG_ID" "$api_tmp" /usr/local/sbin/wg-proxui-api.py --perms 0700
    rm -f "$api_tmp"
    unit_tmp="$(mktemp)"
    cat > "$unit_tmp" <<'EOF_WGUNIT'
[Unit]
Description=ProxUI restricted WireGuard peer management API
After=network-online.target wg-quick@wg0.service
Wants=network-online.target
Requires=wg-quick@wg0.service

[Service]
Type=simple
User=root
Group=root
EnvironmentFile=/etc/wireguard/proxui-api.env
ExecStartPre=/bin/sh -c '/usr/sbin/iptables -C INPUT -p tcp -s "$WG_API_ALLOWED_IP" --dport 8765 -j ACCEPT || /usr/sbin/iptables -I INPUT 1 -p tcp -s "$WG_API_ALLOWED_IP" --dport 8765 -j ACCEPT'
ExecStartPre=/bin/sh -c '/usr/sbin/iptables -C INPUT -p tcp --dport 8765 -j DROP || /usr/sbin/iptables -I INPUT 2 -p tcp --dport 8765 -j DROP'
ExecStart=/usr/bin/python3 /usr/local/sbin/wg-proxui-api.py
ExecStopPost=/bin/sh -c '/usr/sbin/iptables -D INPUT -p tcp -s "$WG_API_ALLOWED_IP" --dport 8765 -j ACCEPT 2>/dev/null || true; /usr/sbin/iptables -D INPUT -p tcp --dport 8765 -j DROP 2>/dev/null || true'
Restart=on-failure
RestartSec=3
TimeoutStartSec=10
TimeoutStopSec=5
UMask=0077
NoNewPrivileges=true
ProtectSystem=full
ProtectHome=true
PrivateTmp=true
ReadWritePaths=/etc/wireguard
CapabilityBoundingSet=CAP_NET_ADMIN CAP_NET_RAW
AmbientCapabilities=CAP_NET_ADMIN CAP_NET_RAW
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
LockPersonality=true
MemoryMax=128M
TasksMax=16

[Install]
WantedBy=multi-user.target
EOF_WGUNIT
    pct push "$WG_ID" "$unit_tmp" /etc/systemd/system/wg-proxui-api.service --perms 0644
    rm -f "$unit_tmp"
    pct exec "$WG_ID" -- systemctl daemon-reload
    pct exec "$WG_ID" -- systemctl enable wg-proxui-api.service
    pct exec "$WG_ID" -- systemctl restart wg-proxui-api.service
    WG_API_TOKEN="$token"
}

# Pousse (ou met à jour) le CLI et l'environnement dans le CT.
wg_push_files() {

    local tmp

    tmp="$(mktemp)"
    wireguard_env_file > "$tmp"
    pct exec "$WG_ID" -- mkdir -p /etc/wireguard
    pct push "$WG_ID" "$tmp" /etc/wireguard/homelab.env --perms 0600
    rm -f "$tmp"

    tmp="$(mktemp)"
    wireguard_cli_script > "$tmp"
    pct push "$WG_ID" "$tmp" "$WG_CLI" --perms 0700
    rm -f "$tmp"

    pct exec "$WG_ID" -- test -x "$WG_CLI" \
        || die "Le CLI ${WG_CLI} est absent ou non exécutable dans le CT ${WG_ID}."
}

# ----------------------------------------------------------------------------
# Création du CT
# ----------------------------------------------------------------------------

create_wireguard_ct() {

    if pct status "$WG_ID" >/dev/null 2>&1; then

        warn "CT ${WG_ID} existe déjà : création ignorée, mise à jour du CLI et de l'environnement."

        pct start "$WG_ID" >/dev/null 2>&1 || true
        pct_wait_for_network "$WG_ID"
        wg_push_files

        # Installation précédente interrompue : WireGuard n'est pas dans le CT.
        if ! pct exec "$WG_ID" -- test -f /etc/wireguard/wg0.conf; then
            warn "WireGuard n'est pas installé dans le CT ${WG_ID} (installation précédente interrompue) : installation."
            local SCRIPT
            SCRIPT="$(mktemp)"
            wireguard_install_script > "$SCRIPT"
            pct_push_script "$WG_ID" "$SCRIPT" "/root/install-wireguard.sh"
            pct exec "$WG_ID" -- bash /root/install-wireguard.sh \
                || die "Échec de l'installation de WireGuard dans le CT ${WG_ID} (voir les messages ci-dessus)."
            pct exec "$WG_ID" -- rm -f /root/install-wireguard.sh || true
            rm -f "$SCRIPT"
        fi

        wg_proxui_api_install
        return 0
    fi

    download_debian_lxc_template

    local TEMPLATE="$DOWNLOADED_TEMPLATE"

    info "Création du CT WireGuard ${WG_ID}..."

    # Pas de mot de passe root : accès par "pct enter ${WG_ID}" depuis l'hôte.
    pct create "$WG_ID" \
        "$TEMPLATE" \
        --hostname "$WG_HOSTNAME" \
        --cores "$WG_CORES" \
        --memory "$WG_MEMORY" \
        --swap 128 \
        --rootfs "${GUEST_STORAGE}:${WG_DISK%G}" \
        --net0 "name=eth0,bridge=${PRIVATE_BRIDGE},firewall=1,gw=${WG_GATEWAY},ip=${WG_IP}" \
        --unprivileged "$WG_UNPRIVILEGED" \
        --onboot 1

    pct start "$WG_ID"

    pct_wait_for_network "$WG_ID"

    wg_push_files

    local SCRIPT
    SCRIPT="$(mktemp)"
    wireguard_install_script > "$SCRIPT"

    pct_push_script "$WG_ID" "$SCRIPT" "/root/install-wireguard.sh"

    pct exec "$WG_ID" -- bash /root/install-wireguard.sh \
        || die "Échec de l'installation de WireGuard dans le CT ${WG_ID} (voir les messages ci-dessus)."

    pct exec "$WG_ID" -- rm -f /root/install-wireguard.sh || true
    rm -f "$SCRIPT"

    wg_proxui_api_install
    info "WireGuard installé dans le CT ${WG_ID}."
}

# Crée les pairs de WG_PEERS ("nom:profil") absents. Relançable sans risque.
wg_create_default_peers() {

    local entry name profile

    for entry in $WG_PEERS; do

        if [[ "$entry" != *:* ]]; then
            warn "WG_PEERS : « ${entry} » ignoré (format attendu nom:profil, ex. pc:lan ; profils : lan | backup | internet | tor)."
            continue
        fi

        name="${entry%%:*}"
        profile="${entry#*:}"

        # Le nom d'un pair : a-z, 0-9, - et _ (32 max) ; on normalise (majuscules, accents, espaces, points...)
        local clean
        clean="$(printf '%s' "$name" | iconv -f UTF-8 -t ASCII//TRANSLIT 2>/dev/null || printf '%s' "$name")"
        clean="$(printf '%s' "${clean,,}" | sed -E 's/[^a-z0-9_-]+/-/g; s/^[^a-z0-9]+//; s/-+$//' | cut -c1-32)"
        [[ -n "$clean" ]] || { warn "WG_PEERS : nom « ${name} » inutilisable, entrée ignorée."; continue; }
        if [[ "$clean" != "$name" ]]; then
            info "WireGuard : pair « ${name} » renommé « ${clean} » (caractères autorisés : a-z, 0-9, - et _)."
            name="$clean"
        fi
        case "$profile" in
            lan | backup | internet | tor) ;;
            *) warn "WG_PEERS : profil « ${profile} » inconnu pour « ${name} » (lan | backup | internet | tor) : entrée ignorée."; continue ;;
        esac

        if pct exec "$WG_ID" -- grep -q "^${name} " /etc/wireguard/peers.list; then
            info "WireGuard : pair '${name}' déjà présent."
            continue
        fi

        pct exec "$WG_ID" -- "$WG_CLI" add "$name" "$profile"
    done
}

verify_wireguard() {

    info "WireGuard : vérification..."

    pct exec "$WG_ID" -- wg show wg0 \
        || warn "WireGuard : l'interface wg0 n'est pas active dans le CT ${WG_ID}."

    iptables -t nat -C PREROUTING \
        -d "${LAN_IP}" -p udp --dport "$WG_PORT" \
        -j DNAT --to-destination "${WG_IP%%/*}:${WG_PORT}" >/dev/null 2>&1 \
        || warn "WireGuard : redirection UDP ${WG_PORT} de l'hôte absente."

    info "WireGuard : n'oublie pas la redirection UDP ${WG_PORT} -> ${LAN_IP} sur ta box."
}

# Installe (ou désactive) le client Tor dans le CT, puis réapplique le pare-feu. Relançable sans risque :
# ./install.sh --run wg_tor_setup
wg_tor_setup() {

    local tmp
    wg_push_files

    tmp="$(mktemp)"
    wireguard_tor_script > "$tmp"
    pct_push_script "$WG_ID" "$tmp" "/root/install-tor.sh"
    rm -f "$tmp"

    if pct exec "$WG_ID" -- bash /root/install-tor.sh; then
        if [[ "${ENABLE_TOR:-false}" == "true" ]]; then
            info "Tor : client installé dans le CT ${WG_ID} (profil tor : ./install.sh --run wg_add_peer <nom> tor ; test : ./install.sh --run wg_test_tor)."
        fi
    else
        warn "Tor : l'installation dans le CT ${WG_ID} a échoué (voir les messages ci-dessus) ; le profil tor reste inutilisable."
    fi

    pct exec "$WG_ID" -- rm -f /root/install-tor.sh || true
    pct exec "$WG_ID" -- "$WG_CLI" fw-up || warn "WireGuard : fw-up échoué (WireGuard installé dans le CT ?)."
}

deploy_wireguard() {

    configure_wireguard_host
    create_wireguard_ct
    wg_tor_setup
    wg_create_default_peers
    verify_wireguard
}

# ----------------------------------------------------------------------------
# Commandes de gestion depuis l'hôte : ./install.sh --run wg_<commande>
# ----------------------------------------------------------------------------

wg_add_peer()    { pct exec "$WG_ID" -- "$WG_CLI" add "$@"; }
wg_add_device()  { pct exec "$WG_ID" -- "$WG_CLI" add-device "$@"; }
wg_show_peer()   { pct exec "$WG_ID" -- "$WG_CLI" show "$@"; }
wg_remove_peer() { pct exec "$WG_ID" -- "$WG_CLI" remove "$@"; }
wg_list_peers()  { pct exec "$WG_ID" -- "$WG_CLI" list; }
wg_set_exit()    { pct exec "$WG_ID" -- "$WG_CLI" set-exit "$@"; }
wg_list_exits()  { pct exec "$WG_ID" -- "$WG_CLI" exit-list; }
wg_test_exits()  { pct exec "$WG_ID" -- "$WG_CLI" exit-test; }
wg_status()      { pct exec "$WG_ID" -- "$WG_CLI" status; }
wg_test_tor()    { pct exec "$WG_ID" -- "$WG_CLI" tor-test; }

# Importe une configuration WireGuard de fournisseur VPN comme sortie.
# Usage : wg_add_exit <nom> </chemin/fichier.conf>
wg_add_exit() {

    local name="${1:-}" file="${2:-}"

    [[ -n "$name" && -f "$file" ]] || die "Usage : wg_add_exit <nom> </chemin/fichier.conf>"

    pct push "$WG_ID" "$file" "/root/exit-${name}.conf" --perms 0600
    pct exec "$WG_ID" -- "$WG_CLI" exit-add "$name" "/root/exit-${name}.conf" || {
        pct exec "$WG_ID" -- rm -f "/root/exit-${name}.conf"
        die "Import de la sortie '${name}' échoué."
    }
    pct exec "$WG_ID" -- rm -f "/root/exit-${name}.conf"

    info "Sortie '${name}' importée. Tu peux supprimer ${file} de l'hôte : ./install.sh --run wg_test_exits pour vérifier."
}

# Met à jour le CLI et l'environnement d'un CT existant (sans toucher aux clés).
wg_update_cli() {

    wg_push_files
    pct exec "$WG_ID" -- "$WG_CLI" fw-up
    info "WireGuard : CLI et environnement mis à jour dans le CT ${WG_ID}."
}
