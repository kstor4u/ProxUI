# Feuille de route ProxUI

Ce document est la feuille de route de référence du dépôt. Les cases cochées correspondent aux fonctionnalités intégrées dans le code ; elles ne signifient pas nécessairement qu'une validation sur un véritable hôte Proxmox ou une mise en production a été effectuée.

## V0.1 — Socle de gestion Proxmox

- [x] Authentification locale, sessions et initialisation du premier administrateur
- [x] Comptes, rôles et autorisations administrateur/utilisateur
- [x] Enregistrement de plusieurs serveurs Proxmox avec tokens API à portée limitée
- [x] Chiffrement AES-256-GCM des identifiants stockés
- [x] Validation stricte des destinations Proxmox et allowlist IPv4/CIDR
- [x] Inventaire des nœuds, VM QEMU, conteneurs LXC et stockages
- [x] Métriques CPU, RAM et réseau, avec historique RRD
- [x] Résumés de configuration avec liste blanche des champs exposés
- [x] Actions administrateur contrôlées : démarrage, arrêt gracieux et redémarrage
- [x] Suivi des tâches Proxmox, journaux et historique persistant
- [x] Création de VM/CT depuis des stockages et modèles validés, suivi et audit
- [x] Inventaire, création et restauration de sauvegardes vers un nouvel ID
- [x] Liste, création, suppression et restauration de snapshots
- [x] Modifications autorisées de CPU, RAM, nom, autostart et paramètres réseau sélectionnés
- [x] Journal d'audit des opérations sensibles
- [x] Interface française, tableau de bord multi-serveurs et administration des utilisateurs
- [x] Protection CSRF, contrôle d'origine et revue des autorisations des routes sensibles
- [x] Tests automatisés frontend/backend/agent et CI GitHub Actions
- [ ] Tests end-to-end sur un environnement Proxmox jetable
- [ ] Validation complète TLS, pare-feu, sauvegardes et restauration en conditions de production
- [ ] Revue de sécurité et validation opérationnelle avant mise en production

## V0.2 — HIS : inventaire, dépendances et simulation

- [x] Intégration du code et de l'installateur HIS dans le dépôt ProxUI
- [x] Documentation du cycle de vie des services HIS
- [x] Catalogue HIS validé par rapport au schéma de configuration de l'installateur
- [x] Modèle typé des dépendances : obligatoires, conditionnelles, intégrations, prérequis hôte et ordre de déploiement
- [x] Planificateur de dépendances pur, sans effet de bord
- [x] Simulation d'installation sans exécution ni mutation
- [x] API authentifiée de simulation HIS
- [x] Interface de simulation et visualisation du graphe des dépendances
- [x] Rapprochement en lecture seule du catalogue HIS avec l'inventaire Proxmox multi-serveurs
- [x] Traitement sûr des inventaires vides ou partiels : ne pas conclure à l'absence d'un service lorsque l'inventaire est incomplet
- [x] Agent HIS mTLS limité aux sondes de statut autorisées
- [x] Corrélation des résultats de statut avec la tâche, le service demandé et l'ID VM/CT attendu
- [ ] Validation de préproduction de l'agent sur un Proxmox jetable, conformément à la procédure documentée
- [ ] Validation opérationnelle des certificats, de la révocation, des permissions système et du déploiement agent

**Garde-fou actuel :** le catalogue et la simulation ne déclenchent aucune installation, reconfiguration ou suppression. L'exécution distante reste désactivée (executionAvailable=false). L'agent de statut ne constitue pas un moteur d'exécution.

## V0.3 — État réel des services et registre runtime

- [x] Définir un modèle d'état distinct pour l'invité Proxmox, le service applicatif et la version installée
- [x] Distinguer explicitement les états running/stopped de l'invité et healthy/degraded/unknown du service
- [x] Définir le contrat de fraîcheur et de provenance par dimension dans le registre runtime
- [x] Ajouter le mapping pur des observations Proxmox vers la seule dimension invité (clé serveur + type + ID exacts)
- [x] Raccorder le rafraîchissement live Proxmox à l’API runtime sans persister d’observation transitoire ni inférer l’état des services
- [x] Créer un registre runtime HIS persistant pour les services et webapps dont les IDs VM/CT sont attribués dynamiquement
- [x] Exposer une API authentifiée de consultation du registre, isolée par propriétaire, avec fraîcheur et détection des identités dupliquées
- [x] Découvrir les services intégrés à une VM/CT via leur parent explicite, sans les confondre avec des invités autonomes ; états observed, unverified, ambiguous, orphaned et unknown
- [x] Rendre visibles les états unknown, stale et non vérifiés des dimensions runtime dans l'interface
- [x] Afficher séparément l'identité, la provenance et la fraîcheur des instances runtime
- [x] Exposer la couverture par serveur (nœuds attendus/interrogés, fraîcheur, motif) et la rendre visible dans la vue runtime
- [x] Définir le contrat de provenance et la comparaison SemVer des versions installées/disponibles ; collecte automatique des versions disponible reportée à la validation des sondes
- [x] Maintenir les sondes existantes en lecture seule et documenter les gates de contrat, permissions et tests avant toute extension ; aucune sonde de version n'est activée sans revue.

La V0.3 est terminée côté code et interface. La collecte automatique des versions disponibles et l'extension des sondes restent volontairement bloquées jusqu'à la définition des permissions, du protocole et des tests de sécurité. La validation opérationnelle sur Proxmox jetable reste à effectuer.

## V0.4 — Préparation et orchestration contrôlée du cycle de vie HIS

- [x] Définir un contrat strict d'intention déclarative install/reconfigure/update/remove, avec identité cible, risques, préconditions, effets et approbation dérivés côté serveur (sans API ni exécution). Les capacités non déclarées au catalogue restent refusées.
- [x] Construire et persister un plan déterministe à partir du catalogue, des dépendances, de l'inventaire et des identités runtime exactes ; les inconnues bloquent le plan
- [x] Prévisualiser les étapes ordonnées, les invités cibles, les préconditions, les risques, les intégrations et les impacts
- [x] Persister approbation/rejet/annulation administrateur, liés au digest SHA-256 ; double confirmation et attestation de revue de sauvegarde pour remove
- [x] Exposer une surface API de cycle de vie à routes fixes et paramètres stricts ; l'endpoint execute est fermé (423) et n'accepte aucune commande ni argument libre
- [x] Ajouter idempotence persistée, verrou unique serveur/type/ID à l'approbation, journal persistant des décisions, rejet et annulation avant exécution
- [x] Définir le contrat V2 du protocole d'exécution, des manifestes signés, des états de jobs, de la reprise sûre et de l'annulation coopérative (conception uniquement, sans dispatcher ni mutation)
- [x] Implémenter le modèle SQLite V2 de jobs et les transitions durables, sans opération mutante autorisée (aucun dispatch)
- [x] Implémenter et tester le vérificateur Ed25519 des manifestes V2 (primitive isolée, sans endpoint ni dispatch)
- [x] Raccorder la vérification Ed25519, le contrôle d'audience et le nonce unique à l'API d'intake V2 ; intake désactivée par défaut, état accepted uniquement, aucun dispatch
- [x] Ajouter l'API d'annulation coopérative : accepted/queued deviennent cancelled ; running devient cancel_requested, sans kill brutal
- [x] Convertir au redémarrage les jobs running/cancel_requested en reconciliation_required, sans relance automatique
- [x] Ajouter un framework de worker V2 dormant avec registre de handlers codés en dur ; handler absent = échec avant effet, exception = reconciliation_required ; non démarré par le serveur
- [x] Ajouter un préflight pur lié à une cible locale exacte ; résultat `preflight_passed` distinct, effet `not_started`, aucun appel Proxmox/installer et aucun enregistrement en production
- [x] Ajouter un préflight live SWAG pour `reconfigure` : sonde existante `pct status` + `docker inspect` en lecture seule, CT exact, composant running et observation fraîche (15 s max) ; aucun dispatch de mutation et handler non enregistré en production
- [ ] Connecter la file et le worker derrière une activation distincte après revue de sécurité
- [x] Définir, persister et exposer les reçus de postconditions et les décisions de réconciliation humaine ; aucun retry automatique ni déverrouillage implicite
- [ ] Valider le moteur et les mappings sur un environnement Proxmox jetable avec scénarios d'échec, concurrence, coupure réseau et récupération (non réalisable depuis la CI GitHub seule)
- [x] Maintenir l'exécution et la reprise distantes désactivées tant que les validations sécurité et préproduction ne sont pas signées

La préparation logicielle V0.4 (contrats, planification, revue, persistance, concurrence et API fermée) est intégrée. La V0.4 ne sera considérée opérationnellement validée qu'après les essais Proxmox jetable, la revue de sécurité et un GO humain distinct ; aucun service distant n'est exécuté par cette version.

## V0.5 — Exploitation et administration étendues

- [x] Interface Telegram avec allowlist d'identifiants, correspondance des rôles, confirmation et audit
- [x] Alertes Telegram configurables pour les seuils de stockage
- [x] Notifications Telegram configurables pour les transitions d'état des nœuds Proxmox et la fin des tâches créées par ProxUI ; activation séparée par utilisateur, déduplication persistante
- [x] Inventaire détaillé par nœud des stockages et interfaces réseau Proxmox, avec résultats partiels et erreurs isolées
- [x] Configuration admin des interfaces réseau des invités (bridge, pare-feu, VLAN) conservée
- [x] Internationalisation FR/EN des principaux écrans et états de l'application, avec préférence persistée par navigateur
- [x] Architecture Wi-Fi, portail captif et VPN documentée ; détection/diagnostics réseau hôte restent strictement en lecture seule
- [ ] Modification de la configuration des stockages Proxmox et du réseau hôte : hors périmètre tant que les transactions de rollback, la récupération locale et la validation indépendante ne sont pas prouvées
- [ ] Validation de l'agent réseau hôte sur VM Linux jetable selon docs/HOST_NETWORK_VM_VALIDATION.md

**État V0.5 :** le périmètre logiciel sûr (notifications, inventaire stockage/réseau, FR/EN et conception réseau hôte) est intégré. Les fonctions de mutation du réseau hôte, Wi-Fi/VPN et portail captif interactif ne sont pas implémentées ; elles restent explicitement bloquées. La V0.5 ne vaut pas validation opérationnelle de l'agent réseau sur une machine réelle.

## Principes de livraison

1. **Lecture avant écriture :** inventaire, état et simulation doivent être fiables avant d'autoriser une mutation.
2. **Pas d'inférence hasardeuse :** un inventaire partiel, une sonde absente ou un ID dynamique inconnu donnent un état inconnu, jamais une supposition.
3. **Séparation des responsabilités :** ProxUI orchestre et présente ; HIS conserve la logique locale d'installation ; l'agent distant expose uniquement des opérations explicitement autorisées.
4. **Sécurité par défaut :** aucune commande shell arbitraire, aucun accès direct du navigateur à Proxmox et aucune activation implicite de l'exécution distante.
5. **Validation réelle :** CI verte ne remplace pas les essais sur environnement Proxmox jetable, la revue de sécurité ni le feu vert humain.


## V0.6 — Fiabilité, observabilité et préflight HIS contrôlé

La définition détaillée, les critères de sortie et l'ordre de livraison sont décrits dans [`docs/ROADMAP_V06.md`](ROADMAP_V06.md). La V0.6 privilégie les preuves et la lecture seule ; elle ne vaut pas autorisation d'exécution mutante.


## V0.7 — Catalogue, supervision applicative et exploitation unifiée

L'audit comparatif des projets ArgoBox, PegaProx, Proxmox Datacenter Manager, Runtipi, umbrelOS, Cosmos et Portainer est consigné dans [`docs/COMPETITIVE_AUDIT.md`](COMPETITIVE_AUDIT.md).

La V0.7 reprend les meilleures idées de ces projets sans dupliquer leurs périmètres :
- [x] **V0.7-A — Catalogue HIS :** recherche, catégories, fiches détaillées, compatibilité, dépendances, paramètres typés et permissions/impacts visibles avant approbation.
  - [x] A1 — Recherche, filtres par catégorie/runtime et fiches enrichies (prérequis, ressources, exposition, accès et sauvegarde).
  - [x] A2 — Graphe de dépendances, simulation déterministe et aperçu des risques/impacts avant approbation.
  - [x] A3 — Profil déclaratif des clés de configuration d'accès, sans prétendre exposer les valeurs ou routes réellement actives.
- [ ] **V0.7-B — Supervision applicative :** vue nœud → invité → service, santé/version/fraîcheur distinctes, historique des transitions et sondes fixes supplémentaires après revue.
  - [x] B1 — État runtime, santé/version/fraîcheur par instance et rapprochement avec les invités Proxmox.
  - [x] B2 — Historique persistant des sondes réussies, filtrable par service et borné ; les observations sont dédupliquées par tâche.
  - [x] B3 — Détection des changements d’état service/composants entre observations successives, avec historique borné et sans inférence entre invités.
  - [x] B4 — Vue en lecture seule nœud → invité → service, santé, version et fraîcheur distinctes ; la présence d'un invité ne vaut pas santé du service.
- [ ] **V0.7-C — Sauvegarde/restauration par service :** données couvertes, cohérence, rétention, prévisualisation des effets et plan de restauration vérifiable.
  - [x] C1 — Cibles, périmètres et précautions de restauration déclarés par service HIS.
  - [x] C2 — Consultation des archives par service avec résolution exacte de l'invité et du nœud Proxmox.
  - [x] C3a — Synthèse des archives visibles : nombre, date de la plus récente, âge et volume total.
  - [x] C3b — Alertes de fraîcheur (> 7 jours) et de profondeur de rétention (< 2 archives), explicitement indicatives et non assimilées à une politique configurée.
  - [x] C3c — Politique de fraîcheur et de profondeur configurable par service, persistée par propriétaire et modifiable par administrateur.
  - [ ] C3d — Vérification de cohérence applicative des données et preuves de restauration.
  - [x] C3d-a — Évalue la complétude et la plausibilité des métadonnées date/taille d'une archive ; distingue complete/incomplete/invalid sans prétendre vérifier l'intégrité de l'archive.
  - [x] C3d-b — Compare le type et le VMID extraits du nom d'archive ainsi que le VMID des métadonnées à l'identité exacte de l'invité source ; expose matched/mismatch/unknown sans exécuter de restauration.
  - [x] C3d-c — Vérifie que le format déclaré ou déduit (`vma*` pour QEMU, `tar*` pour LXC) est cohérent avec le type d'invité, sans lire l'archive.
  - [x] C3d-d — Compare l'âge d'une archive au seuil de rétention configuré pour le service ; distingue seuil respecté, dépassé, absent ou métadonnée inexploitable.
  - [x] C3d-e — Compare le nombre d'archives visibles au minimum configuré pour la cible ; distingue seuil atteint, insuffisant, politique absente et mesure inconnue.
  - [x] C3d-f — Génère un dossier Markdown de revue non exécutable avec identité, métadonnées, politique, précautions et contrôles préalables ; neutralise les retours à la ligne et séparateurs injectables.
  - [x] C3d-g — Produit une synthèse déterministe des preuves de métadonnées (`metadata-aligned`, `review-required`, `inconsistent`) et les motifs à traiter, sans assimiler un statut favorable à une preuve d'intégrité ou de restaurabilité.
  - [x] C3d-h — Valide l’état d’activation et les seuils de rétention avant toute comparaison ; une politique désactivée ou invalide ne peut pas produire un résultat conforme.
  - [x] C3d-i — Lie le dossier de revue à un instantané exact de l’archive, du nombre d’archives visibles et de la politique ; refuse l’export si les données locales ont changé depuis la prévisualisation.
  - [x] C3d-j — Exige une observation de couverture des sauvegardes âgée de cinq minutes au plus ; refuse l’export si l’observation est absente, future ou périmée.
- [x] E5 — Provenance immuable des brouillons : sonde source, empreinte snapshot et horodatages observation/revue liés au digest, revalidés à l'approbation et repris depuis la persistance dans l'export.
  - [x] C4 — Prévisualisation locale, non exécutable et liée à l'archive et à l'identité source exactes, avec périmètre, précautions et contrôles préalables.
  - [ ] C3 — Évaluation de fraîcheur/rétention, cohérence applicative et plan de restauration vérifiable par service.
- [ ] **V0.7-D — Accès réseau applicatif :** inventaire read-only des domaines, routes, certificats et points d'entrée ; mutations réseau dans une tranche indépendante.
  - [x] D1 — Sonde SWAG read-only : domaines Nginx et dates d'expiration des certificats Let's Encrypt, avec sorties filtrées et bornées.
  - [x] D2 — Inventaire des certificats génériques, routes par service et correspondance service → invité.
  - [x] D2a — Correspondance prudente des fichiers SWAG HIS connus vers le catalogue ; les sources inconnues ou ambiguës restent non attribuées.
  - [x] D2c — Rapproche chaque route attribuée à un service avec l’inventaire Proxmox exact ; une correspondance n’est déclarée certaine qu’avec une couverture complète et un invité unique.
  - [x] D2d — Associe chaque route à un certificat unique à partir des SAN DNS normalisés ; distingue association certaine, ambiguïté, incohérence et données insuffisantes.
  - [x] D2b — Inventorie en lecture seule les certificats Let’s Encrypt présents mais non référencés par les routes Nginx, avec expiration, SAN bornés et état de couverture explicite.
  - [x] D3 — Détection des incohérences DNS/route/certificat sans modification automatique.
  - [x] D3d — Produit des constats déterministes DNS/route/invité/TLS ; les échecs prouvés sont séparés des preuves inconnues et aucune correction n’est appliquée.
  - [x] D3e — Génère un dossier de diagnostic par route avec fraîcheur explicite, provenance, empreinte d’inventaire et export Markdown neutralisé ; aucune correction automatique.
  - [x] D3f — Détaille dans le dossier l’état de chaque source DNS, invité, certificat et inventaire afin que les preuves partielles ou inconnues restent visibles ; aucune conclusion n’est inférée d’une couverture incomplète.
  - [x] D3g — Dérive explicitement les preuves manquantes/ambiguës et interdit une conclusion « alignée » lorsque la couverture des sources est incomplète.
  - [x] D3h — Exporte le dossier de diagnostic dans un format JSON versionné, stable et exploitable par des outils externes, en plus du Markdown.
  - [x] D3c — Résolution DNS bornée des routes SWAG via le résolveur de l'hôte Proxmox ; seules les catégories resolved/unresolved/unknown sont exposées, jamais les adresses IP.
  - [x] D3a — Expose les noms DNS SAN des certificats SWAG et leur expiration, avec listes bornées ; aucune correspondance n'est déclarée certaine sans association explicite.
  - [x] D3b — Signale la couverture SAN d'une route uniquement si le fichier de site inclut la configuration TLS SWAG et qu'un seul certificat allowlisté est identifié ; sinon état inconnu.
  - [ ] D4 — Mutations réseau séparées, prévisualisées et soumises à approbation explicite.
- [x] **V0.7-E — Assistant opérateur :** diagnostic read-only et propositions de plans, approbation humaine obligatoire via le workflow existant.
  - [x] E1 — Agrégation locale des dernières sondes, certificats, routes et archives avec recommandations non mutatrices ; supervision continue et plans d'action restent à construire.
  - [x] E2 — Génération locale de propositions de vérification bornées, classées par priorité et rattachées aux constats ; elles restent sans exécution et exigent une validation humaine.
  - [x] E3 — Détecte les observations périmées avec un seuil renforcé pour SWAG ; une donnée ancienne déclenche une nouvelle vérification et ne vaut jamais état actuel.
  - [x] E4 — Historise les constats examinés par administrateur, de manière owner-scoped et auditée ; l’accusé de revue n’approuve ni n’exécute une opération.

**Priorité :** catalogue, puis supervision, puis sauvegarde/restauration, puis accès réseau, enfin assistant opérateur. La V0.7 ne réactive pas par elle-même l'exécution distante mutante. PDM/PegaProx restent les références d'administration avancée des hyperviseurs ; ProxUI se concentre sur la coordination entre infrastructure, services HIS et exploitation.

## V0.7-D — Assistant opérateur contrôlé

- [x] Prévisualisations non exécutables DNS/TLS/route, preuves manquantes et garde-fous explicites.
- [x] Décisions administrateur owner-scoped sur les prévisualisations (besoin de preuves / accepté pour planification / rejeté), avec audit et sans exécution.
- [x] Plans de correction déterministes soumis à approbation humaine. _(Brouillons digestés et décision administrateur, sans exécution.)_

- [x] Brouillons de plans de correction DNS/TLS/routes, typés, digestés, idempotents, expirables et strictement non exécutables.

- [x] Décision administrateur liée au digest d'un brouillon : revue manuelle ou rejet, atomique, auditée et sans déverrouillage d'exécution.

- [x] Export Markdown copiable du dossier de revue manuelle, avec digest, proposition, préconditions, impacts et retour arrière.

- [x] Refus des brouillons fondés sur une acceptation de revue absente, future ou âgée de plus de 24 heures ; nouvelle observation et revue requises.

- [x] Invalidation d'une revue si une observation SWAG plus récente est arrivée ou si l'observation liée dépasse cinq minutes ; nouvelle observation et revue humaines exigées avant création du brouillon et avant son approbation pour revue manuelle.
- [x] Empreinte SHA-256 canonique des domaines, routes, états DNS et métadonnées TLS ; toute différence entre l'empreinte revue et l'observation courante invalide le dossier avant création ou approbation. Les prévisualisations sont aussi liées à l'identifiant exact de la sonde source et sont refusées si elle a été remplacée avant la revue. Les brouillons et validations existants sont aussi marqués `stale` et rendus renouvelables dans l'interface.


## V0.8 — Exploitation fiable, preuves de maintenance et préparation des opérations

La V0.8 transforme les inventaires et diagnostics déjà disponibles en un socle d'exploitation quotidien plus fiable. Elle privilégie les preuves vérifiables, la traçabilité, la prévention des erreurs et les prévisualisations. Elle ne débloque aucune exécution distante mutante par défaut.

Le plan détaillé et les critères de sortie sont décrits dans [`docs/ROADMAP_V08.md`](ROADMAP_V08.md).

**Axes V0.8 :**
- [x] **V0.8-A — Centre d'attention opérateur :** regrouper les alertes actionnables, leur sévérité, leur fraîcheur, leur provenance et leur acquittement ; dédupliquer les événements et conserver un historique auditable.
- [x] **V0.8-B — Sauvegardes vérifiables :** distinguer visibilité, intégrité, cohérence applicative et restaurabilité ; produire des preuves explicites et une prévisualisation de restauration sans lancer de restauration. _(Preuves et prévisualisation ; la sonde PBS reste à essayer sur un serveur réel.)_
- [x] **V0.8-C — Versions et maintenance :** collecter des versions disponibles depuis des sources explicitement autorisées, comparer avec les versions installées, exposer les écarts et préparer des plans d'update digestés sans exécution automatique. _(Versions installées déclarées à la main par un administrateur, marquées comme telles ; pas de découverte automatique.)_
- [x] **V0.8-D — Durcissement de l'agent et du cycle de vie :** compléter les gates de préproduction, la révocation, la concurrence et la réconciliation ; conserver l'exécution distante fermée tant que les validations ne sont pas signées. _(Gates logicielles ; la préproduction jetable reste à faire.)_
- [x] **V0.8-E — Exploitabilité et reprise :** améliorer l'export des preuves, les diagnostics de dépendances, les contrôles de santé applicatifs et les procédures de reprise documentées. _(Diagnostic et dossier disponibles par API.)_

## V0.9 — Catalogue et déploiement déclaratif

Le périmètre logiciel V0.9 est clôturé en mode plan-only : catalogue, modèles déclaratifs, compatibilité, prévisualisation, approbation et réconciliation humaine sont intégrés. Les favoris persistants owner-scoped et la validation stricte des postconditions des reçus signés sont inclus. Aucun dispatch distant mutateur n'est activé.

La matrice de livraison détaillée est maintenue dans [docs/ROADMAP_V09_STATUS.md](ROADMAP_V09_STATUS.md), et les critères techniques dans [docs/ROADMAP_V09.md](ROADMAP_V09.md).

## V1.0 — Préparation de la première version stable

La V1.0 est en phase de fermeture des gates de sécurité, fiabilité, exploitation et release engineering. Les contrôles automatisés déjà intégrés ne remplacent pas les validations externes requises : revue de sécurité indépendante, préproduction Proxmox jetable, restauration depuis une sauvegarde off-host, installation/mise à niveau/rollback et approbation humaine.

Le suivi exhaustif des gates est maintenu dans [docs/ROADMAP_V10_V1.md](ROADMAP_V10_V1.md), avec la [checklist de publication](RELEASE_CHECKLIST_V1.md) et le [dossier de preuves candidat](V1_RELEASE_CANDIDATE_EVIDENCE.md). Tant que les preuves obligatoires ne sont pas attachées au commit candidat exact, V1.0 ne doit pas être publiée comme prête pour la production. L'exécution distante mutatrice reste désactivée.

## V1.1 — Services auto-hébergés supplémentaires

### Forge Git — alternative auto-hébergée à GitHub

- [ ] Ajouter **Forgejo** au catalogue des services installables HIS/ProxUI comme forge Git auto-hébergée de référence (dépôts Git, interface web, utilisateurs, organisations/équipes, issues et pull requests).
- [ ] Définir le profil de déploiement : CT LXC dédié ou VM Docker selon le modèle de service retenu, stockage persistant des dépôts et des données, ressources minimales et stratégie de sauvegarde/restauration.
- [ ] Prévoir les accès HTTPS derrière SWAG et SSH Git via le VPN uniquement par défaut ; toute exposition publique doit être explicite, documentée et validée par l'opérateur.
- [ ] Intégrer le service au cycle de vie HIS : dépendances, paramètres typés, secrets, préflight, état runtime, mise à jour, sauvegarde, restauration et suppression avec prévisualisation.
- [ ] Documenter et tester la synchronisation optionnelle avec GitHub (miroirs/push-mirror) sans rendre GitHub nécessaire au fonctionnement de la forge.
- [ ] Ajouter les tests du catalogue, de l'installateur, des sauvegardes et des règles d'exposition avant d'autoriser son installation depuis ProxUI.

**Choix initial :** Forgejo est la solution de référence à évaluer et intégrer. Gitea pourra rester une alternative si une contrainte de compatibilité ou de maintenance le justifie. Ce chantier est planifié après la stabilisation V1.0 ; il ne modifie pas les gates de publication V1.0.
