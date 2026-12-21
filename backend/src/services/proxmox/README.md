# Client API Proxmox

Le client utilise l’API HTTPS native de Proxmox VE et l’en-tête API Token
`PVEAPIToken=user@realm!tokenid=secret`. La validation TLS native de Node.js
reste active ; aucun mode « insecure » n’est proposé. Les redirections HTTP
sont refusées et chaque requête a un délai maximal de 8 secondes.

Les routes Proxmox exigent une session ProxOS. Les connexions et tâches sont
filtrées par propriétaire; les modifications, créations et tests de connexion
exigent en plus le rôle administrateur. Les secrets API sont chiffrés avant
stockage, exclus des lectures Mongoose ordinaires et ne sont jamais renvoyés au
navigateur ni écrits dans les journaux applicatifs.

`GET /api/proxmox/overview` fournit une synthèse multi-serveurs limitée aux
connexions de l’utilisateur. Les requêtes vers les serveurs et nœuds sont
bornées par requête; les erreurs partielles sont signalées sans remplacer les
métriques absentes par des zéros.

L’ajout de serveurs reste limité aux administrateurs et leur accès suit le
propriétaire qui les a enregistrés. Pour les environnements Proxmox, créer un
utilisateur/API Token dédié avec les permissions minimales nécessaires, puis
configurer `PROXMOX_ALLOWED_CIDRS` sur les plages de gestion exactes.
