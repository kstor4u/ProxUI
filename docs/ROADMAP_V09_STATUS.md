# V0.9 — matrice de livraison

État consolidé à partir des PR fusionnées dans `main`. Une capacité n'est cochée que lorsque son implémentation est intégrée ; une PR ouverte ne compte pas comme livrée.

## Catalogue (A)

| Élément | État | Livraison |
|---|---|---|
| A1 Contrat versionné d'application | Livré | #156 |
| A2 Provenance, signatures et confiance | Livré | #173, #179 |
| A3 Découverte et interface catalogue | Livré | #158, #174 |
| A4 Compatibilité Proxmox/guest/architecture/stockage/réseau | Livré | #157 |
| A5 Synchronisation de sources allowlistées, cache et fraîcheur | Partiel | #204 et #205 livrent les politiques owner-scoped, le cache MongoDB, la fraîcheur, l'API et l'UI de synchronisation GitHub Releases allowlistée ; les autres collecteurs restent à implémenter. |
| A6 Extensions locales privées | Livré (contrat) | #210 formalise les extensions owner-scoped, les identifiants locaux, la promotion Ed25519 et les règles d'import/export data-only. |

## Modèles déclaratifs (B)

| Élément | État | Livraison |
|---|---|---|
| B1 DSL déclaratif borné | Livré | #164 |
| B2 Paramètres typés et limites | Livré | #170, #178 |
| B3 Graphe de dépendances et conflits | Livré | #160, #180, #181 |
| B4 Profils et capacité des volumes | Livré | #175, #182 |
| B5 Références de secrets chiffrées et owner-scoped | Livré | #184, #186 |
| B6 Fuzzing et limites adversariales | Livré (tests déterministes) | #200, #202 et #208 couvrent URL/traversal, limites, identifiants malformés et invariance du graphe sous permutation ; un fuzzer continu reste hors périmètre. |

## Prévisualisation (C)

| Élément | État | Livraison |
|---|---|---|
| C1 Plan digesté lié au catalogue et à l'inventaire | Livré | #175 |
| C2 Vérifications de capacité et volumes | Partiel | Capacité/volumes couverts (#175, #182) ; ports, DNS/TLS et quotas restent à consolider. |
| C3 État désiré, effets, risques et revue | Livré (preview only) | #175, #192, #196 et #206 détaillent effets, limites DNS/TLS/quota, preuves, sauvegardes et frontières de rollback ; aucune mutation n'est activée. |
| C4 Invalidation sur changement des preuves/politiques | Livré | #183, #194 |
| C5 Approbation admin revalidée compare-and-set | En cours | PR #211 porte la revalidation live, la confirmation digestée, le CAS, la révocation et l'audit ; CI en cours. |
| C6 Export JSON/Markdown expurgé | Livré | #193 |

## Adaptateurs bornés (D)

| Élément | État | Livraison |
|---|---|---|
| D1 Contrat de capacités déclaratives HIS plan-only | Livré | #185 |
| D2 Adaptateur HIS status/plan-only | Partiel | Contrat plan-only livré (#185) ; comparaison complète catalogue local/ProxUI à terminer. |
| D3 Protocole d'agent signé et cible-lié | Livré (contrat + anti-rejeu) | #201 définit les enveloppes Ed25519 target-bound ; #209 persiste les request IDs et nonces uniques avec expiration. Aucun dispatch distant n'est branché. |
| D4 Reçus signés, postconditions, anti-rejeu et reprise explicite | Partiel renforcé | #201 définit les reçus signés et postconditions ; #209 persiste atomiquement les IDs de reçus et leurs preuves. Le raccord à la réconciliation V0.6 reste à terminer. |
| D5 Simulation et préproduction jetable | Partiel | Simulation disponible ; parcours de préproduction complet à valider. |
| D6 Révocation, rotation, rollback et arrêt d'urgence | Partiel | #203 documente la rotation Ed25519, révocation deny-first, arrêt d'urgence et récupération ; l'automatisation de ces contrôles reste à intégrer et tester. |

## Expérience opérateur (E)

| Élément | État | Livraison |
|---|---|---|
| E1 Assistant de déploiement complet | En cours | PR #211 porte le formulaire et le flux de prévisualisation live ; CI en cours. |
| E2 Comparaison état actuel / désiré | Partiel | Vue de comparaison et revalidation live dans PR #211 ; CI en cours. |
| E3 Vue et ordre des dépendances | Livré | Ordre de résolution exposé par #175 ; affichage et revue dans PR #211, CI en cours. |
| E4 Timeline de cycle de vie | Livré | #191, #196 |
| E5 Déploiement multi-cibles avec limites de concurrence | Partiel | Prévisualisation par lots jusqu'à 10 cibles dans PR #211 ; CI en cours, orchestration/arrêt sur erreur à compléter. |
| E6 Historique et dossier de diagnostic | Livré | #191, #193 |

## Conclusion

La V0.9 n'est pas encore déclarable terminée. Les principaux bloqueurs de sortie sont :
- valider et fusionner le workflow de prévisualisation/approbation #211 après CI ;
- ajouter les collecteurs de versions non-GitHub et finaliser les contrôles DNS/TLS/quota ;
- raccorder les reçus persistés #209 à la réconciliation V0.6 et à la révocation effective des clés ;
- terminer la validation de préproduction jetable et la preuve d'arrêt d'urgence.

L'exécution mutatrice distante reste explicitement désactivée.

Aucune approbation de plan ne doit être interprétée comme une autorisation d'exécution. L'exécution distante mutatrice reste fermée par défaut.
