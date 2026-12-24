# Audit de code ProxUI

- **Dépôt :** `kstor4u/ProxUI`
- **Révision auditée à l'origine :** `807db6194db27cffbb06f9942be17de2e7b5293a`
- **Mode :** audit en lecture seule ; le suivi ci-dessous distingue les constats historiques de l'état actuel de `main`.

## Résumé exécutif

L'audit initial a identifié six familles de risques : contournement du verrou de mutations via Telegram, concurrence TOTP, saturation de la file HIS V2, audit best-effort, confiance insuffisante dans les workflows GitHub/IA et secrets présents dans les logs de l'installateur. Il relevait également des limites de taille des réponses Proxmox, d'hygiène Python et de dépendances.

## Constats de l'audit initial

Les constats ci-dessous décrivent le code au commit audité, et ne doivent pas être interprétés comme l'état actuel de `main`.

1. **Haute — Mutations Telegram :** le chemin `confirmGuestAction` appelait directement `client.runGuestAction`, sans verrou global ni registre d'idempotence ; `resolveUser` ne rejetait pas les comptes en suppression. Recommandation initiale : partager le service de mutation HTTP, vérifier le verrou et l'état du compte.
2. **Haute — TOTP :** lecture/contrôle/écriture non atomiques et verrou anti-bruteforce shell non atomique. Recommandation initiale : verrou `flock` ou transaction compare-and-set, avec test déterministe.
3. **Moyenne — File HIS V2 :** opérations `accepted/queued/reconciliation_required` expirées comptabilisées dans la limite active. Reproduction initiale : 128 opérations acceptées expirées provoquaient `operation_queue_full`.
4. **Moyenne — Audit :** `recordAuditEvent` best-effort pouvait perdre la trace d'une action sensible si MongoDB échouait.
5. **CI / automatisation IA :** sélection d'issues par titre et contrôles d'auteur incomplets, avec risque de prompt injection dans le pilote IA.
6. **Secrets installateur :** certaines valeurs (mot de passe admin généré, secrets DNS/ntfy et TOTP) apparaissaient dans la sortie et les logs persistants.
7. **Points secondaires :** réponses Proxmox non bornées, couverture CI host-agent incomplète à l'époque, fichiers Python générés suivis par Git et avertissement de dépréciation PrimeVue.

## Suivi vérifié sur main

| Constat | État | Éléments de vérification |
|---|---|---|
| Mutations Telegram | **Corrigé** | Vérification du verrou puis passage par `executeProxmoxMutation` ; comptes avec `deletionPendingAt` exclus. |
| TOTP / anti-bruteforce | **Corrigé dans l'installateur** | Verrouillage d'un inode sidecar avec `flock`, remplacement atomique de l'état et sérialisation de la vérification avec l'action privilégiée. |
| Expiration file HIS V2 | **Corrigé** | `OperationStore.accept` expire les opérations `accepted/queued` avant le calcul de capacité ; les états ambigus restent disponibles pour réconciliation. |
| Audit des mutations | **Corrigé pour le dispatch Proxmox** | `executeProxmoxMutation` persiste l'intention critique avant l'appel upstream et refuse le dispatch si l'audit échoue. Les événements non critiques restent best-effort. |
| Confiance workflows | **Durci, suivi résiduel** | Vérifications d'auteur sur les issues de suivi ; pilote IA sans dispatch automatique. Contrôle de l'auteur de l'issue homonyme corrigé dans [PR #340](https://github.com/kstor4u/ProxUI/pull/340). |
| Secrets des logs | **Corrigé pour les chemins examinés** | Secrets admin/TOTP remis dans des fichiers root-only ; résumés limités aux emplacements protégés ; valeurs DNS/ntfy non imprimées par les lignes examinées. |

### Remédiations fusionnées

- Réponses Proxmox bornées et slot de concurrence conservé jusqu'à lecture du body : [PR #338](https://github.com/kstor4u/ProxUI/pull/338).
- Propagation de la surcharge locale HTTP 503 : [PR #339](https://github.com/kstor4u/ProxUI/pull/339).
- Contrôle auteur issue de suivi : [PR #340](https://github.com/kstor4u/ProxUI/pull/340).
- Contrat semver et immutabilité des champs signés : [PR #341](https://github.com/kstor4u/ProxUI/pull/341).
- Facettes de catégories owner-scoped indépendantes de la pagination : [PR #342](https://github.com/kstor4u/ProxUI/pull/342).
- Détection des ports hôte dupliqués en prévisualisation : [PR #344](https://github.com/kstor4u/ProxUI/pull/344).
- Bornes de taille/profondeur/fan-out du catalogue et graphe de dépendances : [PR #345](https://github.com/kstor4u/ProxUI/pull/345).
- Validation des entiers sûrs, noms de ports et collisions de ports invités, avec corpus adversarial déterministe : [PR #346](https://github.com/kstor4u/ProxUI/pull/346), **fusionnée**.

La CI inclut désormais build/tests de `host-agent`. `.gitignore` couvre `__pycache__/` et `*.py[cod]` ; l'arbre Git courant vérifié ne suit aucun `__pycache__` ni `.pyc`.

## Vérifications consignées lors de l'audit initial

- Builds backend, frontend et host-agent : OK.
- Tests backend hors intégration MongoDB : 636 réussis.
- Tests frontend : 81 réussis.
- Tests host-agent : 17 réussis.
- Tests Python de l'agent HIS : 264 réussis.
- `npm audit --omit=dev --audit-level=high` sur backend, frontend et host-agent : 0 vulnérabilité.
- Syntaxe des scripts shell : OK.
- Reproduction de la saturation HIS V2 : `operation_queue_full` après 128 opérations expirées.
- Les tests d'intégration MongoDB/Compose n'étaient pas disponibles lors de cet audit initial (daemon Docker indisponible).

## Suivi restant

- Réévaluer séparément l'avertissement de dépréciation `@primevue/themes` avant toute migration vers `@primeuix/themes`.
- Continuer les revues de sécurité indépendantes et la validation préproduction des composants sensibles.
- Les mutations distantes HIS restent désactivées ; ce rapport ne constitue pas une autorisation d'activation ni une validation de sécurité en production.

**Conclusion :** les constats de code principaux de l'audit initial ont reçu des corrections suivies dans `main`. Les PR #338, #339, #340, #341, #342, #344, #345 et #346 sont fusionnées. Le présent document conserve la distinction entre l'état historique audité et les remédiations ultérieures.
