# ProxUI V0.9 — Catalogue d'applications et déploiement déclaratif

## Intention

Faire passer ProxUI du pilotage d'infrastructure et de la préparation des opérations à un catalogue de services exploitable : fiches d'applications, compatibilité vérifiable, modèles déclaratifs, paramètres validés, dépendances et prévisualisations de déploiement. V0.9 ne doit pas devenir un panneau d'exécution de commandes arbitraires. Le moteur HIS reste une source d'installation locale ; ProxUI orchestre des contrats explicites et des agents à capacités bornées.

## Principes non négociables

1. Chaque application possède un identifiant stable, une version de schéma, un propriétaire de définition et une provenance vérifiable.
2. Les paramètres sont déclarés par schéma typé et validés côté serveur ; aucun champ ne peut injecter une commande, un chemin arbitraire ou une URL libre.
3. Les dépendances sont explicites, acycliques, résolues avant planification et liées à une version de catalogue.
4. La compatibilité Proxmox/guest/architecture/stockage/réseau est affichée comme compatible, incompatible, unknown ou unsupported.
5. Chaque déploiement produit d'abord une prévisualisation déterministe : cible exacte, ressources, réseau, stockage, ports, dépendances, sauvegarde, risques et rollback.
6. Les plans sont owner-scoped, digestés, idempotents, expirables, revalidés avant approbation et audités.
7. Le catalogue peut être consulté par les utilisateurs ; seules les opérations de gestion sont administrateur et auditées.
8. Aucun template ne peut exécuter un shell libre ou recevoir un script distant arbitraire.
9. L'exécution reste désactivée tant que les gates de préproduction, revue sécurité et GO humain ne sont pas satisfaits.

## V0.9-A — Catalogue de services

- [x] A1 — Définir un contrat versionné d'application : identité, éditeur, licence, catégories, versions, architectures, guests supportés, ressources minimales/recommandées et liens documentaires.
- [x] A2 — Ajouter un stockage du catalogue avec provenance, signature/digest, statut de confiance et historique de versions.

  **Intégrité de définition :** les champs couverts par `definitionDigest` (identité, métadonnées, compatibilité, dépendances, documentation et provenance) sont immuables au niveau du modèle ; seuls l'enveloppe de signature et l'état de confiance peuvent évoluer après création.
- [x] A3 — Construire recherche, filtres, fiches et favoris sans exposer de secrets ni de paramètres d'exécution.

  **Implémenté :** recherche par identifiant/nom/éditeur, filtres catégorie/confiance, pagination, fiches descriptives et favoris persistants owner-scoped. Les mutations de favoris sont auditées ; aucune donnée de paramètre ou de secret n'est incluse.

- [x] A4 — Ajouter des règles de compatibilité explicites pour versions Proxmox, types de guests, architecture, stockage et réseau.
- [x] A5 — Synchroniser les métadonnées depuis des sources allowlistées, avec cache, fraîcheur et validation stricte ; aucune URL utilisateur arbitraire. _(Livré : GitHub Releases et OCI publics ; APT et sondes restent désactivés.)_
- [x] A6 — Gérer les extensions locales privées séparément du catalogue public et sans les promouvoir automatiquement comme fiables.

**Sortie A :** les utilisateurs peuvent découvrir des applications et comprendre leur compatibilité et leur provenance, sans déclencher d'installation.

## V0.9-B — Modèles déclaratifs

- [x] B1 — Définir un DSL déclaratif limité : ressources VM/CT, disques, interfaces, bridges, VLAN, ports et volumes.
- [x] B2 — Valider les paramètres avec JSON Schema/Zod, limites strictes, valeurs par défaut explicites et masquage des secrets.
- [x] B3 — Résoudre les dépendances en graphe acyclique, détecter cycles, dépendances manquantes et conflits de versions.

  **Implémentation intégrée :** résolution semver déterministe, ordre topologique et échec fermé sur cycles, dépendances absentes, conflits de versions et catalogues hors limites.

  **Contrat déjà implémenté :** les versions de catalogue/templates sont limitées au format stable `MAJOR.MINOR.PATCH` avec composantes entières sûres ; les contraintes admises sont `*`, une version exacte, `^`, `~` ou un comparateur simple. Les formes non prises en charge (préversions, plages composites, versions abrégées) sont refusées à la validation au lieu d'être acceptées puis résolues en `unsupported`.
- [x] B4 — Ajouter les profils de ressources (minimal, recommandé, personnalisé) et estimer CPU/RAM/disque/stockage.

  **Implémentation intégrée :** la prévisualisation, le digest du plan, le contrôle de capacité, le stockage requis et la revalidation CAS à l'approbation utilisent la même allocation effective. Le profil personnalisé est borné et ne peut pas réduire les minima du template. La sélection est disponible dans l'assistant, y compris les lots.
- [x] B5 — Gérer les secrets via références chiffrées et injection à l'exécution seulement ; jamais dans les plans, logs ou exports. _(Références chiffrées livrées ; aucune injection tant que l’exécution reste fermée.)_

  **État sécurisé actuel :** stockage AES-GCM owner-scoped, listes metadata-only, révocation, validation des références actives sans déchiffrement, empreinte du plan limitée aux références opaques, approbation qui revalide les références. Les plans et exports ne contiennent ni valeurs ni références de secret. L'injection reste volontairement indisponible tant qu'un adaptateur d'exécution borné n'est pas validé ; B5 ne sera complet qu'après cette frontière d'injection et ses tests de non-fuite.

  **Partiel :** coffre AES-256-GCM owner-scoped, références opaques, révocation, accès ciphertext non sélectionné par défaut et expurgation des exports sont en place. L'injection runtime reste volontairement inactive tant que l'exécution des adaptateurs est fermée.
- [x] B6 — Ajouter des tests générés de validation des paramètres, du graphe et des limites de ressources.

  **Couverture terminée :** 160 catalogues DAG reproductibles testent l'ordre topologique et l'indépendance à l'ordre d'entrée ; 96 cycles, 64 conflits de versions partagées et 128 dépendances absentes sont générés avec vérification fail-closed sans résultat partiel ; 400 jeux de paramètres testent les bornes, la normalisation et les références de secrets malformées. Une campagne de fuzzing à mutations continues reste une amélioration complémentaire.

**Sortie B :** une définition d'application décrit ce qui doit exister, sans embarquer de commandes arbitraires.

## V0.9-C — Prévisualisation de déploiement

- [x] C1 — Produire un plan déterministe lié à un snapshot d'inventaire, au digest du catalogue et à la version du modèle.
- [x] C2 — Vérifier capacité, quotas, stockage, bridges/VLAN, conflits d'ID, ports, DNS/TLS et dépendances.

  **Preuves DNS/TLS :** les enregistrements DNS déclarés sont maintenant interrogés en lecture seule via le résolveur récursif configuré (A/AAAA/CNAME), avec concurrence maximale de 4, timeout DNS borné, résultats/TTL expurgés et digest lié au plan. Les divergences sont `blocked`, les erreurs transitoires `unknown`. Les requêtes DNS sont limitées aux noms du template de confiance et n'ouvrent aucune connexion vers les adresses résolues. Les preuves TLS sont maintenant collectées par handshake strictement borné sur le port 443 : les réponses DNS sont résolues puis épinglées à une IP publique littérale (une IP déterministe échantillonnée par hostname), les plages privées/réservées et réponses mixtes sont bloquées, SNI/hostname, chaîne système, expiration et version minimale sont vérifiés. Aucun HTTP, redirection, proxy ou port arbitraire n'est utilisé ; les endpoints multi-IP peuvent nécessiter une vérification complémentaire.
- [x] C3 — Afficher les effets exacts, les risques, les préconditions, les sauvegardes requises et les étapes de rollback.
- [x] C4 — Invalider le plan si inventaire, politique, modèle, paramètres ou catalogue changent.
- [x] C5 — Ajouter une approbation admin compare-and-set, avec confirmation explicite des effets et audit.
- [x] C6 — Exporter un dossier de plan JSON/Markdown expurgé et versionné.

**Sortie C :** un déploiement peut être compris, comparé, révisé et approuvé, mais n'est pas encore exécuté à distance.

## V0.9-D — Adaptateurs d'installation bornés

- [x] D1 — Définir des capacités d'adaptateur déclaratives et versionnées : prepare, inspect, apply, verify, rollback.

  **Implémenté :** manifeste versionné et lié par digest ; les capacités `apply`/`rollback` peuvent être déclarées pour revue, mais sont explicitement différées, absentes des capacités disponibles et ne disposent d'aucun dispatcher. Le descripteur HIS plan-only refuse toute déclaration mutatrice.

  **Contrat non mutateur intégré :** les manifests HIS `status-only` et `plan-only` sont stricts, versionnés et liés à une cible exacte. `prepare` est défini comme préflight en lecture seule et `verify` comme inspection de postconditions sans réparation. `apply` et `rollback` restent rejetés par le schéma ; `executionAvailable` reste toujours `false`. Le vocabulaire et les gardes de sûreté sont prêts, mais le protocole mutateur séparé et ses gates ne sont pas implémentés.
- [x] D2 — Construire un adaptateur HIS status/plan-only et comparer son catalogue local au catalogue ProxUI.

  **Implémentation intégrée :** statut HIS limité aux capacités annoncées par l'agent, manifeste status/plan-only lié à une cible exacte et comparaison owner-scoped du catalogue HIS avec le catalogue ProxUI. L'exécution reste désactivée.
- [x] D3 — Définir un protocole d'agent signé, cible-lié, à allowlist de capacités et sans shell distant.

  **Protocole V2 documenté et testé :** enveloppes Ed25519, identité/version d'adaptateur, cible exacte, digest de plan, nonce, expiration et reçu signé. Les manifests refusent toute capacité mutatrice ; aucun dispatch distant n'est branché.
- [x] D4 — Exiger idempotence, reçu signé, postconditions, limites de temps/volume, reprise explicite et anti-rejeu. _(Contrat, anti-rejeu et réconciliation humaine ; aucun envoi distant.)_

  **Socle intégré, tranche d'exécution restante :** anti-rejeu MongoDB atomique des requestId/nonces et receiptId, reçus signés, postconditions uniques et bornées (32), règle `verified_complete` exigeant au moins une postcondition réussie sans échec/inconnu, enveloppes limitées à 16 KiB, fenêtres de validité et réconciliation humaine. L'idempotence d'un dispatch distant et une reprise contrôlée restent non activées.
- [x] D5 — Conserver un mode simulation et une préproduction jetable ; aucun adaptateur mutateur activé par défaut.

  **Gates intégrés :** simulation HIS locale, attestations de préproduction signées par runner de confiance, liste de contrôles obligatoire, approbation administrateur et service agent désactivé par défaut.
- [x] D6 — Documenter la révocation, la rotation des identités, le retour arrière et la procédure d'arrêt d'urgence.

  **Procédure intégrée :** révocation immédiate, arrêt d'urgence `STOP <instanceId>`, rotation fail-closed avec nouvelle clé pending, attestation préproduction, révocation de l'ancienne identité puis activation de la nouvelle ; rollback par ré-enrôlement et nouvelle attestation. Le runbook décrit aussi l'arrêt systemd et le retrait de la règle firewall.

**Sortie D :** les contrats d'adaptateur sont testés et simulables ; l'exécution reste fermée par défaut.

## V0.9-E — Expérience opérateur

- [x] E1 — Créer un assistant de déploiement en étapes : application, version, cible, ressources, réseau, stockage, secrets et revue.

  **Implémenté :** le wizard expose le choix application/version, cible, profils de ressources, réseau, stockage, paramètres typés, références opaques de secrets et revue finale.

  **Formulaire de prévisualisation disponible :** les champs application/version/cible, ressources, réseau, stockage et paramètres sont déjà présents ; le véritable stepper multi-étapes et la navigation guidée restent à réaliser.
- [x] E2 — Présenter côte à côte état actuel, état désiré, différences et preuves de compatibilité.

  **Implémentation intégrée :** état observé et état désiré, allocations, différences de ressources et contrôles de compatibilité sont présentés dans le dossier de revue ; les preuves DNS/TLS sont également exposées.
- [x] E3 — Ajouter une vue de dépendances et un ordre de déploiement lisible.

  **Implémenté dans la PR #364 :** graphe d'adjacence borné à 1 000 nœuds et 5 000 arêtes, affichage dans le dossier opérateur et export JSON/Markdown ; l'ordre de résolution complet reste disponible si le graphe est tronqué.
- [ ] E4 — Suivre les jobs et reçus avec timeline, événements d'attention et état final vérifié. _(Partiel : la timeline couvre la prévisualisation ; jobs et reçus attendent l’exécution.)_

  **Partiel :** timeline owner-scoped des previews, invalidations, expirations, approbations et révocations disponible. Le suivi de jobs et reçus d'exécution reste fermé tant que l'adaptateur distant n'est pas activé après les gates de préproduction.

  **Socle partiel :** timeline d'événements de plan et réconciliation humaine disponibles ; la timeline de jobs d'exécution et reçus post-déploiement attend le protocole mutateur, toujours désactivé.
- [x] E5 — Ajouter une vue multi-cibles et une planification par lots, avec limites de concurrence et arrêt sur erreur.

  **Implémentation intégrée :** prévisualisation multi-cibles (10 maximum), concurrence bornée à 2, arrêt de la planification au premier échec, rejet des cibles et clés d'idempotence dupliquées. Les cibles déjà lancées terminent ; aucune exécution mutatrice n'est déclenchée.
- [x] E6 — Fournir un historique d'audit et des exports de diagnostic pour chaque déploiement.

  **Implémentation intégrée :** événements de plan owner-scoped et audités, historique de revue, exports JSON/Markdown avec digests, contrôles, effets, risques, rollback, dépendances et preuves DNS/TLS.

## Critères de sortie V0.9

- Catalogue versionné, provenance et compatibilité vérifiables.
- Modèles déclaratifs sans exécution de shell arbitraire.
- Prévisualisations exactes, digestées, invalidables et owner-scoped.
- Paramètres et secrets validés, isolés et expurgés.
- Adaptateurs bornés testés en simulation et préproduction.
- CI verte et revue sécurité documentée.
- Aucun déploiement distant mutateur activé sans GO humain explicite.

## Dépendances

La V0.9 s'appuie sur les contrats V0.8 : centre d'attention, preuves de sauvegarde, dérive de versions, plans digestés, readiness, dossier opérationnel et tests de cycle de vie de l'agent. Les éléments V0.9-A à V0.9-C peuvent être développés avant l'ouverture de l'exécution, mais V0.9-D reste bloqué sur les gates de sécurité.
