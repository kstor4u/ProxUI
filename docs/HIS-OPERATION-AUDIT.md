# Audit des opérations HIS exposables par ProxUI

**État : audit initial, non activé en production — 21 décembre 2026**

Ce document distingue les fonctions présentes dans HIS des opérations réellement autorisées à un futur agent. La présence d'une fonction ou d'un raccourci CLI ne constitue jamais une autorisation d'exécution distante.

## Règle de sécurité non négociable

`install.sh --run <fonction> [arguments...]` charge les modules puis exécute directement `"$@"`. Le premier argument devient donc un nom de fonction shell et les suivants ses arguments. Ce mécanisme est une interface locale d'administration, pas une API distante.

L'agent ne doit jamais transmettre une valeur reçue du réseau à ce dispatcher. Il devra appeler uniquement des wrappers locaux codés en dur, chacun avec :
- une fonction HIS précise, auditée et sans nom de fonction fourni par le client ;
- un schéma strict des paramètres (types, bornes, formats et valeurs autorisées) ;
- une validation de l'état préalable et de l'identité de l'invité ;
- une sortie expurgée et bornée ;
- une journalisation d'audit avec identifiant de requête ;
- une politique de délai maximal et d'idempotence.

Aucun shell libre, `bash -c` distant, chemin arbitraire, nom de fonction arbitraire ou argument positionnel libre ne sera accepté.

## Opérations candidates en lecture seule

| Composant | Fonction HIS observée | Effets observés | Décision |
|---|---|---|---|
| ProxUI (CT 114) | `proxui_status` | `pct status`, puis `pct exec` fixe pour `docker compose ps` | Candidate lecture seule. Wrapper dédié à écrire et tester. |
| CrowdSec (CT SWAG 101) | `crowdsec_status` | Listes bouncers, décisions, alertes récentes et métriques via `cscli` | Candidate lecture seule, mais les IP/alertes sont des données sensibles ; filtrage et limitation indispensables. |
| Applications web dynamiques | `webapps_status` | Lit la configuration et consulte les états CT ; affiche noms, domaines, IP, ressources et bases | Candidate lecture seule après validation du format des noms et expurgation des domaines/IP. Ne jamais accepter de nom client pour cette fonction de statut global. |

Ces fonctions ne sont **pas encore autorisées** par un agent. Elles sont seulement les premières candidates identifiées par lecture du code.

## Fonctions explicitement non autorisées à ce stade

| Composant | Fonction(s) observée(s) | Motif |
|---|---|---|
| ProxUI | `proxui_update` | `git pull` et reconstruction/redémarrage de la stack. Mutation à fort impact. |
| ProxUI | `reconfigure_proxui` | Peut démarrer le CT et modifier la configuration SWAG. |
| ProxUI | `proxui_bootstrap_disable` | Modifie un secret/paramètre et recrée le backend. |
| ProxUI | `create_proxui_ct` | Création d'infrastructure, installation de paquets et génération de secrets. |
| CrowdSec | `crowdsec_ban`, `crowdsec_unban` | Modifient les décisions de sécurité ; aucune API distante avant conception d'une confirmation et validation IP stricte. |
| Webapps | `webapp_add`, `webapp_deploy`, `webapp_remove`, `webapp_restart`, `webapp_mongo_restore` | Création/suppression de CT, déploiement, redémarrage ou restauration de base. Paramètres et noms dynamiques à fort risque. |
| SWAG | `verify_swag_certificate` | Peut sauvegarder des certificats et attend jusqu'à trois minutes ; pas un statut pur. |
| Docker / Nextcloud | `nextcloud_reinstall`, `nextcloud_office_use`, fonctions de configuration | Certaines variantes suppriment des données, changent les éditeurs ou modifient les stacks ; audit individuel nécessaire. |

## Matrice de maturité

- **Lecture seule** : trois fonctions candidates repérées, aucune wrapperisée.
- **Configuration** : aucune fonction autorisée à distance.
- **Installation / mise à jour** : aucune fonction autorisée à distance.
- **Suppression / restauration** : interdites à l'agent à ce stade.
- **Agent hôte mTLS** : non implémenté.
- **Endpoint HTTP de soumission de jobs** : absent ; le contrat Zod existant n'est pas exposé.

## Prochaine séquence d'implémentation

1. Écrire des wrappers locaux fixes pour les statuts ProxUI et CrowdSec, puis les tester sur hôte de préproduction.
2. Ajouter un endpoint agent mTLS séparé, avec identité mutuelle, timestamp, anti-rejeu, requestId et allowlist de wrappers.
3. N'ajouter les opérations de configuration qu'après revue fonction par fonction et tests d'idempotence.
4. Exiger une confirmation explicite, liée au résumé de l'action, pour toute opération destructive.
5. Conserver l'API catalogue actuelle en lecture seule jusqu'à validation complète de cette chaîne.

**Aucune opération listée dans ce document ne doit être considérée comme exécutable depuis ProxUI aujourd'hui.**
