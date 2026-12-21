# Contrat de protocole d'exécution HIS — conception V0.4.x

## Statut et portée

Le contrat a été conçu et sa première tranche de stockage SQLite V2 est implémentée dans `installer/agent/operation_store.py`, avec tests unitaires et exécution dans la CI Python. Cette tranche ne crée ni endpoint d'exécution, ni worker de mutation, ni commande agent. Le protocole agent actuellement livré reste strictement limité à `status`. Les routes HIS `execute` et `resume` restent fermées en HTTP 423 et `executionAvailable=false`.

Le worker/queue déjà présent dans `installer/agent` est conçu pour des sondes de statut idempotentes. Il ne doit pas être réutilisé tel quel pour des installations, suppressions ou reconfigurations : son redémarrage remet les jobs `running` en `queued`, ce qui pourrait répéter une mutation après un crash.

## Principes non négociables

1. **Aucune commande transportée.** Le protocole ne contient jamais de shell, exécutable, chemin, fragment de script, argument CLI, variable d'environnement ou commande Proxmox fourni par ProxUI.
2. **Mapping local fermé.** Chaque couple service/opération est relié côté agent à un wrapper versionné, audité et nommé dans une allowlist. Une opération absente de cette allowlist est rejetée.
3. **Plan immuable.** L'autorisation porte sur le digest du plan complet et sur une étape précise ; elle n'autorise pas un service ou un invité de manière générique.
4. **Cible exacte.** Chaque étape transporte l'identité d'instance, le serveur, le type d'invité et son ID, ainsi que l'identité du parent pour un composant embarqué. Aucun fallback vers un invité « ressemblant ».
5. **Double contrôle.** mTLS authentifie le client ProxUI ; un manifeste d'exécution signé par le backend autorise l'opération. L'agent vérifie la signature avec une clé publique épinglée, l'identité du destinataire, la version de protocole, l'expiration et l'usage unique.
6. **Idempotence persistante.** L'agent enregistre l'identifiant d'opération et d'étape avant dispatch, puis un reçu terminal après vérification. Un identifiant réutilisé avec un contenu différent est un conflit.
7. **Pas de promesse « exactly once ».** Après une coupure, il est parfois impossible de savoir si un effet externe a eu lieu. Un état ambigu devient `reconciliation_required`, jamais une relance automatique.
8. **Annulation coopérative seulement.** Une étape en attente peut être annulée. Une étape en cours reçoit un signal d'annulation si son wrapper le supporte ; aucun kill brutal ou rollback implicite. Si l'effet est déjà engagé, le job passe en réconciliation.
9. **Journal durable et minimal.** Identifiants, digest, transitions, timestamps, code d'erreur borné et reçu sont persistés. Pas de secrets, de sortie shell brute ni de contenu de configuration sensible.
10. **Fail closed.** Expiration, signature invalide, décalage d'horloge, version inconnue, base indisponible, cible ambiguë, capacité inconnue ou incohérence d'inventaire empêchent le dispatch.

## Contrat du manifeste signé

Le backend émet un manifeste par étape, jamais un manifeste global autorisant une liste libre de commandes. Schéma logique fermé :

- `protocolVersion` : version entière explicitement supportée ;
- `issuer` et `audience` : identités ProxUI et instance agent destinataire ;
- `operationId` : UUID stable du job logique ;
- `stepId` : UUID stable de l'étape du plan ;
- `planId` et `planDigest` : référence et SHA-256 du plan approuvé ;
- `serviceId`, `operation` : valeurs issues du catalogue et de l'allowlist agent ;
- `target` : `serverId`, `guestType`, `guestId`, `instanceId`, et `parentInstanceId` si intégré ;
- `parameters` : objet validé par le schéma versionné propre au service, absent ou vide tant qu'aucun mapping n'est audité ;
- `issuedAt`, `expiresAt`, `nonce` : fenêtre courte et usage unique ;
- `keyId` et `signature` : signature Ed25519 détachée en Base64 sur le JSON canonique trié par clés, tous les champs sauf `signature` ; l'agent n'accepte que les clés publiques `<keyId>.pub.pem` root-owned. Le vérificateur utilise OpenSSL en `shell=False`, refuse les autres algorithmes et contrôle la fenêtre temporelle, l'émetteur et l'audience.

Les clés privées de signature restent côté backend dans un stockage de secrets dédié ; elles ne sont jamais copiées sur l'hôte Proxmox. L'agent ne détient que les clés publiques autorisées et une politique de rotation. Le canal mTLS reste obligatoire en complément de la signature.

L'agent rejette les clés JSON dupliquées, les champs inconnus, les valeurs hors enum, les tailles excessives, les expirations et audiences incorrectes, les nonces rejoués, les signatures invalides et les cibles non conformes à son inventaire autorisé.

## API agent V2 — intake et consultation seulement

Les endpoints suivants sont implémentés derrière `HIS_AGENT_V2_ENABLED=1`, désactivé par défaut :

- `POST /v2/operations` : authentifie le client mTLS, valide les clés JSON dupliquées, vérifie le manifeste Ed25519, l'émetteur, l'audience, l'expiration et le nonce, puis persiste l'état `accepted`. Réponse `202` si nouveau, `200` si répétition strictement identique, `409` si identifiant/nonce réutilisé avec un contenu différent.
- `GET /v2/operations/{operationId}` : lit l'état et le reçu public sans exposer le manifeste.
- `POST /v2/operations/{operationId}/cancel` : annule immédiatement un job `accepted` ou `queued`, ou passe un job `running` à `cancel_requested`. Une annulation en cours est un signal coopératif ; l'agent ne tue pas le processus et ne prétend pas annuler un effet déjà appliqué. Un job terminal retourne `409`.

L'API V2 ne fait volontairement pas passer les opérations acceptées à `queued` et n'appelle aucun dispatcher. Un framework de worker V2 isolé est présent, mais `server.py` ne l'importe ni ne le démarre ; son registre de handlers de production est vide. Un couple service/opération sans handler échoue avant tout effet. Le préflight statique (`preflight_wrapper.py`) vérifie l'identité service/opération, la cible locale exacte et l'absence de paramètres distants. Un préflight live dédié à SWAG (`swag_preflight.py`) réutilise uniquement la sonde de statut allowlistée : `pct status` et `docker inspect` en lecture seule. Pour `swag/reconfigure`, il exige le CT exact, le composant SWAG `running` et une observation âgée de 15 secondes au maximum. Son résultat distinct `preflight_passed` porte obligatoirement `effectState=not_started` : il ne signifie jamais que la reconfiguration a réussi. Ces handlers ne sont pas enregistrés dans le serveur ; aucun worker V2 n'est démarré. Une exception de wrapper est traitée comme résultat ambigu (`reconciliation_required`), jamais relancée automatiquement. `/capabilities` continue d'annoncer uniquement le protocole V1 `status`. Le drapeau V2 exige un `HIS_AGENT_INSTANCE_ID` et un keyring Ed25519 root-owned non vide. L'installateur conserve le drapeau à `0`.

Au démarrage, tout job V2 resté `running` ou `cancel_requested` est converti en `reconciliation_required` ; il n'est jamais remis automatiquement en file. La réconciliation humaine et le worker V2 restent à implémenter.

Aucun endpoint `/shell`, `/command`, `/exec` générique, téléchargement de script ou choix de wrapper par le client n'est autorisé. Les routes V1 de statut restent séparées et inchangées.

## États du job et transitions

États persistés :

- `accepted` : manifeste authentifié, signé, non expiré, unique et validé ;
- `queued` : en attente d'un worker ;
- `running` : un worker a revendiqué atomiquement l'étape ;
- `cancel_requested` : demande de cancellation reçue pendant l'exécution ;
- `preflight_passed` : les contrôles statiques et, pour le wrapper SWAG, l'observation live en lecture seule ont réussi ; aucun effet n'a commencé ;
- `succeeded` : wrapper terminé et postconditions vérifiées ;
- `failed` : échec certain avant tout effet, ou échec dont l'état final est vérifié ;
- `cancelled` : annulation confirmée avant tout effet ;
- `reconciliation_required` : résultat externe indéterminé ou effet partiel non compensé ;
- `expired` : manifeste expiré avant dispatch.

Transitions autorisées :

- `accepted -> queued -> running`
- `queued -> cancelled`
- `running -> succeeded | failed | cancel_requested`
- `cancel_requested -> cancelled | succeeded | failed | reconciliation_required`
- `running -> reconciliation_required` en cas de perte de résultat ou de crash avec effet possible
- `accepted -> expired`

Aucun passage automatique de `running` vers `queued` après redémarrage pour une mutation. Le démarrage du worker marque les jobs interrompus comme `reconciliation_required`, sauf si le wrapper a fourni un protocole de reprise démontrant sans ambiguïté qu'aucun effet n'a commencé.

## Exécution multi-étapes côté ProxUI

- Le backend crée une tentative d'exécution distincte liée au plan approuvé, au digest et à la version du catalogue.
- Une seule étape est dispatchée à la fois ; les dépendances ne sont pas exécutées en parallèle par défaut.
- Avant chaque étape, le backend revalide propriété du serveur, approbation, verrou, expiration, digest, préconditions, inventaire et runtime.
- Le backend persiste l'ID d'opération avant l'envoi réseau. Une répétition réseau réutilise exactement le même manifeste et le même ID.
- Après réponse ou reconnexion, il lit l'état agent et vérifie le reçu, la cible et les postconditions. L'étape suivante n'est libérée qu'après succès vérifié.
- Un résultat ambigu bloque les étapes suivantes et conserve le verrou de cible jusqu'à réconciliation ou décision humaine.
- L'annulation d'un plan arrête la planification de nouvelles étapes. Elle ne prétend pas annuler un effet déjà appliqué.
- Les compensations sont des opérations distinctes, explicitement modélisées, approuvées et auditées ; aucun rollback générique n'est supposé.

## Contrat des wrappers HIS

Chaque wrapper devra déclarer et tester :

- service et opérations supportés, version minimale de l'installateur et prérequis hôte ;
- schéma de paramètres strict et valeurs par défaut explicites ;
- cible autorisée et règles parent/enfant pour les composants embarqués ;
- préconditions, effets possibles et postconditions observables ;
- délai maximal, limites CPU/mémoire/sortie, environnement minimal et chemins fixes ;
- point(s) d'annulation sûrs et distinction entre échec certain et résultat ambigu ;
- idempotency key persistée localement et stratégie de reprise propre à l'opération ;
- méthode de réconciliation après crash, coupure ou exécution partielle ;
- données sensibles à expurger du journal.

Le dispatcher garde `shell=False`, des chemins fixes et un environnement minimal. Aucun wrapper ne source un script fourni par le réseau. Si un wrapper appelle l'installateur HIS local, il doit appeler une fonction nommée auditée avec un schéma validé ; `install.sh --run` ne doit jamais être alimenté par des données distantes libres.

## Matrice minimale de tests avant activation

- signature valide/invalide, mauvaise audience, expiration, rotation et révocation de clé ;
- rejeu exact, même ID avec digest différent, nonce répété et requêtes concurrentes ;
- crash avant dispatch, pendant dispatch, après effet mais avant reçu, et pendant persistance ;
- perte réseau avant acceptation, après acceptation, pendant exécution et après succès ;
- redémarrage agent : aucune relance automatique d'une mutation dont l'effet est incertain ;
- annulation en file, en cours, trop tardive et après effet ;
- deux plans concurrents ciblant le même invité ; verrou conservé en état ambigu ;
- inventaire/runtime devenus obsolètes entre approbation et dispatch ;
- composants embarqués, invités autonomes, IDs dynamiques, cibles absentes et ambiguës ;
- paramètres inconnus, oversize, shell metacharacters, chemins et variables injectés ;
- postconditions, résultat partiel, échec de compensation et réconciliation manuelle.

Les tests unitaires et d'intégration simulés sont nécessaires mais insuffisants. La validation doit ensuite être effectuée sur Proxmox jetable selon `installer/docs/HIS_AGENT_PREPROD_VALIDATION.md`, avec snapshots/restauration, versions exactes, réseau restreint, scénarios de panne et preuve de rollback.

## Séquence d'implémentation recommandée

1. Revue indépendante de ce contrat et validation des schémas de signature/rotation.
2. Implémenter le modèle de job V2 et les transitions SQLite sans dispatcher aucune mutation.
3. Tester concurrence, crash, rejeu, rétention et récupération sur la seule opération de statut comme banc d'essai.
4. Ajouter la vérification des manifestes signés et les reçus, toujours sans opération mutante autorisée. Le vérificateur Ed25519 est implémenté, testé et raccordé à l'API d'intake V2 ; aucune opération n'est mise en file ni dispatchée.
5. Ajouter un préflight non mutateur lié à une cible locale exacte ; cette première tranche est implémentée et testée, mais ne valide ni la présence réelle de l'invité ni son état Proxmox.
6. Implémenter un premier wrapper de service réellement non destructif (lecture seule), avec vérifications d'état live et tests dédiés.
7. Tester sur Proxmox jetable, puis revue de sécurité indépendante.
8. Seulement après GO humain distinct, autoriser progressivement un service/opération à la fois.

Jusqu'à l'achèvement de toutes ces portes, `executionAvailable` reste `false`, les endpoints HIS `execute`/`resume` restent en 423 et aucun job de mutation n'est soumis à l'agent.
