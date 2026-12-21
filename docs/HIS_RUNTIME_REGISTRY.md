# Contrat du registre runtime HIS (V0.3)

Ce contrat décrit des observations explicites. Il ne constitue ni une source d'identifiants implicites, ni une autorisation d'exécution distante.

## Identité d'une instance

Chaque entrée porte un `serviceId` du catalogue et un `instanceId` stable et unique. L'identité de l'invité est toujours le triplet `serverId + type + id` : un VMID seul n'est pas globalement unique lorsque plusieurs serveurs Proxmox sont enregistrés.

- `standalone` : service directement associé à un invité CT/VM.
- `embedded` : composant hébergé dans une autre instance ; `parentInstanceId` est obligatoire. CrowdSec/Portail restent ainsi rattachés à SWAG, ARR à Docker, sans créer de faux invités.
- Les webapps dynamiques reçoivent un enregistrement explicite lors de leur découverte par HIS. Aucun ID n'est déduit du nom, d'une adresse IP ou d'un ordre d'inventaire.

Les identifiants d'instance dupliqués sont signalés ; le consommateur ne choisit jamais arbitrairement un enregistrement.

## Dimensions d'état indépendantes

| Dimension | Valeurs | Source attendue |
| --- | --- | --- |
| Invité | `running`, `stopped`, `unknown` | Inventaire Proxmox associé au serveur, type et ID exacts |
| Service | `healthy`, `degraded`, `stopped`, `unknown`, `not-installed` | Sonde HIS dédiée au service |
| Version | chaîne explicite ou inconnue | Détection versionnée, jamais déduite de l'image ou du paquet supposé |

Un invité `running` ne rend jamais le service `healthy`. L'absence d'observation donne `unknown`, pas `stopped` ni `not-installed`.

## Fraîcheur et provenance

Chaque dimension porte son propre `observedAt` et `maxAgeSeconds`. Une observation future ou mal datée est `unknown`; une observation au-delà de sa durée de validité est `stale` et sa valeur n'est pas exposée comme état actuel. Une dimension fraîche n'actualise pas les autres.

Chaque entrée identifie sa source (`his-installer` ou `his-agent`) ainsi que ses dates de découverte et de dernière présence. Les consommateurs doivent afficher la fraîcheur et conserver la provenance. Le rapprochement Proxmox ne peut actualiser que la dimension invité, avec la clé exacte `serverId + type + id`. Un VMID identique sur un autre serveur ne correspond pas. Une correspondance positive reste exploitable depuis un inventaire partiel ; une absence dans un inventaire partiel/hors ligne ne produit aucune conclusion. Un état Proxmox inconnu reste `unknown`.

## Limites de cette étape

Le module `backend/src/services/his/runtime.ts` fournit le schéma strict et la résolution pure des observations. Le module `backend/src/services/his/runtime-proxmox.ts` ajoute une transformation pure des observations Proxmox vers la seule dimension invité ; elle ne persiste pas de résultat et n'actualise jamais la santé applicative ni la version. Le stockage persistant et la route HTTP de consultation existent. Chaque lecture de `/api/his/runtime` collecte désormais l’inventaire des seuls serveurs appartenant à l’utilisateur, puis enrichit la réponse à la volée avec les observations Proxmox. Les observations transitoires ne sont pas persistées : un inventaire ultérieur incomplet ou indisponible ne peut donc pas écraser une observation précédente. La route `/api/his/inventory` réutilise le même collecteur. L’interface HIS présente séparément l’état et la fraîcheur des dimensions invité, service et version, ainsi que l’identité et la provenance runtime. Aucune nouvelle sonde agent ni opération de mutation n'est ajoutée. L'intégration à l'agent attendra un protocole de découverte signé/authentifié et des essais préproduction. `executionAvailable` reste `false`.
