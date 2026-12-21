# Intégration HIS

## État actuel

ProxUI expose un catalogue descriptif des services gérés par HIS via
`GET /api/his/services`, qui indique aussi si l'agent HIS est joignable en mTLS
(`statusReady`). `executionReady` reste `false` : aucune opération d'installation,
de configuration ou de suppression n'est possible.

Seules les sondes de statut en lecture seule sont disponibles, pour les
administrateurs : `POST /api/his/services/:serviceId/status` crée un job
(audité, réutilisé s'il est déjà en cours pour le même service) et
`GET /api/his/jobs/:jobId` en lit le résultat. Voir `HIS-AGENT-PROTOCOL.md`.

Les identifiants du catalogue correspondent aux flags `ENABLE_*` et aux IDs
d'invités définis dans HIS. Les modes par défaut distinguent les choix demandés
à l'installation (`prompt`), les valeurs `skip`, et les options booléennes.
Le catalogue sert de contrat d'interface pour construire les écrans de services
sans présenter une exécution inexistante.

Un premier contrat Zod est défini dans `backend/src/services/his/contracts.ts`.
Il limite les identifiants et opérations, refuse les propriétés inconnues et
interdit tout paramètre libre. Une confirmation explicite est exigée pour
`remove`, `cleanup` ou le mode `remove`. Ce contrat n'est volontairement pas
exposé par une route HTTP : il ne déclenche encore aucun job de modification.

## Architecture d'exécution cible

L'exécution devra passer par un agent dédié sur l'hôte Proxmox, distinct du
backend ProxUI :

1. ProxUI crée un job typé (service, opération, paramètres validés).
2. L'agent authentifie la requête (mTLS ou HMAC avec anti-rejeu), puis vérifie
   une allowlist stricte de services, opérations et paramètres.
3. L'agent appelle uniquement des wrappers HIS prédéfinis ; aucun champ ne
   peut contenir une commande, un chemin arbitraire ou des arguments shell.
4. Les jobs et leurs transitions sont persistés et audités. Les opérations
   destructrices exigent une confirmation explicite distincte.
5. Les logs sont expurgés des secrets avant leur retour à ProxUI.

Le backend ProxUI ne doit jamais recevoir un shell root, une clé SSH root,
un socket Docker de l'hôte ou un accès général à l'API d'exécution Proxmox.

## Prochaines étapes

- Définir le protocole signé et l'identité de l'agent.
- Implémenter les wrappers HIS sans shell libre.
- Ajouter le stockage des jobs, l'audit et la récupération des journaux.
- Ajouter les formulaires frontend à partir de schémas de paramètres versionnés.
- Tester l'agent dans un environnement de préproduction avant toute activation.
