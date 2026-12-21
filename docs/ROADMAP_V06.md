# V0.6 — Fiabilité, observabilité et préflight HIS contrôlé

## Objectif

Faire passer ProxUI d'une orchestration préparée et observable à un système d'exploitation contrôlé, sans ouvrir implicitement l'exécution mutante. La V0.6 consolide d'abord les preuves, les événements, la réconciliation et les contrôles d'exploitation. Une activation de mutation n'est pas un objectif automatique de cette version.

## Périmètre

### A. Événements et observabilité
- [x] Notifications configurables pour les changements d'état des nœuds Proxmox, la fin des tâches, les alertes de seuil stockage et les opérations Proxmox importantes (issues du journal d'audit).
- [x] Préférences par utilisateur et canal Telegram : activation séparée des nœuds/tâches/opérations et limite anti-bruit de 1 à 60 notifications/heure (20 par défaut).
- [x] Déduplication persistante par propriétaire/canal/eventKey, transitions d'état uniquement, curseur d'audit initialisé à l'activation et reprise après redémarrage.
- [x] Historique consultable des notifications avec état de livraison (envoyée, en cours, échec, supprimée par limite), tentatives et code d'erreur borné.
- [x] Aucun secret, token, manifeste complet ou journal brut dans une notification ; les notifications d'opérations utilisent uniquement l'action et une cible bornée.

### B. Fiabilité des opérations HIS
- [x] Réconciliation humaine des opérations ambiguës, avec reçu de preuve, acteur, horodatage et décision audités.
- [x] Reçus de postconditions versionnés et liés à l'identité exacte de la cible et au digest du plan.
- [ ] Annulation coopérative et reprise uniquement lorsqu'un wrapper prouve qu'aucun effet ambigu ne peut être répété.
- [x] Verrous conservés tant qu'une cible est en état ambigu ; aucune relance automatique d'une mutation incertaine.
- [x] API et UI de consultation et d'enregistrement des décisions, sans endpoint de commande libre.

### C. Préflight distant strictement non mutateur
- [x] Enregistrer un parcours dédié de demande/consultation du préflight SWAG derrière un drapeau distinct, désactivé par défaut.
- [x] Cible locale issue d'une configuration root-owned, identité exacte server/type/guest/instance, aucun choix de cible fourni par le client.
- [x] Route mTLS dédiée et allowlistée ; seul le couple SWAG/reconfigure préflight est admissible.
- [x] Le préflight ne peut appeler que les sondes de statut existantes ; reçu obligatoire `effectState=not_started`.
- [x] Tests de flag désactivé, authentification mTLS, rejeu, cible incorrecte, annulation, concurrence et absence d'effet.
- [x] Aucun handler de mutation enregistré, aucun worker générique activé, aucun changement des routes execute/resume (423).

### D. Préparation opérationnelle
- [x] Runbook de déploiement, rotation/révocation des certificats, permissions système, sauvegarde et restauration.
- [x] Tests de concurrence/charge légère et de panne automatisés sur composants isolés ; résultats documentés.
- [ ] Préproduction Proxmox jetable et revue indépendante obligatoires avant tout GO de production.

## Ordre de livraison

1. [x] Notifications d'état des nœuds et de fin de tâches, avec déduplication persistante.
2. [x] Historique, préférences, anti-bruit et extension aux alertes stockage et opérations Proxmox.
3. [x] Modèle de réconciliation humaine, reçus de postconditions et UI/API de décision, sans dispatch mutateur.
4. [x] Parcours de préflight SWAG dédié, mTLS, cible locale root-owned, désactivé par défaut ; backend, UI et agent ne réalisent qu’une sonde read-only.
5. Documentation d'exploitation, matrice de tests et validation préproduction.

## Critères de sortie

- Les notifications sont fiables, dédupliquées, isolées par propriétaire et ne divulguent aucune donnée sensible.
- Toute opération HIS interrompue ou ambiguë est consultable et réconciliable sans retry automatique.
- Le préflight live SWAG est accessible uniquement via son contrat dédié et reste strictement en lecture seule.
- Les endpoints HIS `execute` et `resume` restent fermés (423) ; `executionAvailable=false`.
- La V0.6 n'est pas déclarée opérationnellement validée avant les essais Proxmox jetable, la revue de sécurité et un GO humain distinct.

## Hors périmètre explicite

- Shell ou commande distante arbitraire.
- Installation, reconfiguration, mise à jour ou suppression HIS à distance.
- Activation automatique du worker V2 ou de l'agent systemd.
- Suppression des verrous en cas d'état ambigu.
- Validation de production sur la seule base d'une CI verte.

