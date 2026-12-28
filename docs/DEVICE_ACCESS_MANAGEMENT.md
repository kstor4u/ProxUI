# Gestion des appareils WireGuard et des clés SSH

## WireGuard

Lorsque le CT WireGuard et ProxUI sont activés, l'installateur déploie une API de gestion dédiée dans le CT VPN.

- Écoute sur le réseau privé du CT, port TCP 8765 ; pare-feu local autorisant uniquement l'adresse du CT ProxUI.
- TLS avec certificat propre au CT, dont l'autorité est épinglée dans le conteneur backend ProxUI.
- Authentification HMAC-SHA256, horodatage court et nonce anti-rejeu ; le secret n'est jamais envoyé dans les en-têtes.
- Actions strictement définies : lister, créer, exporter la configuration et révoquer un pair. Aucune commande ni aucun chemin n'est fourni par le client.
- Noms de pairs limités à 32 caractères alphanumériques, tiret et souligné ; profils limités à `lan`, `backup`, `internet` et `tor`.
- Les opérations utilisent le CLI WireGuard existant du CT. Les fichiers de configuration clients restent protégés sur le CT.
- La configuration exportée contient la clé privée du client : elle est renvoyée à l'administrateur, marquée `no-store`, et n'est pas enregistrée dans MongoDB ni dans les journaux ProxUI. L'administrateur doit la télécharger et la conserver uniquement sur l'appareil concerné.

L'accès à l'API est limité à l'IP privée de ProxUI. Aucun port WireGuard de gestion n'est publié sur Internet.

## Clés SSH

L'installateur déploie un service privé sur l'hôte Proxmox, lié à l'adresse de la passerelle du bridge privé, port TCP 8766.

- Il ne gère que le compte `ADMIN_USER` non-root de l'hôte Proxmox ; il ne modifie pas les clés de `root`, des VM ou des autres CT.
- TLS, certificat épinglé par ProxUI, HMAC-SHA256, fenêtre temporelle de 30 secondes et protection anti-rejeu.
- Le pare-feu de l'hôte n'autorise que le CT ProxUI sur le bridge privé.
- Le backend n'accepte et ne transmet que des clés publiques OpenSSH sans options `authorized_keys`. Les types Ed25519, RSA et ECDSA pris en charge sont validés par `ssh-keygen`.
- Chaque appareil possède un identifiant et une empreinte. Les clés gérées sont marquées dans `authorized_keys` ; la révocation retire uniquement la ligne correspondante et préserve les clés manuelles.
- La clé privée SSH ne quitte jamais le client et n'est jamais générée ni stockée par ProxUI.
- Les ajouts et révocations sont audités sans enregistrer le contenu de la clé.

Dans l'interface, l'administrateur génère une clé Ed25519 dans son client SSH (par exemple Termius), puis colle uniquement la ligne du fichier `.pub`. La connexion SSH doit de préférence passer par WireGuard ; aucun accès SSH Internet n'est créé par cette fonction.

## Certificats et secrets

Les certificats des gestionnaires privés sont regroupés dans `deployment/secrets/manager-ca.pem`, monté en lecture seule dans le backend. Le chemin est fourni à Node via `NODE_EXTRA_CA_CERTS`. Les secrets HMAC restent dans les fichiers d'environnement root-only sur les systèmes concernés et dans le `.env` backend mode 0600.

Les routes ProxUI sont réservées aux administrateurs, protégées par CSRF et limitées en fréquence. Les actions de création, export de configuration WireGuard et révocation sont journalisées.

## Limites fonctionnelles

La gestion SSH actuelle cible exclusivement le compte administrateur non-root de l'hôte Proxmox. La gestion des clés sur les VM et CT individuels nécessite des agents et des politiques d'autorisation propres à ces invités ; elle n'est pas implicitement activée.
