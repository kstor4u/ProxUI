# V0.9 — matrice de livraison

État consolidé à partir des PR fusionnées dans `main`. Une capacité n'est cochée que lorsque son implémentation est intégrée ; une PR ouverte ne compte pas comme livrée.

## Catalogue (A)

| Élément | État | Livraison |
|---|---|---|
| A1 Contrat versionné d'application | Livré | #156 |
| A2 Provenance, signatures et confiance | Livré | #173, #179 |
| A3 Découverte et interface catalogue | Livré | #158, #174 |
| A4 Compatibilité Proxmox/guest/architecture/stockage/réseau | Livré | #157 |
| A5 Synchronisation de sources allowlistées, cache et fraîcheur | À compléter | Le contrat de provenance/signature existe ; le cycle de synchronisation des sources externes n'est pas entièrement livré. |
| A6 Extensions locales privées | À compléter | Séparation et promotion contrôlée à formaliser. |

## Modèles déclaratifs (B)

| Élément | État | Livraison |
|---|---|---|
| B1 DSL déclaratif borné | Livré | #164 |
| B2 Paramètres typés et limites | Livré | #170, #178 |
| B3 Graphe de dépendances et conflits | Livré | #160, #180, #181 |
| B4 Profils et capacité des volumes | Livré | #175, #182 |
| B5 Références de secrets chiffrées et owner-scoped | Livré | #184, #186 |
| B6 Fuzzing et limites adversariales | Partiel | Tests de frontières présents (#178) ; campagne fuzz/property-based à compléter. |

## Prévisualisation (C)

| Élément | État | Livraison |
|---|---|---|
| C1 Plan digesté lié au catalogue et à l'inventaire | Livré | #175 |
| C2 Vérifications de capacité et volumes | Partiel | Capacité/volumes couverts (#175, #182) ; ports, DNS/TLS et quotas restent à consolider. |
| C3 État désiré, effets, risques et revue | Partiel | Prévisualisation et historique disponibles (#175, #192, #196) ; rollback détaillé à compléter. |
| C4 Invalidation sur changement des preuves/politiques | Livré | #183, #194 |
| C5 Approbation admin revalidée compare-and-set | En cours | PR #198 ouverte ; ne pas compter comme intégrée avant fusion. |
| C6 Export JSON/Markdown expurgé | Livré | #193 |

## Adaptateurs bornés (D)

| Élément | État | Livraison |
|---|---|---|
| D1 Contrat de capacités déclaratives HIS plan-only | Livré | #185 |
| D2 Adaptateur HIS status/plan-only | Partiel | Contrat plan-only livré (#185) ; comparaison complète catalogue local/ProxUI à terminer. |
| D3 Protocole d'agent signé et cible-lié | À compléter | |
| D4 Reçus signés, postconditions, anti-rejeu et reprise explicite | Partiel | Des briques existent dans V0.6 ; intégration au protocole d'adaptateur V0.9 à terminer. |
| D5 Simulation et préproduction jetable | Partiel | Simulation disponible ; parcours de préproduction complet à valider. |
| D6 Révocation, rotation, rollback et arrêt d'urgence | À compléter | Documentation et tests de cycle de vie à compléter. |

## Expérience opérateur (E)

| Élément | État | Livraison |
|---|---|---|
| E1 Assistant de déploiement complet | En cours | PR #198 apporte le formulaire de prévisualisation et les validations ; CI encore en cours à la date de cette matrice. |
| E2 Comparaison état actuel / désiré | Partiel | Vue de comparaison dans PR #198 ; fusion et vérification encore requises. |
| E3 Vue et ordre des dépendances | Livré | Ordre de résolution exposé par #175 et #198 (la partie UI de #198 reste en attente). |
| E4 Timeline de cycle de vie | Livré | #191, #196 |
| E5 Déploiement multi-cibles avec limites de concurrence | Partiel | Prévisualisation par lots jusqu'à 10 cibles dans PR #198 ; orchestration/arrêt sur erreur à compléter et CI en cours. |
| E6 Historique et dossier de diagnostic | Livré | #191, #193 |

## Conclusion

La V0.9 n'est pas encore déclarable terminée. Les principaux bloqueurs de sortie sont :
- terminer l'approbation et l'assistant opérateur après validation de la PR #198 ;
- compléter la synchronisation allowlistée des sources et les extensions privées ;
- achever la couverture adversariale des paramètres et des ressources ;
- définir puis tester le protocole d'agent signé, cible-lié, révocable, sans shell distant ;
- compléter la préproduction et la revue sécurité documentées.

Aucune approbation de plan ne doit être interprétée comme une autorisation d'exécution. L'exécution distante mutatrice reste fermée par défaut.
