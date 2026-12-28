###############################################################################
#                 RÔLE DU SERVEUR : PRODUCTION OU PRÉPRODUCTION               #
###############################################################################

# SERVER_ROLE=preprod : les ports 80/443 de la box vont au serveur de production, qui relaie
# preprod.<domaine> (PREPROD_SUBDOMAIN). Le serveur de préproduction ne peut donc pas obtenir de
# certificat Let's Encrypt et ne doit agir sur rien de partagé avec la production :
#   - SWAG sert un certificat auto-signé (le relais de production ne le vérifie pas) ;
#   - pas de copie hors site (données d'essai jamais mélangées aux vraies) ;
#   - pas de zone DNS à publier, pas de contrôle DNS, pas de relais vers une autre préproduction ;
#   - messages Telegram préfixés [PREPROD] (utiliser un bot DÉDIÉ).

is_preprod() { [[ "${SERVER_ROLE:-prod}" == "preprod" ]]; }

check_server_role() {

    case "${SERVER_ROLE:-prod}" in
        prod) return 0 ;;
        preprod) ;;
        *) die "SERVER_ROLE : « ${SERVER_ROLE} » inconnu (prod | preprod)." ;;
    esac

    [[ -z "${PREPROD_SUBDOMAIN:-}" && -z "${PREPROD_IP:-}" ]] \
        || die "SERVER_ROLE=preprod : laisse PREPROD_SUBDOMAIN et PREPROD_IP vides (le relais se configure sur la production)."

    info "Rôle du serveur : PRÉPRODUCTION (certificat auto-signé, pas de copie hors site ni de zone DNS)."
}
