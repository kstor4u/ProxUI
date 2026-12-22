# Découverte runtime HIS et couverture Proxmox

## Composants intégrés

Le catalogue identifie les composants `embedded` (par exemple CrowdSec et Portail sous SWAG, ARR sous Docker). Ils ne sont jamais rapprochés comme des VM/CT autonomes.

Le service `runtime-discovery.ts` croise trois preuves distinctes :
- le parent CT/VM du catalogue et sa présence dans l'inventaire Proxmox du serveur ;
- une instance runtime autonome du service parent, avec identité serveur/type/ID exacte ;
- une entrée runtime explicitement déclarée comme `embedded`, rattachée par `parentInstanceId`.

États retournés :
- `observed` : composant déclaré explicitement et lié à un parent unique ;
- `host-present-unverified` : parent présent, mais aucun enregistrement ne prouve l'installation du composant ;
- `host-absent` : parent absent de l'inventaire complet de ce serveur ;
- `unknown` : inventaire partiel ou indisponible ;
- `ambiguous` : plusieurs identités possibles ;
- `orphaned` : entrée composant sans parent runtime unique.

La découverte est une projection en lecture seule. Elle ne crée, ne corrige et ne supprime aucune entrée du registre. Une présence de VM/CT n'est jamais interprétée comme preuve d'installation du composant.

## Couverture de l'inventaire

Chaque serveur expose son état (`online`, `partial`, `offline`), le nombre de nœuds attendus et interrogés quand il est connu, l'heure d'observation et une raison non sensible en cas d'échec. La couverture globale vaut `complete`, `partial` ou `unavailable`.

Un serveur n'est complet que si au moins un nœud a été retourné et que toutes les listes VM et CT de chaque nœud ont été lues et validées. Les erreurs d'un serveur ne masquent pas les résultats des autres. Une absence n'est conclue que pour les inventaires complets ; un inventaire partiel ou hors ligne donne `unknown`.

## Versions

Le registre conserve la version observée et accepte une provenance explicite : `his-installer`, `package-manager`, `container-image` ou `service-probe`. Le champ source reste optionnel pour lire les enregistrements historiques.

`version-policy.ts` compare uniquement deux preuves explicites, fraîches et au format SemVer : version installée et version disponible. Les valeurs telles que `latest`, les formats non comparables, les preuves manquantes, périmées ou datées dans le futur donnent `unknown`. La comparaison distingue mise à jour disponible, version identique et version installée plus récente que la référence fournie.

**Limite actuelle :** aucun collecteur ne va interroger automatiquement les dépôts de paquets, registres de conteneurs ou services distants pour obtenir les versions disponibles. Aucune sonde agent nouvelle n'est activée. La politique de comparaison et le contrat de provenance sont prêts ; la collecte effective attend un contrat de sonde, des permissions minimales, des tests et une revue de sécurité.

## Sécurité et limites

- Toutes les données runtime restent isolées par propriétaire et serveur.
- Les vues runtime sont des projections en lecture seule.
- Pas de commande arbitraire, de shell distant, d'installation ou de mutation.
- Les résultats inconnus/ambigus sont affichés comme tels, sans sélection automatique.
- La CI ne remplace pas une validation sur Proxmox jetable.


## Inventaire des certificats SWAG non référencés

La sonde SWAG compare les chemins de certificats extraits de `nginx -T` à une liste bornée des fichiers `fullchain.pem` présents sous `/config/etc/letsencrypt/live`. Les chemins sont filtrés par une expression stricte ; seuls le nom du certificat, sa date d'expiration, son état et un maximum de quatre SAN DNS sont retournés. Les chemins de fichiers, clés privées et contenus PEM ne sont jamais exposés.

Les certificats présents mais absents des directives Nginx sont rapportés séparément avec un état `complete`, `partial` ou `unavailable`. Les listes et sorties de commandes sont bornées ; la sonde utilise uniquement des commandes fixes en lecture seule. Cet inventaire ne supprime, ne renouvelle et ne modifie aucun certificat.


## Correspondance route → invité Proxmox

Les routes SWAG attribuées à un service sont rapprochées de l'inventaire Proxmox owner-scoped. Une identité n'est affichée comme certaine que si la couverture globale de l'inventaire est complète, que le service possède exactement une correspondance et que son état est `present`. Plusieurs correspondances restent ambiguës ; une couverture partielle ou indisponible reste inconnue ; un service explicitement absent n'est signalé absent que si l'inventaire est complet. Les routes sans propriétaire identifié restent non attribuées.

Cette projection ne choisit jamais arbitrairement un invité et ne modifie ni le catalogue ni l'inventaire.
