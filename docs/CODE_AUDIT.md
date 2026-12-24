# Audit de code ProxUI

- **Dépôt :** `kstor4u/ProxUI`
- **Révision auditée :** `807db6194db27cffbb06f9942be17de2e7b5293a`
- **Mode :** audit en lecture seule, sans correction du code source
- **Document :** rapport destiné à être relu ou traité par un agent IA

## Résumé exécutif

L’audit a identifié deux problèmes de sécurité principaux :

1. les actions Telegram du backend ProxUI contournent le verrou des mutations Proxmox et le registre d’idempotence ;
2. la protection TOTP de l’installateur n’est pas atomique et peut autoriser une course sur un même code.

Deux problèmes de disponibilité ou de traçabilité importants ont également été relevés : la file HIS V2 peut rester bloquée par des opérations expirées, et les événements d’audit sont best-effort.

## Constats prioritaires

### 1. Haute — Telegram contourne le verrou des mutations Proxmox

**Références :**

- `backend/src/services/telegram/bot.ts:290-305`
- `backend/src/routes/proxmox.ts:33`
- `backend/src/services/proxmox/mutation-gate.ts:5-14`
- `backend/src/services/telegram/bot.ts:73-76`

**Constat :** `confirmGuestAction` appelle directement `client.runGuestAction(...)`. Le chemin HTTP passe par `requireProxmoxMutationGate` et par le registre d’idempotence/reconciliation, mais le chemin Telegram ne passe par aucun de ces contrôles.

Avec `PROXMOX_MUTATIONS_DISABLED=true`, un administrateur Telegram peut donc encore démarrer, arrêter ou redémarrer une VM/CT. Le chemin Telegram ne produit pas non plus le reçu de mutation attendu pour la reconciliation.

`resolveUser` ne vérifie pas `deletionPendingAt`, ce qui peut laisser un compte en cours de suppression actif via Telegram.

**Impact :** contournement d’un contrôle de sécurité pendant une restauration, un rollback ou une reconciliation.

**Recommandation :** faire passer toutes les actions Telegram par le même service de mutation que l’API HTTP, vérifier le verrou `PROXMOX_MUTATIONS_DISABLED`, le compte actif et le registre d’idempotence, puis ajouter des tests de non-régression.

### 2. Haute — Protection TOTP non atomique

**Références :**

- `installer/backup-server/lib/totp.py:35-51`
- `installer/host/58-actions.sh` (helper TOTP embarqué)
- `installer/host/58-actions.sh:238-264`

**Constat :** la vérification TOTP effectue une séquence lecture → contrôle → écriture sans verrou. Deux requêtes concurrentes peuvent lire le même état et accepter le même code. Le verrou anti-bruteforce du script shell est également non atomique.

Le test simultané local n’a pas reproduit la course de manière déterministe, mais l’absence de verrou atomique est confirmée par le code.

**Impact :** rejouabilité possible d’un code TOTP et contournement du verrou anti-bruteforce sur des actions privilégiées, dont l’extinction et le redémarrage de l’hôte.

**Recommandation :** utiliser `flock` ou une transaction SQLite atomique avec compare-and-set, et sérialiser la vérification avec l’action. Ajouter un test déterministe de concurrence.

### 3. Moyenne — La file HIS V2 peut rester bloquée durablement

**Références :**

- `installer/agent/operation_store.py:223-248`
- `installer/agent/server.py:675-690`

**Constat :** le nettoyage dans `accept` ne supprime que les opérations terminales expirées, tandis que les opérations `accepted`, `queued` et `reconciliation_required` sont comptées dans la limite active. Le serveur ne démarre pas de `OperationWorker` pour expirer ces opérations.

Reproduction confirmée : après 128 opérations `accepted` expirées, le prochain accept retourne `OperationStoreError: operation_queue_full`.

**Impact :** indisponibilité de la file V2 après accumulation d’opérations expirées ou non résolues.

**Recommandation :** expirer et nettoyer les opérations non terminales expirées, définir une rétention pour `reconciliation_required` et ajouter un test de saturation avec expiration.

### 4. Moyenne — Les événements d’audit sont best-effort

**Références :**

- `backend/src/services/audit/record.ts:17-37`

**Constat :** `recordAuditEvent` intercepte toutes les erreurs et laisse l’opération métier se terminer. Une action sensible peut donc être exécutée sans trace d’audit si l’écriture MongoDB échoue.

**Impact :** perte de traçabilité pour des opérations de sécurité.

**Recommandation :** pour les actions critiques, utiliser un outbox durable ou refuser l’opération si la trace de sécurité ne peut pas être persistée.

### 5. CI — Issues non authentifiées et automatisation IA

**Références :**

- `.github/workflows/branch-monitor.yml:39-46`
- `.github/workflows/ai-technical-pilot.yml:38-44,112-164`

**Constat :** `branch-monitor` sélectionne la première issue portant un titre donné sans vérifier son auteur. Une issue créée par un tiers avec le même titre peut être modifiée et commentée par le workflow.

Le pilote IA envoie le contenu de l’issue #3 au modèle sans contrôle d’auteur, puis publie automatiquement `codex_task` comme instruction `@codex`. Cela constitue une surface de prompt injection à durcir.

**Impact :** modification de contenu de suivi et injection possible d’instructions dans un automate Codex.

**Recommandation :** identifier les issues par auteur et identifiant stable, et exiger une validation humaine avant toute publication ou dispatch d’instruction IA.

### 6. Secrets dans les logs de l’installateur

**Références :**

- `installer/host/15-admin-user.sh:82-83`
- `installer/verify/20-summary.sh:202,217`
- `installer/host/58-actions.sh:377-380`
- `installer/core/10-logging-checks.sh:5-9`

**Constat :** le mot de passe administrateur généré, les mots de passe DNS/ntfy et le secret TOTP sont affichés dans la sortie de l’installateur, qui est aussi redirigée vers un log persistant.

Le log est en `0600`, ce qui limite l’exposition au root et à la session, mais les secrets restent persistés.

**Impact :** exposition de secrets dans les logs, le terminal ou les systèmes d’agrégation.

**Recommandation :** ne pas imprimer les secrets ; utiliser une remise sécurisée à usage unique ou un affichage explicitement non persisté.

## Points secondaires

- `backend/src/services/proxmox/client.ts:144-146,182-184` utilise `response.json()` sans limite de taille de réponse, ce qui peut permettre une déni de service par une réponse upstream excessive.
- La CI audite seulement backend et frontend (`.github/workflows/ci.yml:192-198`), pas `host-agent`.
- Des fichiers Python générés `.pyc` sont commités sous `installer/agent/**/__pycache__`, et `.gitignore` ne couvre pas `__pycache__/`.
- `npm ci` signale `@primevue/themes` comme déprécié ; migration vers `@primeuix/themes` recommandée.

## Vérifications effectuées

- Builds backend, frontend et host-agent : **OK**.
- Tests backend hors intégration MongoDB : **636 tests réussis**.
- Tests frontend : **81 tests réussis**.
- Tests host-agent : **17 tests réussis**.
- Tests Python de l’agent HIS : **264 tests réussis**.
- `npm audit --omit=dev --audit-level=high` sur backend, frontend et host-agent : **0 vulnérabilité**.
- Syntaxe de tous les scripts shell : **OK**.
- Reproduction HIS V2 : `OperationStoreError: operation_queue_full` après 128 opérations `accepted` expirées.
- Tests d’intégration MongoDB/Compose non exécutés : daemon Docker indisponible.
- Arbre Git final de l’audit initial : **propre**.

## Ordre de traitement recommandé

1. Corriger le contournement des mutations par Telegram.
2. Rendre la vérification TOTP et le verrou anti-bruteforce atomiques.
3. Corriger l’expiration et la rétention de la file HIS V2.
4. Rendre la traçabilité des actions critiques fiable.
5. Durcir les workflows CI et supprimer les secrets des logs.
6. Traiter les points secondaires de robustesse et d’hygiène du dépôt.

---

Ce document ne contient aucun secret. Il décrit des constats de code et des limites de vérification, pas une validation de sécurité en production.


## Suivi des constats sur la branche main

Le rapport ci-dessus décrit l'état exact du commit audité `807db6194db27cffbb06f9942be17de2e7b5293a`. Les vérifications suivantes ont été faites sur l'état ultérieur de `main` (après les évolutions de décembre 2026) afin de ne pas présenter comme encore ouverts des défauts déjà corrigés.

| Constat | État observé sur main | Vérification |
|---|---|---|
| 1. Actions Telegram hors verrou/idempotence | **Corrigé** | `confirmGuestAction` vérifie le verrou, puis passe par `executeProxmoxMutation`; `resolveUser` exclut les comptes avec `deletionPendingAt`. |
| 2. Rejeu TOTP et verrou anti-bruteforce | **Corrigé dans l'installateur** | Le helper Python verrouille un inode sidecar avec `flock`, remplace l'état atomiquement et le wrapper sérialise compteur, consommation TOTP et action privilégiée. |
| 3. File HIS V2 saturée par opérations expirées | **Corrigé** | `OperationStore.accept` marque `accepted/queued` expirées comme `expired` avant le calcul de capacité ; les opérations ambiguës restent conservées pour réconciliation. |
| 4. Audit best-effort | **Corrigé pour le dispatch des mutations Proxmox** | `executeProxmoxMutation` persiste `proxmox.mutation.intent` via `recordCriticalAuditEvent` avant tout appel upstream et refuse le dispatch si cette écriture échoue. `recordAuditEvent` reste best-effort pour les événements non critiques. |
| 5. Confiance des issues/workflows IA | **Partiellement corrigé** | Le monitor de branche filtre déjà l'auteur du tracker ; le pilote vérifie l'auteur de l'issue #3, filtre les PR de contributeurs de confiance et ne dispatch aucune tâche automatiquement. Le contrôle de l'auteur de l'issue de suivi homonyme est **corrigé et fusionné** dans la [PR #340](https://github.com/kstor4u/ProxUI/pull/340), après validation de tous les jobs CI. |
| 6. Secrets dans les logs | **Corrigé pour les chemins examinés** | Le mot de passe admin généré et le secret TOTP sont remis dans des fichiers root-only ; le résumé affiche des emplacements protégés, pas les valeurs des secrets. Les mots de passe DNS/ntfy ne sont pas imprimés par les lignes de résumé auditées. |

### Points secondaires

- Limitation de taille des réponses Proxmox et maintien du slot de concurrence pendant la lecture du body : **corrigé et fusionné** dans la [PR #338](https://github.com/kstor4u/ProxUI/pull/338) après validation de tous les jobs CI, y compris le smoke test Compose.
- Propagation des erreurs locales de surcharge `503` dans la collecte de télémétrie optionnelle : **corrigé et fusionné** dans la [PR #339](https://github.com/kstor4u/ProxUI/pull/339).
- Contrat semver du catalogue et immutabilité des champs couverts par la signature : **corrigé et fusionné** dans la [PR #341](https://github.com/kstor4u/ProxUI/pull/341).
- Facettes de catégories owner-scoped indépendantes de la pagination : **corrigé et fusionné** dans la [PR #342](https://github.com/kstor4u/ProxUI/pull/342).
- Détection des ports hôte dupliqués dans une prévisualisation : **corrigé et fusionné** dans la [PR #344](https://github.com/kstor4u/ProxUI/pull/344).
- Limites explicites sur les catalogues et graphes de dépendances pour prévenir les entrées excessives ou trop profondes : **corrigé et fusionné** dans la [PR #345](https://github.com/kstor4u/ProxUI/pull/345).
- Validation renforcée des paramètres entiers et des ports déclarés : en cours de validation CI dans la [PR #346](https://github.com/kstor4u/ProxUI/pull/346).
- La CI inclut désormais un job de build/test de `host-agent`.
- `.gitignore` couvre `__pycache__/` et `*.py[cod]`. Cela empêche les nouveaux artefacts non suivis, mais ne prouve pas à lui seul que tous les anciens artefacts éventuellement déjà suivis ont été retirés.
- La recommandation de migration PrimeVue doit être réévaluée séparément sur les dépendances actuellement verrouillées.

**Conclusion de suivi :** les constats de sécurité prioritaires 1 à 3 et 6, ainsi que le contrôle d'audit préalable aux mutations Proxmox, sont corrigés dans le code examiné. Le point 5 est maintenant durci : les workflows vérifient les auteurs de leurs issues de suivi et le pilote IA ne dispatch aucune tâche automatiquement. Les changements #338, #339, #340, #341, #342, #344 et #345 sont désormais fusionnés dans `main`. La PR #346 complète les validations du DSL de déploiement et reste soumise à la CI.
