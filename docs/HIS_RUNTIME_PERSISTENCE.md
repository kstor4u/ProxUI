# Persistance du registre runtime HIS (V0.3)

Le modèle MongoDB `HisRuntimeRecord` conserve une entrée validée par le contrat runtime. L'unicité de `instanceId` est définie dans le périmètre d'un serveur Proxmox (`serverId + instanceId`) ; elle n'est pas globale à tous les serveurs d'un utilisateur.

La frontière de persistance exige l'identité de l'utilisateur, l'identité du serveur et une entrée dont `guest.serverId` correspond exactement au serveur cible. Le serveur doit appartenir à l'utilisateur via `ServerConnection`. Les lectures sont toujours filtrées par `ownerId`. Les documents invalides rencontrés à la lecture sont ignorés, jamais transformés en états plausibles.

Le service est interne. Aucun endpoint d'ingestion n'est exposé : l'authentification de l'agent et le contrat de découverte doivent être définis avant toute écriture distante. Aucun endpoint public ne permet de soumettre arbitrairement un état `healthy` ou une version.

Cette étape ne modifie pas les sondes agent, les commandes HIS, ni `executionAvailable: false`.
