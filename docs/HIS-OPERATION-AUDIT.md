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


## Audit approfondi des deux premières candidates (21 décembre 2026)

### ProxUI — `proxui_status`

Le corps de la fonction HIS appelle :
- `pct status "$PROXUI_ID"` ;
- puis `pct exec "$PROXUI_ID" -- bash -lc 'cd /opt/proxui/source/deployment && docker compose ps'`.

Les commandes et le chemin sont fixes dans le code HIS ; aucun argument utilisateur n'est nécessaire. Cela reste une **candidate**, pas une opération autorisée : il faut encore vérifier que le wrapper ne peut pas hériter d'un `PROXUI_ID` modifié, borner la sortie de Compose, définir un timeout global et traiter séparément « CT absent », « CT arrêté » et « Docker indisponible ». Le wrapper doit utiliser un identifiant CT constant issu d'une configuration root-owned validée, pas une valeur du corps HTTP.

### CrowdSec — `crowdsec_status`

La fonction appelle quatre commandes `cscli` dans le CT SWAG :
- `bouncers list` ;
- `decisions list` ;
- `alerts list --limit 10` ;
- `metrics show acquisition`.

Deux problèmes empêchent son exposition telle quelle :
1. Les quatre commandes sont suivies de `|| true` : une panne ou un échec d'authentification peut être présenté comme un succès avec des sections vides ou partielles.
2. Les décisions et alertes contiennent des adresses IP et des éléments de sécurité opérationnels. Les transmettre tels quels au backend et à l'interface augmente inutilement la surface de divulgation.

Décision : ne pas wrapperiser `crowdsec_status` en l'état. Concevoir une nouvelle sortie dédiée et minimale (état de disponibilité, présence du bouncer attendu, compteurs agrégés), sans IP, détails d'alertes ni journaux bruts. Chaque sous-commande doit avoir un code de retour contrôlé ; une erreur doit produire un état `failed` explicite, jamais un succès silencieux.

### Chargement des modules HIS : point bloquant pour le lanceur

`install.sh` source tous les fichiers de `MANIFEST`, et `MANIFEST` termine par `main.sh`. Or `main.sh` contient un dispatcher exécuté au chargement : il traite les arguments du processus et, avec `--run`, exécute directement `"$@"`. Il ne peut donc pas être utilisé comme simple bibliothèque par un agent.

En conséquence :
- l'agent ne doit appeler ni `install.sh --run`, ni `main.sh --run` ;
- le wrapper ne doit pas sourcer `install.sh` tel quel ;
- un futur chargeur dédié devra sourcer une liste explicite de modules nécessaires en excluant `main.sh`, depuis un répertoire root-owned non modifiable par ProxUI ;
- le chargement de configuration devra être non interactif, contrôlé et limité aux fichiers locaux de confiance ;
- le wrapper appellera ensuite directement une fonction HIS codée en dur, après vérification de ses préconditions.

Cette contrainte doit être couverte par un test négatif : une requête réseau ne doit jamais pouvoir choisir le fichier source, le module chargé, le nom de fonction ou les arguments positionnels.

## Contrat minimal de sortie d'un wrapper (proposition)

Chaque wrapper doit produire un seul objet JSON borné, sur stdout, et réserver stderr aux diagnostics expurgés. Champs recommandés :

```json
{
  "schemaVersion": 1,
  "serviceId": "proxui",
  "operation": "status",
  "guestId": 114,
  "state": "running",
  "components": [
    { "name": "backend", "state": "running" },
    { "name": "frontend", "state": "running" },
    { "name": "mongodb", "state": "running" }
  ],
  "observedAt": "2026-12-21T00:00:00Z"
}
```

Valeurs d'état fermées : `running`, `stopped`, `degraded`, `not_found`, `unknown`, `failed`. Pas de logs bruts, variables d'environnement, IP, domaines, chemins arbitraires ou sortie libre de commandes. La taille maximale, le timeout et le nombre de composants doivent être bornés. Le code de sortie doit distinguer une observation valide d'une erreur technique.

Ce format est une proposition de contrat, pas une sortie actuellement implémentée.


## Première sonde isolée créée dans HIS (21 décembre 2026)

Le dépôt HIS contient maintenant `agent/wrappers/proxui_status.py`, une sonde autonome en lecture seule pour le CT 114.

Choix volontaire : elle **ne rappelle pas** la fonction HIS `proxui_status`. Celle-ci passe par `pct exec ... bash -lc`; pour cette première opération, la sonde autonome est plus petite et évite de charger le dispatcher HIS ou des variables de configuration générales.

Garde-fous codés :
- identifiant CT 114 constant, aucun argument CLI accepté ;
- chemins de commandes fixes et arguments transmis sous forme de tableau, sans shell ;
- pas de source de `install.sh`, `MANIFEST` ou `main.sh` ;
- timeout par commande, limite de sortie, stderr supprimé des commandes système ;
- noms de composants limités à `backend`, `frontend`, `mongodb` ;
- sortie JSON réduite, erreurs techniques sous forme de codes fixes.

Tests automatisés :
- liste blanche des composants et normalisation d'état ;
- rejet d'une sortie Compose vide/invalide ;
- absence d'exécution dans un CT arrêté ;
- vérification du nombre d'appels et du caractère fixe des commandes.

Le run CI HIS `50700108911` (commit `5d468542`) est **success** : syntaxe Bash, tests de la sonde et validation du MANIFEST réussis. Un commit documentaire ultérieur `4ce35fa` a sa CI encore en attente au dernier contrôle.

**Limites restantes :** sonde non installée, non appelée par ProxUI, pas de service agent, pas de listener réseau, pas de mTLS, pas de file de jobs. Les tests simulent les commandes ; ils ne prouvent pas encore le comportement sur un vrai hôte Proxmox. La sonde reste donc candidate et non autorisée en production.


## Mise à jour des sondes isolées (21 décembre 2026)

Depuis l'audit initial, HIS contient trois sondes candidates autonomes, toutes en lecture seule :

| Sonde | Cible fixe | Observation | Limites |
|---|---:|---|---|
| `proxui_status.py` | CT 114 | État CT + état agrégé des services Compose ProxUI | N'expose pas les logs ni la sortie brute ; format Compose à valider en préproduction. |
| `docker_vm_status.py` | VM 103 | État d'alimentation Proxmox de la VM Docker | Ne vérifie ni Docker Engine ni les applications. |
| `docker_engine_status.py` | VM 103 | État systemd du service Docker via QEMU Guest Agent | La commande invitée fixe `systemctl is-active docker` est exécutée avec les privilèges du QGA (normalement root) ; elle ne doit pas être remplacée par une commande ou un nom d'unité fourni par le client. Ne vérifie pas les conteneurs. |

Les trois sondes :
- refusent les arguments CLI ;
- utilisent des chemins et arguments codés en dur, sans shell ;
- bornent le temps et la sortie des processus ;
- terminent le groupe de processus enfant en cas de timeout/dépassement ;
- renvoient un JSON réduit et des codes d'erreur fixes.

Le statut Docker Engine s'appuie sur `qm guest exec`, documenté par Proxmox comme une exécution via QEMU Guest Agent avec une option de délai synchrone. La réponse JSON est contrôlée : processus terminé, sortie non tronquée, codes de retour autorisés et état de service strictement limité. Cela doit encore être confirmé sur la version Proxmox et la VM réelles.

CI HIS :
- sonde VM Docker : run `50700461143` success, tests `50700466022` success ;
- durcissement des processus : runs `50700630383` et `50700633943` success ;
- les premiers essais de la sonde QGA ont révélé un défaut de fixture de test ; les commits ultérieurs ont corrigé le fixture et durci le parseur. Ne pas considérer les runs en échec initiaux comme la validation finale.

**Important :** ces sondes restent du code de développement. Elles ne sont ni installées sur l'hôte, ni exposées par un agent, ni appelées par ProxUI. Aucun service systemd, listener, mTLS, anti-rejeu ou endpoint d'exécution n'existe. Aucune action distante n'est autorisée.


### Sonde applicative Docker (candidate, 21 décembre 2026)

HIS contient maintenant `agent/wrappers/docker_apps_status.py`, une sonde autonome en lecture seule pour VM 103. Elle connaît uniquement les stacks Compose créées par `vm/30-docker.sh` :

- Nextcloud : `nextcloud-db`, `nextcloud`
- Sync-in : `syncin-db`, `syncin`
- Immich : `immich-server`, `immich-machine-learning`, `immich-redis`, `immich-db`
- Home Assistant : `homeassistant`
- Jellyfin : `jellyfin`
- Collabora : `collabora`
- OnlyOffice : `onlyoffice`

Pour chaque fichier Compose d'un chemin fixe, elle vérifie son existence puis appelle via QEMU Guest Agent `docker compose -f <chemin fixe> ps --all --format json`. Les fichiers absents sont ignorés (applications non installées/désactivées) ; un service attendu absent d'une stack existante est signalé `not_found`. Les états de conteneur et de santé sont normalisés et agrégés.

La sonde ne retourne ni ID/nom de conteneur, image, port, IP, variable d'environnement ni journal. Elle rejette les services inconnus, doublons, états inconnus, réponses QGA incomplètes ou tronquées, et n'accepte aucun argument CLI.

**Limites importantes :**
- ARR est désormais audité dans `vm/40-arr.sh` : services requis `prowlarr`, `sonarr`, `radarr`, services optionnels `qbittorrent` et `gluetun` (selon la configuration VPN et la présence du fichier WireGuard).
- Les fixtures de tests sont simulées ; le format réel de sortie de la version Docker Compose installée doit être vérifié sur la VM de préproduction.
- Le statut « running » confirme l'état du conteneur et, quand disponible, son healthcheck ; il ne prouve pas le bon fonctionnement métier de l'application.
- Le fichier Compose présent est utilisé comme indicateur d'installation ; aucun état d'activation distinct n'est actuellement remonté.
- La sonde reste non installée et non autorisée à distance.

Aucune de ces sondes n'est branchée à un agent ou à l'interface ProxUI. La supervision applicative reste une capacité candidate jusqu'à revue et validation live.


## Vérification des sondes Docker et état CI (21 décembre 2026)

La sonde applicative Docker couvre désormais également ARR :
- services requis : `prowlarr`, `sonarr`, `radarr` ;
- services optionnels : `qbittorrent`, `gluetun`, uniquement s'ils apparaissent dans la sortie Compose.

La correction finale des fixtures de test est commitée dans HIS (`98f7d03d`). Le run HIS `50701021409` est **success**. Le run ProxUI `50700994458` est également **success** sur les trois jobs (backend, frontend, images/Compose). Ces résultats valident les suites automatisées correspondantes, pas le comportement sur les hôtes réels.

### Nouvelle candidate : SWAG (CT 101)

HIS contient maintenant `agent/wrappers/swag_status.py`, son test unitaire et sa documentation :
- CT 101 fixé dans le code ;
- si le CT est arrêté, aucune commande n'est exécutée dans le guest ;
- si le CT tourne, une commande fixe `docker inspect` lit uniquement l'état du conteneur `swag` ;
- aucun shell, argument CLI, chemin ou nom de conteneur contrôlé par l'appelant ;
- sortie bornée, timeout, états normalisés et erreurs fermées.

Cette sonde ne vérifie pas la validité des certificats, la configuration Nginx, les domaines ou l'accessibilité externe. Elle reste candidate en attente de CI puis de validation sur préproduction.

### Périmètre restant

Les sondes disponibles dans HIS sont toujours des programmes isolés de développement : ProxUI CT 114, Docker VM 103 (alimentation, moteur Docker, applications Compose) et SWAG CT 101. Elles ne sont ni installées ni joignables à distance. Le catalogue ProxUI reste strictement en lecture seule.


### Résultats CI des sondes et candidate MONITOR (21 décembre 2026)

- HIS run `50701021409` : **success** pour les tests de la sonde applicative Docker, après correction de la fixture.
- ProxUI run `50700994458` : **success** pour backend, frontend et validation des images/Compose.
- HIS run `50702547622` : **success** ; les étapes incluent la suite `python3 -m unittest discover -s agent/tests -v`, la syntaxe Bash et le MANIFEST. Cette exécution couvre la sonde SWAG ajoutée juste avant ce run.

Une nouvelle candidate `agent/wrappers/monitor_status.py` est ajoutée dans HIS pour le CT 110 :
- CT et chemin Compose fixes (`/opt/monitor/docker-compose.yml`) ;
- allowlist des services optionnels `uptime-kuma`, `ntfy`, `homepage` ;
- seuls les services effectivement renvoyés par Compose sont présentés, car leur activation est indépendante ;
- état normalisé, healthcheck pris en compte, pas de métadonnées de conteneur ni de logs.

La CI des commits MONITOR est en cours au moment de cette mise à jour. La sonde reste candidate jusqu'à succès CI et validation live. Elle ne confirme pas l'accessibilité HTTP des applications.


Le run HIS `50702631269` est maintenant **success** sur le commit documentaire qui inclut la sonde MONITOR et ses tests. Les étapes Bash, tests Python de toutes les sondes et validation MANIFEST sont passées. Le commit suivant ne fait que renommer l'étape CI pour indiquer qu'elle teste toutes les sondes ; son run est encore en file d'attente. La sonde MONITOR est donc validée par tests automatisés, mais pas sur le CT réel.


## Extension des sondes DNS et Mail (21 décembre 2026)

Deux nouvelles sondes fixes et read-only ont été ajoutées dans HIS :

- **DNS (CT 109)** : vérifie l'état du CT puis l'état systemd exact de `AdGuardHome`. Aucun appel à l'API AdGuard, aucune lecture de statistiques, requêtes DNS, clients, règles, upstreams ou secrets. Un service inactif/failed est signalé dégradé.
- **Mail (CT 108)** : vérifie l'état du CT puis le seul service Compose `mailserver` dans `/opt/mail/docker-compose.yml`. La sortie est réduite à un état normalisé. Aucun compte, message, file SMTP, adresse, configuration ou log n'est exposé.

Limites : ces sondes vérifient un état de processus/conteneur, pas la résolution DNS, le filtrage, la connectivité SMTP/IMAP, le TLS ou la délivrabilité. Les tests sont simulés et ne remplacent pas une validation sur les CT réels.

Les deux sondes et leurs tests sont commités dans HIS. Leurs runs CI sont en attente au moment de cette mise à jour ; aucune validation automatisée n'est revendiquée pour ces deux nouveaux wrappers tant que ces runs ne sont pas terminés.


Les quatre runs HIS relatifs aux sondes DNS et Mail sont terminés avec succès :
- `50704680599` : wrapper DNS ;
- `50704684929` : tests DNS ;
- `50704688531` : documentation DNS ;
- `50704719346` : wrapper Mail ;
- `50704722088` : tests Mail ;
- `50704726507` : documentation Mail.

Chaque run valide le workflow complet : syntaxe Bash, découverte/exécution des tests de toutes les sondes et vérification du MANIFEST. Cela reste une validation CI, sans exécution sur Proxmox réel.


## Audit complémentaire : applications web dynamiques et CrowdSec (21 décembre 2026)

### Applications web dynamiques — décision : pas de sonde globale à ce stade

La fonction `webapps_status` dans `ct/62-webapps.sh` charge les entrées de `ANSWERS_FILE`, puis calcule les identifiants CT manquants et des IP à partir de la configuration. Elle appelle ensuite `webapp_ct_ok`, qui vérifie `pct status` et lit `pct config` pour contrôler le hostname attendu.

La sortie CLI affiche volontairement des informations d'administration : nom de l'application, ID CT, domaines, IP privée, nom de base et ressources. Ces données ne doivent pas être reprises dans l'API de supervision.

Une sonde autonome pourrait techniquement lire un inventaire root-owned et ne retourner que des états anonymisés, mais les points suivants restent à spécifier avant de coder :
- source d'inventaire unique et garantie root-owned (ne pas charger le JSON de réponses depuis un chemin contrôlable par ProxUI) ;
- validation stricte de chaque nom et ID, absence de doublons et contrôle de l'identité réelle du CT par son hostname ;
- bornes du nombre d'applications, des identifiants et du temps total de sondage ;
- comportement explicite en cas de configuration invalide, ID réutilisé ou CT existant qui n'est pas le bon ;
- sortie agrégée sans nom, domaine, IP, base, ressources ni hostname.

Décision actuelle : aucune sonde webapps n'est créée. Les CT sont dynamiques et leur inventaire dépend de la configuration locale ; mieux vaut ne pas transformer une configuration ambiguë en statut de confiance. Les fonctions `webapp_add`, `webapp_deploy`, `webapp_remove`, `webapp_restart` et `webapp_mongo_restore` restent interdites à l'agent.

### CrowdSec — sonde limitée au processus du conteneur

HIS déploie CrowdSec comme conteneur Docker nommé exactement `crowdsec` dans le CT SWAG 101, via `/opt/swag/docker-compose.override.yml`. Le moteur CrowdSec est optionnel ; il peut être absent lorsque `ENABLE_CROWDSEC` est désactivé.

La fonction existante `crowdsec_status` n'est pas exposée : elle retourne les listes de bouncers, décisions et alertes, avec des IP et des détails de sécurité, et termine chaque commande par `|| true`, ce qui masque les erreurs.

Une nouvelle sonde autonome `agent/wrappers/crowdsec_status.py` vérifie uniquement l'état du CT SWAG et l'existence/l'état du conteneur portant le nom fixe `crowdsec`. Elle ne lance pas `cscli`, ne retourne aucun détail de décision/alerte/bouncer et ne lit aucune configuration. L'absence du conteneur est remontée `not_found`, l'arrêt ou un état transitoire est `degraded`.

Limite : `running` confirme seulement que le processus du conteneur est démarré. Cela ne valide ni l'API locale CrowdSec, ni l'acquisition des journaux, ni la connexion du bouncer SWAG. Ces contrôles plus profonds nécessiteraient des sondes distinctes, à sortie agrégée et sans données sensibles.

Les tests du wrapper couvrent CT arrêté, conteneur actif/absent/arrêté, état inconnu, sortie excessive, timeout et code retour non nul. Ils sont simulés et ne remplacent pas une validation live.


### NODE (CT 107) — sonde de stack

L'audit de `ct/60-node.sh` confirme le fichier fixe `/opt/node/docker-compose.yml` et les services Compose `mongo` et `node`. La sonde autonome `agent/wrappers/node_status.py` vérifie l'état du CT puis l'état de ces deux services, avec une liste blanche stricte. Un service requis absent est signalé `not_found`, et les états arrêtés/dégradés ne peuvent pas produire un succès global.

La sonde ne lit ni le contenu de l'application, ni les identifiants MongoDB, ni les données de base, ni les logs. Elle ne vérifie pas le endpoint HTTP `/health` ni la capacité réelle de MongoDB à répondre à des requêtes. Les tests sont simulés. Sonde candidate uniquement, pas installée et pas autorisée à distance.


### XMRig (CT 105) — sonde systemd minimale

L'audit de `ct/40-xmrig.sh` confirme l'unité systemd `xmrig` dans le CT 105. La sonde autonome `agent/wrappers/xmrig_status.py` vérifie le CT puis lit uniquement `ActiveState` de cette unité via une commande fixe `systemctl show`. Aucun argument n'est accepté ; aucune configuration de minage, adresse de pool, portefeuille, statistique, métrique ou journal n'est exposé.

La sonde ne vérifie pas la connexion au pool, les shares acceptées, le hashrate ni le service de surveillance `xmrig-monitor`. Elle décrit uniquement l'état systemd du processus XMRig. Les tests sont simulés ; pas de validation live ni d'autorisation d'exécution distante.


### IA (CT 111) — sonde limitée aux processus

L'audit de `ct/65-ai.sh` confirme l'unité systemd `ollama`, le conteneur Docker fixe `open-webui` et le Compose `/opt/ai/docker-compose.yml`. La sonde `agent/wrappers/ai_status.py` vérifie uniquement l'état de ces deux composants. Elle ne liste aucun modèle, ne révèle aucune information GPU, aucun prompt, compte, document, configuration ni journal.

Cette sonde ne teste ni l'API Ollama, ni l'inférence, ni le GPU, ni le endpoint HTTP Open WebUI. Un processus actif n'est pas une preuve de fonctionnement applicatif. Les tests sont simulés.

### WireGuard (CT 106) — sonde d'unité systemd

L'audit de `ct/50-wireguard.sh` confirme l'unité `wg-quick@wg0`. La sonde `agent/wrappers/wireguard_status.py` lit uniquement son état systemd. Elle n'exécute jamais `wg show`, `wg-homelab status`, les listes de pairs, les tests de sortie VPN ou Tor. Elle ne révèle donc ni clés publiques, ni adresses VPN, ni endpoints, ni handshakes, ni noms de pairs.

Cette vérification ne prouve pas qu'un tunnel distant fonctionne, que l'UDP est accessible, ni que le routage ou le DNS sont corrects. Les tests sont simulés. Les deux sondes restent candidates, non installées et non autorisées à distance.


### Résultat CI — sondes IA et WireGuard

Le workflow HIS `50705712622`, déclenché sur le commit des tests WireGuard, est terminé avec succès. Il exécute la validation de syntaxe Bash, l'ensemble des tests des sondes de l'agent et la validation du MANIFEST. Ce run inclut donc les sondes IA et WireGuard présentes sur `main` à cet instant. Cela reste une validation logicielle simulée, pas un test sur CT réel.

### Portail — pas de sonde distincte

L'audit de `ct/25-portal.sh` confirme que le portail est un ensemble de pages HTML statiques et d'une configuration Nginx intégrés au CT SWAG 101 ; il ne possède ni CT, ni conteneur, ni service systemd autonome. Son état est déjà partiellement couvert par la sonde SWAG, qui vérifie le conteneur principal. Une sonde « portal » séparée serait trompeuse sans test HTTP spécifique du virtual host et sans vérifier la configuration Nginx. Pas de wrapper Portal créé à ce stade.


## Dispatcher local de sondes — première implémentation

HIS dispose désormais de `agent/dispatch.py`, un dispatcher local à entrée JSON bornée. Le contrat n'accepte que `schemaVersion=1`, un UUID `requestId`, un `serviceId` issu d'une liste fermée de 13 sondes et `operation=status`. Les clés JSON dupliquées, champs supplémentaires, paramètres arbitraires, services et opérations inconnus sont rejetés.

Le dispatcher associe lui-même chaque service à un nom de wrapper fixe. Il n'accepte aucun chemin, exécutable, guest ID ou argument positionnel. Le wrapper est lancé avec `shell=False`, environnement minimal, délai borné et sortie limitée. La réponse est revalidée (identité service/opération, guest ID, états et composants) avant d'être renvoyée avec le requestId.

Le test initial du dispatcher a échoué à cause d'un test qui générait deux UUID distincts pour comparer la corrélation ; le test a été corrigé pour conserver la même requête. Le run HIS `50705860888` est ensuite passé avec succès, y compris les 110 tests. Une limite spécifique de 70 secondes a ensuite été ajoutée pour la sonde multi-stacks Docker, dont les vérifications sont séquentielles ; le run correspondant est encore en attente au moment de cette note.

Ce dispatcher n'est pas un agent réseau : aucune authentification, mTLS, anti-rejeu persistant, file de jobs, rate limiting, service systemd ou accès distant n'est présent. Il ne doit pas être installé ou exécuté avec des privilèges avant copie dans un répertoire root-owned, non modifiable par ProxUI, et revue de la chaîne de démarrage. Il reste une brique locale de développement.


### Durcissement complémentaire du dispatcher

Le dispatcher maintient maintenant une correspondance interne service → guest ID attendu. Il refuse une réponse de wrapper dont le guest ID ne correspond pas à cette correspondance, même si le reste du JSON est valide. Cela empêche une réponse mal étiquetée d'être présentée comme l'état du mauvais CT/VM. Un test négatif dédié a été ajouté. Le workflow déclenché sur ce dernier commit est en attente ; ne pas considérer ce durcissement comme CI-validé avant la fin de ce run.
