# Orchestration du cycle de vie HIS — V0.4

## Périmètre livré

La V0.4 introduit une chaîne de préparation persistée et revue par un administrateur :

1. **Intention stricte** : service, opération, identifiant serveur, type/ID invité et instance runtime exacte. Aucun champ de commande, shell, chemin exécutable ou argument libre.
2. **Planification** : le serveur vérifie la propriété du serveur, rapproche le catalogue, les dépendances, l'inventaire Proxmox et les identités runtime.
3. **Préconditions** : chaque contrôle est `passed`, `failed`, `unknown` ou `acknowledgement-required`. Un inventaire incomplet, une instance absente/ambiguë, une dépendance non vérifiée ou une capacité CPU/RAM/stockage non mesurée bloque l'approbation.
4. **Prévisualisation** : étapes ordonnées, invités ciblés, dépendances, intégrations, impacts et niveau de risque.
5. **Empreinte** : le plan et l'intention sont liés à un digest SHA-256. Une approbation avec un digest différent est refusée.
6. **Approbation** : seul un administrateur dont le rôle est revérifié en base peut approuver/rejeter/annuler. L'approbation est persistée avec journal.
7. **Destructif** : suppression exige une reconnaissance des risques, une confirmation explicite de revue de sauvegarde hors bande et la phrase exacte `REMOVE <serviceId>`.
8. **Idempotence** : clé unique par propriétaire ; une répétition identique retourne le plan existant, une réutilisation pour une autre intention renvoie un conflit.
9. **Verrouillage** : index unique sur la cible serveur/type/ID, acquis atomiquement à l'approbation. Deux plans approuvés ne peuvent pas détenir simultanément le même invité. Rejet/annulation libère le verrou ; expiration TTL supprime les plans périmés.
10. **Journal** : création, approbation, rejet, annulation et refus d'exécution sont tracés avec acteur, date, digest et détail non sensible.

## API

- `POST /api/his/plans` : créer ou retrouver une prévisualisation (authentification).
- `GET /api/his/plans/:planId` : consulter un plan du propriétaire.
- `POST /api/his/plans/:planId/approve` : approbation administrateur liée au digest.
- `POST /api/his/plans/:planId/reject` : rejet administrateur.
- `POST /api/his/plans/:planId/cancel` : annulation administrateur avant exécution.
- `POST /api/his/plans/:planId/execute` : réponse permanente 423 ; aucune commande n'est lancée.
- `POST /api/his/plans/:planId/resume` : réponse permanente 423 ; aucune reprise distante n'est activée.

Les routes sont protégées par session. Les routes de décision revérifient le rôle administrateur en base. Les réponses sont no-store via le middleware API.

## Limites fonctionnelles explicites

- `update` est rejeté tant que le catalogue ne déclare pas cette capacité et que la collecte de versions n'est pas approuvée.
- Les paramètres par service restent des objets stricts vides. Aucun paramètre métier n'est accepté avant la définition d'un schéma propre au service et d'un mapping installateur audité.
- Les services intégrés (CrowdSec, Portail, ARR) ne produisent jamais de création de VM/CT autonome. L'installation d'un composant intégré vise son parent ; si l'état du parent n'est pas vérifié, le plan est bloqué.
- Les invités existants sans runtime correspondant ne sont jamais réinstallés automatiquement.
- La confirmation de sauvegarde est une attestation humaine hors bande ; ProxUI ne prétend pas avoir vérifié le contenu ou la restaurabilité d'un backup.

## Porte d'exécution — volontairement fermée

Le protocole agent actuellement validé n'autorise que des sondes de statut. Aucun dispatch install/reconfigure/update/remove n'existe dans cette version. L'endpoint d'exécution renvoie toujours `423 Locked`, même après approbation. Le verrou d'approbation est un verrou de concurrence sur les plans, pas un verrou d'exécution distante.

Pour ouvrir cette porte dans une version ultérieure, il faut obligatoirement :
- schémas de paramètres fermés et mappings vers fonctions HIS nommées, service par service ;
- contrat agent versionné avec commandes fixes, jamais de shell arbitraire ;
- idempotence côté agent, journal durable, timeout, résultat vérifié, annulation/reprise définies ;
- tests d'échec, coupure réseau, rejeu, concurrence, rollback et récupération sur Proxmox jetable ;
- revue sécurité indépendante, validation préproduction et GO humain explicite.

## Validation

Les tests unitaires/API/CI vérifient les contrats et la préparation. Ils ne remplacent pas un test d'exploitation sur un cluster Proxmox jetable. Aucun test de mutation réelle n'est déclaré effectué.
