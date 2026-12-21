# Audit comparatif — plateformes homelab et positionnement ProxUI

**Date de l'audit :** 21 décembre 2026  
**Périmètre :** comparaison fonctionnelle et recommandations de feuille de route. Cet audit s'appuie sur les documentations et pages officielles listées en fin de document ; il ne constitue pas un benchmark de performance ni un audit de sécurité des produits tiers.

## 1. Conclusion exécutive

Aucun des projets examinés ne recouvre exactement le périmètre de ProxUI.

- **Proxmox Datacenter Manager (PDM) et PegaProx** sont les références les plus proches pour le plan de contrôle de l'infrastructure et l'administration multi-environnements.
- **Runtipi et umbrelOS** sont les meilleures références d'expérience utilisateur pour le catalogue, les fiches applicatives, les permissions explicites, les mises à jour et les sauvegardes applicatives.
- **Cosmos Cloud** est une référence pour la publication des applications, le reverse proxy, le SSO et la visualisation des risques d'exposition réseau.
- **ArgoBox** est une référence émergente pour le contrôle d'actions demandées par des agents IA : capacités bornées, approbation humaine et audit. Ce n'est pas un gestionnaire généraliste d'applications.
- **ProxUI** se différencie par la réunion de l'inventaire Proxmox, du catalogue HIS, de la connaissance des dépendances, de l'état runtime, de la planification et de la réconciliation humaine.

**Décision :** ne pas remplacer ProxUI par l'un de ces outils et ne pas recopier leur périmètre entier. Réutiliser leurs meilleurs modèles UX et concepts, en gardant ProxUI comme cockpit transversal et HIS comme moteur local d'installation.

## 2. Comparatif fonctionnel

| Produit | Domaine principal | Forces pertinentes | Limites par rapport à ProxUI | Décision |
|---|---|---|---|---|
| Proxmox Datacenter Manager 1.2.1 | Gestion centralisée de PVE/PBS | Inventaire multi-remotes, vues globales, tâches, mises à jour, opérations invités, migrations, consoles, dossiers et permissions | Ne gère pas le catalogue ni le cycle de vie des applications HIS ; la configuration détaillée reste dans les interfaces distantes | Référence infrastructure ; éviter de dupliquer ses fonctions avancées sans besoin utilisateur démontré |
| PegaProx 1.6.0 | Gestion multi-clusters Proxmox et XCP-ng | Gestion des invités, opérations groupées, consoles, topologie, stockage, réseau, migration et fonctions d'exploitation étendues | Périmètre centré hyperviseurs/datacenters, pas le catalogue métier HIS ni ses dépendances et états applicatifs | Étudier ses vues et ses workflows ; ne pas transformer ProxUI en clone de PegaProx |
| Runtipi | Catalogue et cycle de vie Docker | Catalogue déclaratif, formulaires, génération Compose, état, logs, mises à jour, conservation de configuration et rollback via sauvegarde | Modèle Docker mono-hôte ; pas de planification Proxmox multi-serveurs ni d'identité runtime HIS | Référence prioritaire pour le catalogue et les assistants |
| umbrelOS | OS serveur personnel et magasin d'applications | Catalogue éditorialisé, permissions visibles avant installation, dépendances, accès aux dossiers, GPU, notes de version, mise à jour manuelle et sauvegardes applicatives | Écosystème et modèle d'exécution propres à umbrelOS | Référence prioritaire pour la confiance, les permissions, les mises à jour et la restauration |
| Cosmos Cloud | Gestion Docker, publication et accès | ServApps, paramètres conteneur/réseau/volumes, reverse proxy, HTTPS, SSO, protection et limitation de débit | Dépend fortement de Docker et du socket Docker ; ne constitue pas un plan de contrôle Proxmox/HIS | Référence UX réseau ; ne pas reprendre son modèle de privilèges comme architecture ProxUI |
| ArgoBox | Plan de contrôle privé pour agents IA | File d'approbation, contrôle de capacités, journal d'audit, séparation lecture/mutation et adaptateurs d'infrastructure | Produit encore centré sur un parcours/stack de référence ; ne remplace ni PDM ni un catalogue applicatif complet | Référence pour une future couche d'assistance IA, après consolidation du cœur |
| Portainer | Gestion Docker/Kubernetes | Conteneurs, stacks, environnements, journaux et opérations Docker/Kubernetes | Gestion applicative/conteneurs, pas l'orchestration complète des invités Proxmox et services HIS | Connecteur éventuel, pas dépendance centrale |

## 3. Ce que ProxUI possède déjà

L'état ci-dessous est fondé sur `docs/ROADMAP.md`, `docs/ROADMAP_V06.md`, `README.md` et `docs/ARCHITECTURE.md` dans le dépôt au moment de l'audit.

### Infrastructure
- Gestion multi-serveurs Proxmox, inventaire nœuds/VM/CT/stockages et métriques.
- Création et administration encadrée de VM/CT, snapshots, sauvegardes, tâches et journaux.
- Paramètres invités sélectionnés, réseau invité, alertes et notifications.
- Internationalisation FR/EN des principaux écrans.

### Catalogue et orchestration HIS
- Catalogue lié au schéma de réponses de l'installateur.
- Graphe de dépendances, simulation, rapprochement avec l'inventaire et registre runtime.
- Identité exacte des instances, provenance et fraîcheur des observations.
- Plans déterministes, digest, préconditions, approbation administrateur, verrouillage et journal.
- Contrat d'exécution V2, file SQLite, annulation coopérative et réconciliation conçus/partiellement implémentés.
- Agent mTLS limité aux sondes de statut autorisées ; préflight SWAG read-only.
- Exécution distante de mutation toujours fermée ; les routes execute/resume restent en 423.

### Limites assumées
- Le catalogue HIS ne constitue pas encore un App Store complet avec toutes les métadonnées éditoriales et les parcours de configuration de Runtipi/umbrelOS.
- L'état d'un invité Proxmox et la santé applicative sont séparés, mais la couverture des sondes et la fraîcheur des observations doivent encore être étendues.
- La sauvegarde d'une VM/CT existe ; une politique de sauvegarde cohérente au niveau service/données, avec prévisualisation de restauration, reste à formaliser.
- Les fonctions de mutation du réseau hôte, Wi-Fi, VPN et portail captif restent hors périmètre tant que leurs garanties ne sont pas démontrées.
- La couche IA/agent opérateur n'est pas une fonction à activer avant l'existence de permissions et de contrôles d'approbation vérifiables.

## 4. Écarts et recommandations détaillés

| Capacité | Référence | État ProxUI | Recommandation |
|---|---|---|---|
| Cockpit multi-Proxmox | PDM, PegaProx | Déjà présent, couverture fonctionnelle plus ciblée | Consolider les vues globales, filtres, regroupements et permissions avant d'ajouter des opérations avancées |
| Catalogue d'applications | Runtipi, umbrelOS | Catalogue HIS et dépendances présents | Ajouter recherche, catégories, fiches, captures/description, compatibilité, prérequis, dépendances et état d'installation |
| Formulaires de configuration | Runtipi | Partiel : schéma installateur et simulation | Générer les formulaires depuis un schéma typé commun ; ne pas recopier la logique shell dans le backend |
| Permissions avant installation | umbrelOS | Préconditions et approbations de plan présentes | Afficher clairement les accès, données, volumes, ressources et intégrations demandés avant tout changement |
| Mises à jour | Runtipi, umbrelOS | Comparaison SemVer/provenance conçue ; collecte versions reportée | Ajouter la disponibilité et les notes de version en lecture seule ; épingler les artefacts par digest lorsque la chaîne de livraison le permet |
| Sauvegarde applicative | umbrelOS, Runtipi | Sauvegardes Proxmox existantes ; politique par service partielle/absente | Définir les données incluses, rétention, cohérence, dépendances et plan de restauration avant tout déclenchement |
| Santé applicative | Runtipi, Cosmos | Registre runtime et sondes HIS | Étendre progressivement les sondes fixes et documenter les indicateurs ; distinguer healthy, degraded, unknown et stale |
| Publication / reverse proxy | Cosmos | Architecture réseau documentée, pas de gestion complète | Commencer par l'inventaire read-only des routes et certificats ; concevoir un adaptateur séparé, sans socket Docker dans le backend |
| Réseau et volumes | Cosmos, PDM/PegaProx | Inventaire Proxmox et configuration réseau invité sélectionnée | Améliorer l'observation et les diagnostics ; garder les mutations hôte derrière une conception transactionnelle et un gate indépendant |
| Approbation d'opérations | ArgoBox, modèle V0.4/V0.6 | Très bon socle déjà présent | Préserver le modèle plan/digest/approbation/audit/réconciliation ; aucune exécution autonome |
| IA opératrice | ArgoBox | Pas de couche opérateur active | Futur assistant read-only qui propose des plans ; toute mutation doit passer par les mêmes routes et approbations que l'UI |
| Multi-utilisateur | PDM, PegaProx | Comptes et rôles admin/user | Faire évoluer vers permissions par périmètre/service si un besoin concret est confirmé, sans élargir par défaut les privilèges |

## 5. Architecture cible recommandée

ProxUI doit rester la couche de coordination et d'expérience utilisateur, et non devenir un hyperviseur, un moteur Docker universel ou un agent shell.

1. **Infrastructure** : Proxmox API et connecteurs explicitement autorisés ; inventaire, ressources, stockage, réseau, invités et tâches.
2. **Catalogue** : modèle déclaratif des services HIS, métadonnées, paramètres, dépendances, compatibilité, ressources, données et intégrations.
3. **Runtime** : état désiré et état observé séparés ; observations sourcées, horodatées et fraîches ; santé service distincte de l'état VM/CT.
4. **Orchestration** : simulation, plan déterministe, préconditions, digest, approbation, verrou, journal, reçu et réconciliation.
5. **Exploitation** : notifications, sauvegardes, restauration planifiée, mises à jour proposées, historique et diagnostics.
6. **Assistants** : lecture seule par défaut ; propositions de plans ; aucune capacité de mutation hors du workflow d'approbation existant.

Les connecteurs doivent avoir des permissions et des contrats distincts. En particulier, ne pas introduire de socket Docker hôte dans le backend ProxUI et ne pas exposer `install.sh --run` à un réseau ou à une entrée distante.

## 6. Feuille de route recommandée — V0.7

### V0.7-A — Catalogue HIS et expérience d'installation
- Recherche, catégories, fiches de services, documentation et liens.
- Affichage des dépendances, prérequis, compatibilité et invités cibles.
- Formulaires typés issus d'une source de vérité commune avec l'installateur.
- Présentation des permissions, accès aux données, ports, volumes et impacts.
- Prévisualisation du plan avant toute demande d'approbation.
- Aucun déclenchement de mutation dans cette tranche.

### V0.7-B — Supervision applicative unifiée
- Vue unifiée nœud → invité → service → intégration.
- Santé applicative, état invité, version et fraîcheur affichés séparément.
- Couverture des sondes et provenance visibles ; états unknown/stale jamais masqués.
- Historique des transitions, événements et alertes applicatives dédupliquées.
- Extension des sondes uniquement par contrats fixes, tests et revue de sécurité.

### V0.7-C — Sauvegarde et restauration orientées services
- Déclarer les données et dépendances à sauvegarder par service.
- Distinguer sauvegarde invité, données applicatives et configuration.
- Prévisualiser les effets, l'espace requis, les dépendances et la cible de restauration.
- Vérifier les preuves et les résultats ; aucune suppression/restauration destructive implicite.
- Réutiliser les sauvegardes Proxmox existantes quand elles sont adaptées, sans prétendre qu'elles couvrent toujours la cohérence applicative.

### V0.7-D — Accès et réseau applicatif
- Inventaire read-only des domaines, routes, certificats et points d'entrée.
- Associer les URLs et dépendances réseau aux services du catalogue.
- Diagnostics d'exposition et de configuration.
- Toute modification reverse proxy, réseau hôte, VPN ou portail captif reste une tranche séparée avec rollback et validation propres.

### V0.7-E — Assistant opérateur contrôlé
- Assistant de recherche et diagnostic read-only.
- Génération de propositions de plans et explication des risques.
- Approbation humaine obligatoire via le workflow existant.
- Aucun shell arbitraire, aucun secret dans le contexte, aucun contournement des rôles.

## 7. Ordre de priorité

1. V0.7-A : le catalogue est la porte d'entrée utilisateur et valorise immédiatement le moteur HIS existant.
2. V0.7-B : la supervision doit établir la confiance dans l'état réel des services avant les mises à jour et opérations.
3. V0.7-C : la sauvegarde/restauration applicative est un prérequis fonctionnel à un cycle de vie complet.
4. V0.7-D : l'accès réseau vient après la connaissance fiable des services et de leurs dépendances.
5. V0.7-E : l'assistant vient en dernier, car il doit s'appuyer sur les contrats, permissions et preuves précédents.

**Critère de réussite V0.7 :** l'utilisateur peut comprendre ce qu'est chaque service, où il tourne, de quoi il dépend, son état réel, ses accès et ses données, puis préparer une opération dont les effets sont lisibles et contrôlés. La V0.7 n'implique pas l'activation automatique de l'exécution distante.

## 8. Sources officielles consultées

- [Proxmox Datacenter Manager — introduction et périmètre](https://pdm.proxmox.com/docs/introduction.html)
- [Proxmox Datacenter Manager 1.2 — annonce officielle du 2 décembre 2026](https://www.proxmox.com/en/about/company-details/press-releases/proxmox-datacenter-manager-1-2)
- [PegaProx — vue d'ensemble](https://docs.pegaprox.com/getting-started/overview/)
- [PegaProx — site officiel et version 1.6.0](https://www.pegaprox.com/)
- [Runtipi — fonctionnement et architecture](https://runtipi.io/docs/learn/how-it-works)
- [Runtipi — catalogue, cycle de vie et mises à jour](https://runtipi.io/docs/learn/apps-and-app-store)
- [umbrelOS — App Store, permissions, mises à jour et sauvegardes](https://umbrel.com/umbrelos/apps)
- [umbrelOS — politique de mise à jour](https://umbrel.com/support/apps/how-to-update-an-app)
- [Cosmos — ServApps](https://docs.cosmos-cloud.io/guides/servapps/)
- [Cosmos — URLs, reverse proxy et protections](https://docs.cosmos-cloud.io/guides/urls/)
- [ArgoBox — approche homelab et approbation des actions](https://argobox.com/for/homelabbers)
- [ArgoBox — architecture de la stack canonique](https://argobox.pages.dev/docs/overview/canonical-stack)
- [Portainer — site officiel](https://www.portainer.io/)
