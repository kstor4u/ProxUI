# V0.9 — matrice de livraison

État consolidé à partir des PR fusionnées dans `main`. Une capacité n'est cochée que lorsque son implémentation est intégrée ; une PR ouverte ne compte pas comme livrée.

## Catalogue (A)

| Élément | État | Livraison |
|---|---|---|
| A1 Contrat versionné d'application | Livré | #156 |
| A2 Provenance, signatures et confiance | Livré | #173, #179 |
| A3 Découverte et interface catalogue | Livré | #158, #174 |
| A4 Compatibilité Proxmox/guest/architecture/stockage/réseau | Livré | #157 |
| A5 Synchronisation de sources allowlistées, cache et fraîcheur | Livré (GitHub + OCI) | #204/#205 livrent GitHub Releases ; #221 ajoute les manifestes OCI publics, le cache owner-scoped et l'UI. APT et sondes restent policy-only et désactivés. |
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
| C5 Approbation admin revalidée compare-and-set | Livré (review only) | #215 livre la revalidation live, la confirmation digestée, le CAS, la révocation et l'audit. L'approbation n'autorise aucune exécution. |
| C6 Export JSON/Markdown expurgé | Livré | #193 |

## Adaptateurs bornés (D)

| Élément | État | Livraison |
|---|---|---|
| D1 Contrat de capacités déclaratives HIS plan-only | Livré | #185 |
| D2 Adaptateur HIS status/plan-only | Livré (lecture seule) | Contrat plan-only #185 et comparaison owner-scoped des catalogues, compatibilité, dépendances et confiance #217/#219/#220. |
| D3 Protocole d'agent signé et cible-lié | Livré (contrat + anti-rejeu + trust) | #201 définit les enveloppes Ed25519 target-bound ; #209 persiste les request IDs/nonces ; #213 et #218 gèrent les clés owner-scoped et leur révocation. Aucun dispatch distant n'est branché. |
| D4 Reçus signés, postconditions, anti-rejeu et reprise explicite | Livré (réconciliation humaine) | #201 définit les reçus signés ; #209 les persiste avec anti-rejeu ; #212 les relie à la réconciliation V0.6, cible/digest liés et décision humaine explicite. |
| D5 Simulation et préproduction jetable | Partiel | Simulation disponible ; parcours de préproduction complet à valider. |
| D6 Révocation, rotation, rollback et arrêt d'urgence | Partiel renforcé | #203 documente le cycle de vie ; #213/#218 livrent le registre Ed25519, l'activation par empreinte, une seule clé active par instance et la révocation d'urgence. L'arrêt du service distant et le firewall restent des étapes opératoires séparées. |

## Expérience opérateur (E)

| Élément | État | Livraison |
|---|---|---|
| E1 Assistant de déploiement complet | Livré (preview only) | Assistant HIS existant et workflow de prévisualisation live, paramètres, sauvegardes et approbation dans #215. |
| E2 Comparaison état actuel / désiré | Livré | Vue desired/observed et revalidation des preuves live dans #215. |
| E3 Vue et ordre des dépendances | Livré | Ordre déterministe #175 et affichage/revue dans #215. |
| E4 Timeline de cycle de vie | Livré | #191, #196 |
| E5 Déploiement multi-cibles avec limites de concurrence | Livré (preview only) | Prévisualisation par lots jusqu'à 10 cibles, concurrence bornée et résultats isolés par cible dans #215 ; aucune exécution n'est lancée. |
| E6 Historique et dossier de diagnostic | Livré | #191, #193 |

## Conclusion

La V0.9 n'est pas encore déclarable terminée. Les principaux bloqueurs de sortie sont :
- compléter les collecteurs de versions non-GitHub et les contrôles DNS/TLS/quota ;
- valider et fusionner le collecteur OCI de la PR #221, puis compléter les sources APT/sondes ;
- finaliser les contrôles DNS/TLS/quota ;
- achever la validation de préproduction jetable et tester le parcours d'arrêt d'urgence complet, y compris arrêt du service et firewall.

L'exécution mutatrice distante reste explicitement désactivée.

Aucune approbation de plan ne doit être interprétée comme une autorisation d'exécution. L'exécution distante mutatrice reste fermée par défaut.
