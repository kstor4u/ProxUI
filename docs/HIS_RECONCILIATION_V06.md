# Réconciliation humaine HIS — V0.6

## Contrat de reçu

Le contrat versionné `schemaVersion: 1` lie chaque reçu à l'empreinte SHA-256 du plan et à la cible exacte `serverId + guestType + guestId + instanceId`. Les contrôles sont bornés et structurés ; les journaux bruts, secrets, commandes et arguments libres sont exclus.

Trois états d'effet sont distingués :

- `not_started` : preuve explicite qu'aucun effet n'a commencé ;
- `verified_complete` : postconditions observées et tous les contrôles passent ;
- `ambiguous` : impossible de conclure sans risque.

## Décision humaine

La politique pure refuse tout reçu qui ne correspond pas exactement au digest et à la cible du plan. Une décision `confirm-no-effect` exige `not_started`. Une décision `confirm-completed` exige `verified_complete` et tous les contrôles réussis. Une décision `keep-ambiguous` conserve le verrou de cible.

Aucune décision ne déclenche une reprise, une relance ou une mutation. Un état ambigu ne libère jamais le verrou et ne peut pas être traité comme un échec réessayable. L'enregistrement de la décision, de l'acteur et de l'horodatage dans le flux d'exploitation sera raccordé à l'API dédiée dans l'étape suivante ; ce contrat n'ouvre aucune route d'exécution.

## Validation

Les tests unitaires couvrent la liaison digest/cible, les preuves insuffisantes, les postconditions échouées et le maintien du verrou ambigu. Aucune opération n'est exécutée sur Proxmox réel.
