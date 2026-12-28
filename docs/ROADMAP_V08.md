# ProxUI V0.8 — Plan de livraison

## Objectif

Faire évoluer ProxUI d'un tableau de bord d'inventaire et de diagnostics vers un outil d'exploitation quotidienne fiable : prioriser les événements, prouver l'état des sauvegardes, suivre les versions et préparer les opérations de maintenance. La V0.8 reste conservatrice : aucune exécution distante mutante n'est activée par défaut, aucune preuve partielle n'est transformée en succès et chaque décision sensible reste attribuée à un administrateur.

## Règles de livraison

1. Chaque évolution est livrée par tranche testable, avec tests unitaires et tests d'API lorsque cela s'applique.
2. Les données restent owner-scoped ; toute action d'administration est autorisée côté serveur et auditée.
3. Chaque observation expose sa source, son horodatage, sa fraîcheur et sa couverture. Une donnée absente, périmée ou partielle reste `unknown`.
4. Les plans sont déterministes, digestés, idempotents, expirables et recalculés avant approbation.
5. Les exports neutralisent les contenus contrôlés par les services et ne contiennent aucun secret, jeton, clé privée, contenu PEM ni commande exécutable.
6. La CI valide le code ; les tests sur environnement jetable, la revue sécurité et le GO humain restent des gates séparés.
7. Aucun worker distant n'est activé, aucun handler mutateur n'est enregistré en production et aucune opération ne peut être déclenchée par une simple consultation.

## V0.8-A — Centre d'attention opérateur

**But :** réunir les signaux utiles de Proxmox et HIS dans une file d'attention lisible et exploitable, sans créer une seconde source de vérité.

- [x] A1 — Définir un contrat d'événement d'attention versionné : source, catégorie, sévérité, cible exacte, première/dernière observation, fraîcheur, état de couverture, fingerprint et lien vers la preuve source.
- [x] A2 — Construire un agrégateur pur et déterministe qui regroupe les événements équivalents, conserve les inconnues et évite les doublons entre sondes.
- [x] A3 — Persister les événements owner-scoped avec index adaptés, idempotence et rétention bornée ; les mises à jour ne doivent pas effacer la provenance initiale.
- [x] A4 — Ajouter les décisions d'acquittement/réouverture administrateur, liées à la version de l'événement et auditées ; un acquittement ne signifie jamais résolution.
- [x] A5 — Exposer une API paginée et filtrable, avec contrôles d'accès, compteurs cohérents et limites strictes.
- [x] A6 — Ajouter une vue opérateur avec filtres sévérité/source/état/fraîcheur, détails de preuve et distinction explicite entre actif, acquitté, résolu et inconnu.
- [x] A7 — Ajouter tests de concurrence, d'isolation entre propriétaires, de déduplication, d'expiration et de réouverture.

**Sortie A :** aucun événement ne peut être perdu par un acquittement, un signal périmé n'est jamais présenté comme actuel, et deux propriétaires ne peuvent ni lire ni modifier les événements l'un de l'autre.

## V0.8-B — Sauvegardes vérifiables

État : livré. La seule preuve d'intégrité lue est le champ `verification` rempli par Proxmox Backup Server ; tout autre stockage reste `unknown`. La sonde est exposée par l'API (pas encore par l'interface) et n'a pas été essayée contre un PBS réel.

**But :** ne plus confondre présence d'une archive, intégrité de son contenu et preuve de restaurabilité.

- [x] B1 — Définir un modèle de preuve de sauvegarde : archive exacte, stockage, taille, date, format, identité source, méthode de vérification, résultat, source et fraîcheur.
- [x] B2 — Distinguer les états `present`, `metadata-valid`, `integrity-verified`, `application-consistent`, `restore-tested`, `unknown` et `failed` sans promotion implicite entre niveaux.
- [x] B3 — Ajouter une sonde de vérification en lecture seule fondée uniquement sur une primitive Proxmox documentée et disponible ; si l'environnement ne fournit pas de preuve fiable, rester `unknown`.
- [x] B4 — Lier les preuves à l'empreinte exacte de l'archive et refuser leur réutilisation si taille, date, stockage ou identité changent.
- [x] B5 — Étendre la prévisualisation de restauration avec les conflits d'ID, capacité, stockage cible, réseau, dépendances et précautions ; ne pas lancer la restauration.
- [x] B6 — Produire un dossier de preuve Markdown/JSON versionné, neutralisé et exportable.
- [x] B7 — Tester les archives absentes, altérées, partielles, dupliquées, périmées et les erreurs API.

**Sortie B :** une archive simplement listée ne peut jamais être qualifiée d'intégrité vérifiée ou de restaurable.

## V0.8-C — Versions et maintenance

État : livré. Les plans de maintenance sont exposés par l'API seulement. Ils exigent une version installée dans le registre runtime, qu'aucune route n'alimente encore : en usage réel, aucun plan ne peut donc être créé pour l'instant.

**But :** rendre les écarts de versions visibles et préparer les maintenances sans exécuter de mise à jour.

- [x] C1 — Définir les sources de versions autorisées (métadonnées HIS, dépôts de paquets allowlistés, registres d'images configurés) et leur politique de confiance.
- [x] C2 — Ajouter des collecteurs read-only avec délais, tailles, formats et domaines strictement bornés ; aucune URL fournie par un utilisateur ne devient une cible de collecte.
- [x] C3 — Normaliser les versions et distinguer `current`, `update_available`, `ahead`, `unsupported`, `stale`, `unknown` et `source_error`.
- [x] C4 — Afficher la provenance, l'âge, la source et la politique de comparaison pour chaque version.
- [x] C5 — Construire un plan de maintenance déterministe : cible exacte, version source/cible, préconditions, dépendances, risques, sauvegarde requise, stratégie de retour arrière et digest.
- [x] C6 — Lier approbation et invalidation au digest et à la fraîcheur des observations ; toute modification de version, d'inventaire ou de politique invalide le plan.
- [x] C7 — Maintenir install/update/remove fermés ; aucun appel distant mutateur et aucun shell arbitraire.

**Sortie C :** ProxUI sait dire ce qui est connu, inconnu et obsolète, et sait préparer un plan révisable, mais ne met rien à jour.

## V0.8-D — Durcissement de l'agent et du cycle de vie

État : couvert par les tests et la documentation ; la matrice sur hôte jetable reste à exécuter.

- [x] D1 — Ajouter une matrice de tests de révocation mTLS, identité CN/SAN, rotation de certificats et refus des identités non autorisées.
- [x] D2 — Tester les limites de concurrence, quotas, timeouts, redémarrages et reprise SQLite avec injections de panne.
- [x] D3 — Vérifier l'idempotence, le rejeu, la liaison à la cible exacte et les transitions terminales des jobs V2.
- [x] D4 — Formaliser les préconditions de préproduction et le plan de retour arrière de l'agent ; l'installation reste inactive par défaut.
- [x] D5 — Ajouter une validation de configuration de l'agent qui n'ouvre aucun port, ne génère aucune CA et n'active aucun service.
- [x] D6 — Maintenir `executionAvailable=false` et les routes mutatrices fermées tant que la revue sécurité et le GO humain ne sont pas enregistrés.

**Sortie D :** la surface de statut mTLS est testée et documentée ; aucune capacité mutatrice n'est activée par défaut.

## V0.8-E — Exploitabilité, export et reprise

État : livré côté API (sans écran dédié). Les procédures de reprise sont écrites dans `docs/RECOVERY.md` mais pas répétées en réel ; l'état des workers Telegram et réseau hôte reste `unknown`.

- [x] E1 — Fournir un diagnostic de santé ProxUI (API, MongoDB, worker local, stockage, configuration critique) sans divulguer de secrets.
- [x] E2 — Ajouter un export de dossier d'exploitation contenant version ProxUI/HIS, couverture, observations récentes, tâches et événements pertinents, avec redaction stricte.
- [x] E3 — Ajouter un import de dossier de diagnostic hors ligne, validé par schéma/version et traité comme donnée non fiable ; aucun import ne déclenche une action.
- [x] E4 — Documenter les procédures de reprise ProxUI/MongoDB/agent, les sauvegardes de configuration et la restauration contrôlée.
- [x] E5 — Ajouter des tests de compatibilité de schéma et de migration sur données historiques anonymisées.
- [x] E6 — Ajouter une vérification de cohérence des permissions et des capacités déclarées entre backend, agent et interface.

**Sortie E :** les incidents peuvent être diagnostiqués et transmis avec un dossier expurgé, versionné et vérifiable, sans exposer de secrets ni exécuter d'action.

## Ordre de réalisation

1. A1–A3 : contrat, agrégation et persistance du centre d'attention.
2. A4–A7 : décisions, API, interface et tests.
3. B1–B7 : preuves de sauvegarde et prévisualisation de restauration.
4. C1–C7 : sources de versions et plans de maintenance non exécutables.
5. D1–D6 : durcissement agent/cycle de vie.
6. E1–E6 : diagnostic, export, reprise et compatibilité.

Les lots indépendants peuvent être développés en parallèle si leurs contrats sont stabilisés. Une CI en cours ne bloque pas les lots suivants ; un contrôle terminé rouge doit être corrigé avant d'étendre la branche concernée.

## Critères de sortie V0.8

- Tous les critères A à E sont cochés et couverts par des tests automatisés.
- Aucun accès inter-propriétaire, secret dans les exports, ou mutation implicite.
- Tous les plans et preuves sont liés à une cible et à un snapshot exacts.
- Les états inconnus, partiels et périmés restent visibles et ne sont jamais promus en succès.
- La CI est verte sur le commit final.
- Les gates de préproduction, revue sécurité et GO humain sont documentés séparément ; la V0.8 n'implique pas l'activation d'exécution distante.
