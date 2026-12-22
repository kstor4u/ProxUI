# Assistant opérateur HIS

## Périmètre

L'assistant opérateur agrège les dernières observations HIS, les métadonnées des certificats et routes SWAG ainsi que les consultations d'archives Proxmox. Il produit des constats et des propositions de vérification ; il ne constitue pas une supervision continue.

## Fraîcheur des observations

- Une observation SWAG est signalée comme ancienne après 5 minutes.
- Les autres sondes de service sont signalées comme anciennes après 15 minutes.
- Une observation ancienne déclenche une recommandation de nouvelle sonde en lecture seule.
- Après rechargement de la page, la dernière observation persistée par invité reste prise en compte pour détecter un état périmé.
- Une observation absente ou inconnue ne doit jamais être interprétée comme un état sain.

## Propositions

Les propositions sont des checklists de revue, bornées et triées par priorité. Elles référencent les constats sources et ne déclenchent aucune commande, modification réseau, opération Proxmox, ni action de l'agent HIS.

## Accusé de revue

- La liste est privée au propriétaire authentifié.
- Seuls les administrateurs peuvent enregistrer un accusé de revue.
- Le serveur valide un snapshot strict et borné du constat, puis l'enregistre avec l'identité de l'acteur et l'horodatage.
- L'action est ajoutée au journal d'audit sous `his.operator.review`.
- Un accusé ne résout pas le problème, ne masque pas le constat et ne vaut pas approbation d'un plan.
- Si la sévérité, le service, le message, le détail ou la recommandation changent, l'ancien accusé n'est plus considéré comme valable pour le nouveau constat.

## Frontière de sécurité

Les routes de revue ne communiquent ni avec Proxmox ni avec l'agent HIS. Elles ne modifient aucun service, certificat, fichier Nginx, DNS, invité ou sauvegarde. Toute évolution opérationnelle reste soumise aux mécanismes de planification et d'approbation existants, qui conservent l'exécution distante verrouillée.

## Historique des sondes

Chaque polling réussi d'une sonde enregistre une observation owner-scoped et dédupliquée par identifiant de tâche. L'historique conserve l'état du service, les composants, un résumé numérique et une empreinte SHA-256 canonique des domaines, routes, états DNS, couvertures TLS et métadonnées de certificats SWAG. L'empreinte permet de détecter un changement sans conserver les domaines ni les noms de certificats. La lecture est bornée à 100 éléments par requête ; l'interface affiche les 20 plus récents. L'écriture de l'historique est non bloquante pour le résultat de la sonde.

## Fraîcheur et profondeur des archives

La vue de couverture résume le nombre d'archives visibles, la date et l'âge de la plus récente, ainsi que leur volume cumulé. Le diagnostic signale une archive de plus de sept jours et une profondeur inférieure à deux archives. Ces seuils sont des repères génériques d'alerte, pas une politique de sauvegarde configurée ni une exigence universelle : ils ne prouvent ni l'exécution d'un job, ni la rétention attendue, ni la cohérence applicative. Une date absente ou future est signalée comme métadonnée à vérifier. La validation des données couvertes, des dumps applicatifs et des restaurations reste une vérification distincte.

## Prévisualisation de restauration HIS

Depuis une archive listée pour une cible exacte, l'interface affiche une prévisualisation locale liée à serverId, nœud, type, VMID et volid. Elle reprend le périmètre et les précautions déclarés au catalogue, puis énumère les vérifications préalables. Les métadonnées date/taille sont classées `complete`, `incomplete` ou `invalid`. Le type et le VMID extraits du nom standard `vzdump-*`, ainsi que le VMID des métadonnées, sont comparés à la source exacte (`matched`, `mismatch`, `unknown`). Le format (`vma*` pour QEMU, `tar*` pour LXC) est contrôlé (`compatible`, `incompatible`, `unknown`). L'âge de l'archive et le nombre d'archives visibles sont comparés aux seuils `maxAgeDays` et `minimumArchives` lorsqu'une politique est configurée ; sans politique, aucun seuil arbitraire n'est appliqué. Ces contrôles utilisent uniquement les métadonnées : ils ne lisent pas le contenu et ne prouvent ni l'intégrité, ni la cohérence applicative, ni la restaurabilité. L’observation des archives doit aussi dater de cinq minutes au plus ; une observation absente, future ou périmée interdit l’export jusqu’au rechargement de la couverture. Avant de copier le dossier de revue, l’interface compare l’instantané local de l’archive, de la profondeur visible et de la politique (dont son horodatage de mise à jour) aux données actuellement chargées. Si elles diffèrent ou si la source a disparu, l’export est refusé et une nouvelle prévisualisation est demandée. Cette vérification ne remplace pas un rafraîchissement explicite des données Proxmox. La politique de rétention est évaluée séparément : activation, seuil maximal d’âge et minimum d’archives doivent être valides (entiers strictement positifs). Une politique désactivée ou invalide n’est jamais utilisée pour conclure qu’une sauvegarde respecte les seuils. Une synthèse déterministe classe les preuves `metadata-aligned`, `review-required` ou `inconsistent` et énumère les motifs à traiter. `metadata-aligned` signifie uniquement que les métadonnées évaluées concordent avec les contrôles déclarés ; ce statut ne vaut jamais preuve d'intégrité ou de restaurabilité. Un dossier Markdown de revue peut être copié ; il reprend l'identité, les évaluations, les précautions et les contrôles non effectués, neutralise les retours à la ligne/séparateurs des valeurs et rappelle qu'aucune restauration n'est exécutée. Le choix de la cible, la réservation d'un nouvel ID, l'approbation et l'exécution restent indisponibles.

## Politique de sauvegarde par service

Chaque brouillon de correction capture également, de manière immuable, l'identifiant de la sonde SWAG source, l'empreinte du snapshot, l'heure d'observation et l'heure de revue. Ces valeurs sont incluses dans le digest et revalidées à l'approbation ; l'export les reprend depuis le brouillon persisté plutôt que depuis un cache navigateur. Chaque propriétaire peut consulter ses politiques ; leur modification est réservée aux administrateurs et auditée. Une politique définit l'activation des alertes, l'âge maximal attendu (1 à 365 jours) et le nombre minimal d'archives visibles (1 à 100). En l'absence de réglage explicite, l'interface utilise des repères indicatifs de sept jours et deux archives. Les contrôles comparent uniquement les métadonnées de sauvegarde retournées par Proxmox ; ils ne prouvent ni couverture des données applicatives, ni cohérence de base, ni possibilité de restauration. Désactiver les alertes ne masque pas les erreurs d'accès, dates inconnues ou absences de cible.

## Résolution DNS des routes SWAG

La sonde vérifie au plus douze domaines exacts par observation avec `getent ahosts` sur le résolveur configuré sur l'hôte Proxmox. Les wildcards et les entrées hors quota restent `unknown`. Seul l'état `resolved`, `unresolved` ou `unknown` est retourné ; aucune adresse IP ni sortie brute de getent n'est conservée. Cette preuve décrit uniquement la résolution depuis l'hôte Proxmox : elle ne garantit pas la résolution depuis les clients, les DNS publics ou l'environnement réseau du conteneur SWAG. Une erreur de l'outil ou un délai dépassé reste inconnu, jamais déclaré non résolu.

## Prévisualisations de correction DNS, TLS et routes

Les constats DNS non résolus, couverture TLS incohérente et propriétaire de route inconnu peuvent produire un dossier de prévisualisation. Celui-ci structure les preuves à recueillir, les informations manquantes et les garde-fous avant une éventuelle évolution. Il ne propose aucune adresse IP déduite, ne modifie aucun enregistrement DNS, certificat ou fichier Nginx et ne déclenche aucun renouvellement, rechargement ou redémarrage.

Chaque prévisualisation est liée à l'identifiant de la sonde SWAG qui a produit ses constats. L'API refuse une revue si une observation plus récente a remplacé cette sonde entre l'affichage et la décision. Chaque revue administrateur capture l'empreinte de la dernière observation SWAG fraîche (5 minutes maximum). La création d'un brouillon et son approbation pour revue manuelle comparent cette empreinte à l'observation courante : toute différence DNS, TLS ou route invalide la revue et impose une nouvelle observation puis une nouvelle décision humaine. Une empreinte absente ou une observation périmée bloque le flux. Les brouillons et validations manuelles déjà enregistrés passent durablement à l'état `stale` lors de la consultation de l'historique si l'empreinte diffère, si l'observation n'est plus fraîche ou si une nouvelle sonde est arrivée après la revue (même lorsque son empreinte est identique). La cause et l'horodatage d'invalidation sont persistés (`observation-missing`, `observation-stale`, `observation-superseded`, `review-missing`, `snapshot-changed`) et restitués dans l'export. L'interface les marque comme invalidés et permet de repartir d'une nouvelle revue.

Les données manquantes doivent être fournies et confirmées par un administrateur. Les vérifications depuis le résolveur de l'hôte Proxmox ne remplacent pas les vérifications depuis les clients LAN/WAN ou depuis le conteneur SWAG. Une future action devra passer par un plan déterministe lié à une cible exacte, une revue des préconditions, une approbation humaine explicite et un retour arrière documenté. L'exécution distante reste indisponible.

## Décision de revue d'une prévisualisation

Les administrateurs peuvent enregistrer une décision owner-scoped sur chaque prévisualisation DNS/TLS/route :
- `needs_evidence` : les preuves ou informations sont insuffisantes ;
- `accepted_for_planning` : le sujet peut entrer dans une phase ultérieure de planification ;
- `rejected` : la proposition est rejetée.

La décision conserve l'identité de la prévisualisation, le constat source, le service, le type, une courte preuve et l'identité de l'administrateur. Elle est auditée. `accepted_for_planning` n'est ni une approbation d'opération, ni un ordre de mutation, ni une autorisation d'exécution. Aucun agent, DNS, certificat, fichier Nginx ou invité n'est contacté ou modifié par ces routes.

## Brouillons de plans de correction déterministes

Une prévisualisation dont la décision administrateur est `accepted_for_planning` peut servir de base à un brouillon structuré. La création exige une proposition explicite, typée selon le sujet :
- DNS : nom d'enregistrement, type A/AAAA/CNAME, cible fournie par l'administrateur et TTL borné ;
- TLS : nom d'hôte, SAN attendus, source de certificat et méthode de challenge ;
- route : nom de fichier SWAG limité à un basename `*.subdomain.conf`, service déclaré, upstream et port.

Le serveur valide strictement la proposition, vérifie la décision acceptée du même propriétaire, calcule un SHA-256 stable, enregistre les préconditions, impacts et une procédure de retour arrière. Une clé d'idempotence ne peut pas être réutilisée avec une proposition différente. Les brouillons expirent après sept jours.

Ces brouillons ne sont pas des plans d'opération HIS exécutables : ils ne modifient aucun DNS, certificat ou fichier, ne contactent aucun agent, ne lancent aucune commande et ne déclenchent aucun rechargement. Ils n'autorisent pas non plus une approbation ou un GO d'exécution. Toute action future devra faire l'objet d'une étape distincte de revue, de validation de cible et de sécurité.

### Décision sur un brouillon

Un administrateur peut ensuite enregistrer une décision liée au digest exact du brouillon, en confirmant explicitement la prise en compte des impacts. Les décisions possibles sont l'acceptation pour revue manuelle ou le rejet. La transition est atomique, owner-scoped et refusée si le brouillon a expiré, si son digest ne correspond plus ou s'il a déjà été examiné. Chaque décision est auditée.

`approved-for-manual-review` signifie uniquement que le dossier a été examiné pour une éventuelle intervention manuelle hors ProxUI. Ce statut ne vaut pas approbation d'une opération Proxmox, ne débloque aucune fonction d'exécution et ne donne aucun ordre à SWAG, DNS, ACME ou à un agent. `executionAvailable` reste toujours `false`.

### Export du dossier de revue manuelle

L'interface peut copier un dossier Markdown contenant le digest du plan, l'identifiant exact de la sonde SWAG source et l'empreinte SHA-256 de l'observation revue, ainsi que la proposition explicite, les préconditions, les impacts et le retour arrière. Si les métadonnées de revue ne sont plus disponibles côté interface, l'export l'indique explicitement au lieu de fabriquer une valeur. Les valeurs sont normalisées pour éviter qu'un champ injecté ne crée de nouvelles lignes ou sections. Le document rappelle l'absence d'exécution et n'inclut ni commande, ni secret, ni action automatique.

### Fraîcheur de l'acceptation pour planification

L'acceptation d'une prévisualisation est valable 24 heures au maximum pour créer un brouillon de correction. Une acceptation future, absente ou plus ancienne est refusée : l'administrateur doit actualiser les observations, régénérer la prévisualisation et examiner de nouveau le constat. Cette limite ne remplace pas la vérification des préconditions et ne rend jamais le brouillon exécutable. La création du brouillon exige également une observation SWAG enregistrée, âgée de cinq minutes au plus et pas plus récente que la décision : si une nouvelle observation SWAG est arrivée après la revue, celle-ci est invalidée et une nouvelle revue est nécessaire. Le contrôle est répété au moment de l'approbation du brouillon pour revue manuelle : une observation plus récente intervenue entre la création et la décision invalide également le dossier.
