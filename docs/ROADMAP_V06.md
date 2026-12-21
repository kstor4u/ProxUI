# V0.6 — Fiabilité, observabilité et préflight HIS contrôlé

## Objectif

Faire passer ProxUI d'une orchestration préparée et observable à un système d'exploitation contrôlé, sans ouvrir implicitement l'exécution mutante. La V0.6 consolide d'abord les preuves, les événements, la réconciliation et les contrôles d'exploitation. Une activation de mutation n'est pas un objectif automatique de cette version.

## Périmètre

### A. Événements et observabilité
- [ ] Notifications configurables pour les changements d'état des nœuds Proxmox, les tâches et les événements opérationnels importants.
- [ ] Préférences par utilisateur et par canal, avec désactivation simple et seuils anti-bruit.
- [ ] Déduplication persistante, transitions d'état uniquement, reprise après redémarrage sans renvoi massif.
- [ ] Historique consultable des notifications et état de livraison (envoyée, différée, échec).
- [ ] Aucun secret, token, manifeste complet ou journal brut dans une notification.

### B. Fiabilité des opérations HIS
- [ ] Réconciliation humaine des opérations ambiguës, avec preuve, acteur, horodatage et décision audités.
- [ ] Reçus de postconditions versionnés et liés à l'identité exacte de la cible et au digest du plan.
- [ ] Annulation coopérative et reprise uniquement lorsqu'un wrapper prouve qu'aucun effet ambigu ne peut être répété.
- [ ] Verrous conservés tant qu'une cible est en état ambigu ; aucune relance automatique d'une mutation incertaine.
- [ ] API et UI de consultation explicites, sans endpoint de commande libre.

### C. Préflight distant strictement non mutateur
- [ ] Enregistrer un parcours dédié de demande/consultation du préflight SWAG derrière un drapeau distinct, désactivé par défaut.
- [ ] Cible locale issue d'une configuration root-owned, identité exacte server/type/guest/instance, aucun choix de cible fourni par le client.
- [ ] Route mTLS dédiée et allowlistée ; seul le couple SWAG/reconfigure préflight est admissible.
- [ ] Le préflight ne peut appeler que les sondes de statut existantes ; reçu obligatoire `effectState=not_started`.
- [ ] Tests de flag désactivé, authentification, rejeu, cible incorrecte, annulation, concurrence et absence d'effet.
- [ ] Aucun handler de mutation enregistré, aucun worker générique activé, aucun changement des routes execute/resume (423).

### D. Préparation opérationnelle
- [ ] Runbook de déploiement, rotation/révocation des certificats, permissions système, sauvegarde et restauration.
- [ ] Tests de charge et de panne automatisés sur composants isolés ; résultats documentés.
- [ ] Préproduction Proxmox jetable et revue indépendante obligatoires avant tout GO de production.

## Ordre de livraison

1. Notifications d'état des nœuds et de fin de tâches, avec déduplication persistante.
2. Historique et préférences de notification, puis extension aux autres événements.
3. Modèle de réconciliation humaine et reçus de postconditions, sans dispatch mutateur.
4. Parcours de préflight SWAG dédié, mTLS, cible locale root-owned, désactivé par défaut.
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

