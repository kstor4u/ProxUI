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
| A6 Extensions locales privées | À compléter | Séparation et promotion contrôlée à formaliser. |

## Modèles déclaratifs (B)

| Élément | État | Livraison |
|---|---|---|
| B1 DSL déclaratif borné | Livré | #164 |
| B2 Paramètres typés et limites | Livré | #170, #178 |
| B3 Graphe de dépendances et conflits | Livré | #160, #180, #181 |
| B4 Profils et capacité des volumes | Livré | #175, #182 |
| B5 Références de secrets chiffrées et owner-scoped | Livré | #184, #186 |
| B6 Fuzzing et limites adversariales | Partiel renforcé | #200 et #202 ajoutent des cas adversariaux URL, traversal, enums, tailles et identifiants de sources ; une campagne property-based/fuzz dédiée reste à compléter. |

## Prévisualisation (C)

| Élément | État | Livraison |
|---|---|---|
| C1 Plan digesté lié au catalogue et à l'inventaire | Livré | #175 |
| C2 Vérifications de capacité et volumes | Partiel | Capacité/volumes couverts (#175, #182) ; ports, DNS/TLS et quotas restent à consolider. |
| C3 État désiré, effets, risques et revue | Livré (preview only) | #175, #192, #196 et #206 détaillent effets, limites DNS/TLS/quota, preuves, sauvegardes et frontières de rollback ; aucune mutation n'est activée. |
| C4 Invalidation sur changement des preuves/politiques | Livré | #183, #194 |
| C5 Approbation admin revalidée compare-and-set | En cours | PR #198 ouverte ; ne pas compter comme intégrée avant fusion. |
| C6 Export JSON/Markdown expurgé | Livré | #193 |

## Adaptateurs bornés (D)

| Élément | État | Livraison |
|---|---|---|
| D1 Contrat de capacités déclaratives HIS plan-only | Livré | #185 |
| D2 Adaptateur HIS status/plan-only | Partiel | Contrat plan-only livré (#185) ; comparaison complète catalogue local/ProxUI à terminer. |
| D3 Protocole d'agent signé et cible-lié | Livré (contrat) | #201 ajoute les enveloppes Ed25519 signées, l'expiration courte et le binding serveur/invité/instance/digest. Aucun dispatch distant n'est branché. |
| D4 Reçus signés, postconditions, anti-rejeu et reprise explicite | Partiel renforcé | #201 ajoute les reçus signés, postconditions typées et le contrat de consommation atomique des IDs ; l'adaptateur doit encore relier ce contrat au magasin persistant et à la réconciliation V0.6. |
| D5 Simulation et préproduction jetable | Partiel | Simulation disponible ; parcours de préproduction complet à valider. |
| D6 Révocation, rotation, rollback et arrêt d'urgence | Partiel | #203 documente la rotation Ed25519, révocation deny-first, arrêt d'urgence et récupération ; l'automatisation de ces contrôles reste à intégrer et tester. |

## Expérience opérateur (E)

| Élément | État | Livraison |
|---|---|---|
| E1 Assistant de déploiement complet | En cours | PR #198 apporte le formulaire de prévisualisation et les validations ; CI verte sur le SHA courant ; PR #198 reste ouverte et nécessite une réconciliation de branche avant fusion. |
| E2 Comparaison état actuel / désiré | Partiel | Vue de comparaison dans PR #198 ; CI verte sur le SHA courant ; PR #198 reste ouverte et nécessite une réconciliation de branche avant fusion. |
| E3 Vue et ordre des dépendances | Livré | Ordre de résolution exposé par #175 et #198 (la partie UI de #198 reste en attente de fusion). |
| E4 Timeline de cycle de vie | Livré | #191, #196 |
| E5 Déploiement multi-cibles avec limites de concurrence | Partiel | Prévisualisation par lots jusqu'à 10 cibles dans PR #198 ; orchestration/arrêt sur erreur à compléter et PR #198 nécessite une réconciliation de branche avant fusion. |
| E6 Historique et dossier de diagnostic | Livré | #191, #193 |

## Conclusion

La V0.9 n'est pas encore déclarable terminée. Les principaux bloqueurs de sortie sont :
- fusionner et vérifier l'assistant opérateur et l'approbation de la PR #198 après résolution de son état de branche ;
- fusionner l'UI des sources de versions (#205) et compléter les collecteurs non-GitHub ;
- compléter la campagne property-based/fuzz et le contrat d'extensions privées ;
- intégrer les reçus signés au magasin anti-rejeu persistant et à la réconciliation existante ;
- achever les effets/rollback détaillés (#206) et valider la préproduction jetable avant toute activation future.

Aucune approbation de plan ne doit être interprétée comme une autorisation d'exécution. L'exécution distante mutatrice reste fermée par défaut.
