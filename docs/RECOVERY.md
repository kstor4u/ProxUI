# Reprise ProxUI / MongoDB / agent

Toute restauration est d'abord répétée sur un environnement jetable. ProxUI ne lance jamais ces commandes.

## Ce qu'il faut sauvegarder

| Élément | Contenu | Remarque |
|---|---|---|
| MongoDB | comptes, serveurs, preuves, plans, audit | les secrets y sont chiffrés |
| Fichier d'environnement du backend | clé de chiffrement, secret de session | sans la clé de chiffrement, les jetons Proxmox restaurés sont inutilisables |
| Certificats du client agent | mTLS ProxUI vers agent | stockage séparé, mode 0600 |
| `/etc/his-agent` (hôte Proxmox) | configuration, certificats, clés publiques | jamais la clé privée de l'autorité |
| `/var/lib/his-agent` | base SQLite des tâches | arrêter l'agent avant copie |

Sauvegarder la base et la clé de chiffrement à des emplacements distincts.

## Sauvegarder MongoDB

```bash
docker compose -f deployment/docker-compose.yml exec -T mongodb mongodump --archive --gzip > proxui-$(date +%F).archive.gz
```

Ajouter les options d'authentification de votre déploiement sans les écrire dans un script versionné.

## Restaurer

1. Arrêter le backend (aucune écriture pendant la restauration).
2. Restaurer le fichier d'environnement d'origine.
3. `docker compose -f deployment/docker-compose.yml exec -T mongodb mongorestore --archive --gzip --drop < proxui-AAAA-MM-JJ.archive.gz`
4. Redémarrer le backend, puis vérifier `GET /api/health/ready` et `GET /api/health/diagnostic`.
5. Vérifier qu'un serveur Proxmox répond : un échec de déchiffrement signale une mauvaise clé.

`--drop` remplace les collections : vérifier la cible avant de l'exécuter.

## Agent

Sa procédure de sauvegarde, restauration et retour arrière est décrite dans
`installer/docs/HIS_AGENT_PREPROD_VALIDATION.md` (sections 13 et 14). Après restauration, les opérations
ambiguës restent en réconciliation : ne jamais les rejouer.

## Après une reprise

Les observations restaurées sont anciennes : elles apparaissent périmées jusqu'à une nouvelle lecture.
Les plans de maintenance expirés doivent être recalculés.
