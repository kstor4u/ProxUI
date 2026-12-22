# Assistant opérateur HIS

## Périmètre

L'assistant opérateur agrège les dernières observations HIS, les métadonnées des certificats et routes SWAG ainsi que les consultations d'archives Proxmox. Il produit des constats et des propositions de vérification ; il ne constitue pas une supervision continue.

## Fraîcheur des observations

- Une observation SWAG est signalée comme ancienne après 5 minutes.
- Les autres sondes de service sont signalées comme anciennes après 15 minutes.
- Une observation ancienne déclenche une recommandation de nouvelle sonde en lecture seule.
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
