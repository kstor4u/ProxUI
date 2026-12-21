# HIS — cartographie des dépendances des services

> État de référence : scripts HIS intégrés dans ce dépôt, branche `main` après fusion de la validation du catalogue.
> Cette cartographie décrit les dépendances observées dans les scripts. Elle ne constitue ni une recette d'installation ni une autorisation d'exécution distante.

## 1. Règles de lecture

Les liens sont classés pour éviter de confondre une dépendance réelle avec un simple ordre d'exécution :

- **Obligatoire** : le script refuse explicitement de continuer ou ne peut pas réaliser la fonction sans le service cible.
- **Conditionnel** : dépendance activée par une option, un mode d'authentification, un sous-domaine ou une fonctionnalité.
- **Intégration** : le service étend ou configure un autre service déjà installé, sans constituer nécessairement une dépendance de base.
- **Ordre** : le script principal exécute une étape avant une autre ; cet ordre n'est pas à lui seul une preuve de dépendance fonctionnelle.
- **Socle hôte** : Proxmox, réseau, stockage, templates et données partagés nécessaires au déploiement. Ce socle n'est pas un service du catalogue.

Le graphe est volontairement conservateur : une relation n'est déclarée que lorsqu'elle est visible dans les gardes, appels ou échanges inter-invités des scripts cités. Les relations à confirmer sont isolées en fin de document.

## 2. Vue d'ensemble

```mermaid
flowchart TD
  HOST["Socle Proxmox / réseau privé / stockage DATA"]
  SWAG["SWAG — CT 101"]
  DOCKER["Docker apps — VM 103"]
  FILES["Files — VM 104"]
  WG["WireGuard — CT 106"]
  NODE["Node + MongoDB — CT 107"]
  MAIL["Mail — CT 108"]
  DNS["AdGuard Home — CT 109"]
  MON["Monitor — CT 110"]
  AI["AI — CT 111"]
  AUTH["Authelia — CT 112"]
  MAPS["Maps — VM 113"]
  PROXUI["ProxUI — CT 114"]
  WEB["Webapps — CT dynamiques"]
  CROWD["CrowdSec — intégré à SWAG"]
  PORTAL["Portal — intégré à SWAG"]
  ARR["ARR — stack intégrée à Docker VM"]

  HOST --> SWAG
  HOST --> DOCKER
  HOST --> FILES
  HOST --> WG
  HOST --> NODE
  HOST --> MAIL
  HOST --> DNS
  HOST --> MON
  HOST --> AI
  HOST --> AUTH
  HOST --> MAPS
  HOST --> PROXUI
  HOST --> WEB

  SWAG -->|proxy / TLS| DOCKER
  SWAG -->|proxy / TLS| NODE
  SWAG -->|proxy / TLS| MON
  SWAG -->|proxy / TLS| AI
  SWAG -->|proxy / TLS| PROXUI
  SWAG -->|proxy / TLS| MAPS
  SWAG -->|proxy / TLS| WEB
  SWAG -->|certificat| MAIL
  SWAG --> CROWD
  SWAG --> PORTAL
  AUTH -.->|protection conditionnelle| SWAG
  AUTH -.->|MAPS_AUTH=authelia| MAPS
  DOCKER --> ARR
  WG -.->|DNS_FOR_WG=true et DNS actif| DNS
```

**Important :** le lien SWAG → services applicatifs représente le reverse proxy et les certificats/configurations de sites, et non une dépendance qui impose à tous ces services d'être installés. Les sites ne sont ajoutés que lorsque les options et sous-domaines correspondants sont activés.

## 3. Nœuds et identifiants

Les identifiants par défaut sont définis dans `installer/core/00-config.sh`. Les identifiants de webapps sont dynamiques et ne figurent pas dans cette liste fixe.

| Service catalogue | Invité | ID par défaut | Nature / rôle observé |
|---|---:|---:|---|
| SWAG | CT | 101 | Reverse proxy HTTPS et certificats |
| Docker | VM | 103 | Applications principales, dont Nextcloud, Immich, Home Assistant, Jellyfin et Sync-in selon options |
| Files | VM | 104 | Samba et Webmin |
| XMRig | CT | 105 | Service optionnel de minage |
| WireGuard | CT | 106 | VPN |
| Node | CT | 107 | Application Node.js et MongoDB |
| Mail | CT | 108 | Serveur mail autonome |
| DNS | CT | 109 | AdGuard Home |
| Monitor | CT | 110 | Uptime Kuma, ntfy et Homepage selon options |
| AI | CT | 111 | Ollama, Open WebUI et OCR |
| Authelia | CT | 112 | Authentification / SSO |
| Maps | VM | 113 | Cartographie |
| ProxUI | CT | 114 | Interface de gestion |
| Webapps | CT | dynamique | Une instance par application web déclarée |
| CrowdSec | intégré | — | Extension de SWAG, pas un invité distinct |
| Portal | intégré | — | Portail servi par SWAG |
| ARR | intégré | — | Stack déployée dans la VM Docker |

## 4. Dépendances explicites et conditionnelles

### SWAG, Portal et CrowdSec

- **Portal → SWAG (obligatoire)** : `portal_apply` est appelé dans le bloc SWAG ; le script du portail vérifie que le CT SWAG existe et écrit les fichiers HTML/nginx dans son arborescence.
- **CrowdSec → SWAG (obligatoire)** : `configure_crowdsec` refuse l'exécution si `ENABLE_SWAG` n'est pas actif et vérifie l'existence de `SWAG_ID`. CrowdSec installe son moteur et son bouncer dans l'environnement SWAG.
- Portal et CrowdSec sont des composants embarqués, pas des CT/VM indépendants.

### ProxUI

- **ProxUI → SWAG (obligatoire pour le parcours d'installation actuel)** : `create_proxui_ct` refuse de poursuivre si `ENABLE_SWAG` n'est pas actif. L'installation configure ensuite le proxy SWAG pour l'interface ProxUI.
- Le CT ProxUI est créé non privilégié (voir `installer/ct/95-proxui.sh`).

### Authelia

- Authelia est un CT distinct.
- **SWAG intègre Authelia conditionnellement** : le module `installer/ct/63-authelia.sh` génère les inclusions et configurations côté SWAG uniquement si `ENABLE_AUTH=true` et `AUTH_SUBDOMAIN` est renseigné.
- **Maps → Authelia conditionnel** : `MAPS_AUTH=authelia` exige `ENABLE_AUTH`; le mode `auto` sélectionne Authelia lorsque celui-ci est actif. Sinon, Maps peut utiliser l'authentification basique.
- Ne pas déclarer Authelia comme dépendance obligatoire de Maps sans tenir compte de `MAPS_AUTH`.

### Docker et ARR

- **ARR → Docker (obligatoire)** : le déploiement ARR refuse si `ENABLE_DOCKER` n'est pas actif et vérifie que la VM Docker est démarrée.
- ARR vérifie également que le montage partagé `DOCKER_SHARED_MOUNT` est disponible dans la VM avant de déployer sa stack.
- ARR est déployé dans la VM Docker ; ce n'est pas un invité supplémentaire.

### Mail et SWAG

- Le module Mail lit le certificat et la clé dans le CT SWAG et les copie dans le CT Mail ; un mécanisme de synchronisation périodique est installé.
- Il s'agit d'une **intégration de certificat conditionnelle au chemin de configuration**, pas d'une garde explicite imposant SWAG pour toute installation Mail. Ne pas transformer cette intégration en dépendance dure sans vérifier les chemins alternatifs et le comportement complet du module.

### WireGuard et DNS

- WireGuard reçoit l'adresse DNS locale dans son fichier d'environnement lorsque `ENABLE_DNS=true` et `DNS_FOR_WG=true`.
- C'est une dépendance conditionnelle de configuration/résolution, pas une obligation d'installer AdGuard : WireGuard peut utiliser d'autres DNS.

### Reverse proxy et sous-domaines

SWAG configure des destinations lorsque les conditions correspondantes sont remplies :

- Docker / Home Assistant si `ENABLE_DOCKER`, `ENABLE_HOMEASSISTANT` et `HOMEASSISTANT_SUBDOMAIN) sont actifs ;
- Monitor / Kuma si `ENABLE_MONITOR`, `MONITOR_KUMA` et `KUMA_SUBDOMAIN) sont actifs ;
- AI si `ENABLE_AI` et `AI_SUBDOMAIN) sont actifs ;
- ProxUI si `ENABLE_PROXUI` et `PROXUI_SUBDOMAIN) sont actifs ;
- Node si `ENABLE_NODE` et `NODE_SUBDOMAIN` sont actifs ;
- ntfy si Monitor, ntfy et `NTFY_SUBDOMAIN` sont actifs ;
- Maps et les webapps ont également des intégrations SWAG conditionnelles.

La présence d'un sous-domaine vide ou d'une option désactivée ne doit donc pas créer une arête de proxy active.

## 5. Socle partagé

Les scripts principaux préparent avant la création des invités :

1. bridge privé, forwarding et NAT (hors mode rapide) ;
2. stockage DATA, arborescence partagée et stockage Proxmox ;
3. mapping VirtioFS et snippets cloud-init ;
4. image Debian et templates nécessaires ;
5. vérification du stockage invité.

Les VM Docker et Files sont créées via les fonctions communes de création de VM cloud et configurent leur mapping VirtioFS. ARR vérifie explicitement le montage partagé dans Docker. Les CT sont configurés sur le bridge privé par les fonctions de création dédiées.

Ces prérequis sont modélisés comme socle hôte commun, pas comme dépendances entre tous les services.

## 6. Ordre de déploiement observé

Le fichier `installer/main.sh` orchestre les étapes dans cet ordre général :

1. préparation et configuration hôte ;
2. Files ;
3. Docker ;
4. génération des secrets Maps et Authelia ;
5. SWAG, puis Portal et configuration proxy Home Assistant ;
6. WireGuard ;
7. Node ;
8. Authelia ;
9. Maps ;
10. webapps dynamiques ;
11. Mail ;
12. DNS ;
13. Monitor ;
14. ProxUI ;
15. AI ;
16. CrowdSec (si SWAG actif) ;
17. ARR (si Docker actif) ;
18. XMRig ;
19. sauvegardes, maintenance, vérifications et résumé.

Cet ordre est celui du programme, pas un graphe de dépendances. Par exemple, Mail est exécuté après SWAG, mais le module Mail ne contient pas une garde générale `ENABLE_SWAG` ; il utilise le certificat SWAG lorsqu'il est disponible.

## 7. Dépendances à ne pas surinterpréter

- **Files** : le portail et Homepage peuvent afficher des liens vers Files/Webmin ; cela ne prouve pas une dépendance d'installation.
- **Monitor** : Homepage peut afficher l'état et les liens d'autres services ; c'est une intégration d'affichage.
- **DNS** : génération de zone DNS est une étape de l'hôte qui agrège les services activés ; le fichier généré n'est pas appliqué automatiquement. Ne pas en déduire que chaque service dépend d'AdGuard.
- **AI** : son préflight prend en compte les ressources mémoire des autres services activés et ajuste certains réglages Docker/Immich/XMRig. C'est une contrainte de capacité et d'optimisation, pas une dépendance fonctionnelle directe entre ces services.
- **Webapps** : le catalogue représente un registre dynamique ; une webapp peut être servie via SWAG, mais la dépendance doit être attachée à la configuration de cette webapp et à son exposition, pas au seul fait qu'elle existe.
- **XMRig** : le module configure des paramètres hôte (hugepages et optimisation MSR) ; aucune dépendance dure à un autre service catalogue n'est établie par les extraits vérifiés ici.

## 8. Modèle recommandé pour le graphe ProxUI

Chaque arête devrait contenir au minimum :

```ts
type DependencyKind =
  | 'required'
  | 'conditional'
  | 'integration'
  | 'host-prerequisite'
  | 'deployment-order';

interface ServiceDependency {
  from: string;
  to: string;
  kind: DependencyKind;
  condition?: string;
  evidence: Array<{
    file: string;
    symbol?: string;
    detail: string;
  }>;
}
```

Règles de calcul proposées :

- Une sélection d'installation doit inclure les dépendances `required` transitives.
- Une dépendance `conditional` n'est incluse que si sa condition est vraie dans la configuration proposée.
- Une arête `integration` doit apparaître dans le plan et dans les avertissements, mais ne doit pas rendre automatiquement le service cible obligatoire.
- `host-prerequisite` est évalué une fois au niveau de l'hôte, pas répété comme dépendance de chaque service.
- `deployment-order` ordonne le plan sans affecter la sélection.
- La suppression doit calculer les consommateurs inverses et demander confirmation si une intégration active serait cassée.
- Les dépendances non résolues doivent bloquer un plan « prêt à exécuter » ; elles ne doivent jamais être devinées.

## 9. Points restant à vérifier avant d'en faire un graphe exécutable

Cette première cartographie est fondée sur les gardes et échanges directs visibles. Avant d'autoriser un plan automatisé, il faut compléter l'analyse :

- vérifier toutes les fonctions appelées depuis les modules partagés et les scripts `tools/` ;
- préciser les relations stockage DATA / SHARED par service et les modes de montage ;
- vérifier les chemins Mail sans SWAG et les comportements si le certificat est absent ;
- extraire les conditions exactes de publication SWAG pour chaque type de webapp ;
- établir les conséquences de suppression et de `cleanup` (y compris les données partagées) ;
- distinguer état existant, état demandé (`keep`, `run`, `cleanup`, `remove`, `skip`) et dépendances de l'état cible.

**Aucune mutation distante n'est activée par cette documentation.** Le catalogue HIS reste en mode lecture seule / `catalog-only` tant que le contrat de planification, les contrôles de sécurité et la validation préproduction ne sont pas terminés.
