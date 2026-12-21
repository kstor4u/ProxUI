# Protocole de l’agent HIS

**Statut : architecture cible. Seules les sondes de statut en lecture seule sont implémentées (agent mTLS dans le dépôt HIS, client et routes dans ProxUI) ; aucune opération de modification n’existe et rien n’est installé en production.**  
Ce document fixe les contraintes de sécurité avant toute exécution de HIS depuis ProxUI. Il ne constitue pas une autorisation d’exécuter des commandes sur l’hôte Proxmox.

## 1. Architecture et frontière de confiance

- ProxUI reste dans son CT LXC dédié (CT 114), non privilégié.
- L’agent s’exécute sur chaque hôte Proxmox qui doit piloter HIS. Il ne doit pas être installé dans le CT ProxUI.
- ProxUI communique avec l’agent sur un port dédié, accessible uniquement depuis l’adresse IP du CT ProxUI sur le réseau privé.
- Le pare-feu Proxmox et, si nécessaire, le pare-feu réseau autorisent uniquement cette source. Aucun port d’agent n’est publié sur Internet.
- L’agent ne donne jamais accès à un shell, à SSH générique, à l’API Proxmox arbitraire, au socket Docker de l’hôte ou à un terminal.
- L’API Proxmox existante reste distincte : elle sert à l’inventaire et aux opérations VM/CT déjà autorisées. L’agent HIS sert uniquement aux fonctions HIS explicitement enregistrées.

Le compromis de sécurité est volontaire : une compromission du backend ProxUI ne doit pas se transformer en exécution de commandes arbitraires root sur l’hyperviseur.

## 2. Transport et authentification

### Choix recommandé : mTLS

- HTTPS avec TLS mutuel : certificat serveur de l’agent et certificat client dédié à ProxUI.
- Vérification stricte de la chaîne, du nom/SAN et de la période de validité.
- Clé privée de l’agent lisible uniquement par le compte système de l’agent ; clé cliente conservée comme secret côté backend ProxUI, jamais envoyée au navigateur.
- Rotation et révocation documentées. En cas de doute, révoquer le certificat client et désactiver le service agent.
- Le pare-feu par IP est une seconde barrière, pas un substitut à l’authentification.

Un mode HMAC n’est pas prévu pour la première version : il augmente le risque d’erreur de canonicalisation et de gestion des nonces. Il ne pourra être considéré qu’en alternative documentée, avec signature de la requête exacte, fenêtre temporelle courte et stockage anti-rejeu.

## 3. Contrat de requête

Toute requête d’action est un objet JSON versionné et strict. Exemple conceptuel :

```json
{
  "protocolVersion": 1,
  "requestId": "UUID",
  "issuedAt": "2026-12-21T00:00:00Z",
  "serviceId": "swag",
  "operation": "reconfigure",
  "mode": "run",
  "parameters": {},
  "confirmDestructive": false
}
```

Règles :

- Refuser les propriétés inconnues, les types incorrects, les chaînes trop longues et les corps dépassant une taille maximale définie.
- `requestId` est un UUID et sert de clé d’idempotence.
- `issuedAt` doit être dans une fenêtre courte (proposition : 60 secondes).
- Le couple `requestId` / empreinte du corps est conservé : même identifiant et même corps = retourner le job existant ; même identifiant avec corps différent = rejet.
- Une requête expirée, déjà consommée sous un autre identifiant, ou rejouée est rejetée.
- `serviceId`, `operation`, `mode` et les paramètres sont validés par listes fermées côté ProxUI **et** côté agent. La validation backend ne remplace jamais celle de l’agent.
- `parameters` ne doit pas accepter de commande, chemin, nom de fonction, argument shell ou fragment de script arbitraire.
- Les opérations destructrices (`remove`, `cleanup`, et toute action équivalente identifiée à l’audit) exigent une confirmation explicite, liée à la requête et vérifiée côté agent.

## 4. Registre fermé des opérations

L’agent maintient un registre compilé/configuré de couples autorisés `serviceId + operation`. Il ne construit jamais le nom d’une fonction depuis une donnée reçue.

Exemple de principe (pseudo-code, non exécutable) :

```text
("swag", "status")       -> wrapper_swag_status
("swag", "reconfigure") -> wrapper_swag_reconfigure
("proxui", "status")    -> wrapper_proxui_status
```

Les noms ci-dessus sont illustratifs : le mapping réel doit être vérifié dans les fonctions HIS avant activation.

- Aucun `bash -c`, `eval`, `source` d’un fichier fourni par le client, `exec` d’une chaîne, interpolation shell de paramètres ou exécution d’un chemin transmis.
- **Point d’audit HIS :** le lanceur actuel `install.sh --run <fonction> [arguments...]` charge les modules puis invoque directement la fonction nommée dans les arguments. Il s’agit d’une interface d’administration locale puissante, pas d’une API distante sûre. L’agent ne doit jamais transmettre une valeur distante à cette position, ni exposer ce mécanisme tel quel. Il devra appeler uniquement des wrappers locaux codés en dur, chacun appelant explicitement une fonction HIS auditée avec des arguments validés.
- Les wrappers appellent des fonctions HIS prédéfinies après chargement d’une configuration locale maîtrisée par l’administrateur.
- Le binaire/script HIS et sa version doivent être identifiés ; une mise à jour du dépôt ne doit pas changer silencieusement les opérations autorisées.
- Chaque wrapper déclare son niveau de risque, ses préconditions, ses effets de bord, son timeout, et si un redémarrage ou une confirmation est requis.
- Les opérations non auditées restent absentes du registre. Pas d’opération générique `update` tant qu’un vrai mécanisme de mise à jour par service n’a pas été prouvé.
- Les applis web dynamiques et les applications Docker imbriquées nécessitent des contrats de paramètres dédiés ; elles ne doivent pas être pilotées par un champ texte libre.

## 5. Exécution et privilèges

HIS nécessite des privilèges élevés pour gérer l’hôte et les invités. L’agent est donc une frontière privilégiée :

- Service systemd dédié, durci autant que possible : système de fichiers en lecture seule hors répertoires nécessaires, protections kernel, limites CPU/mémoire, umask restrictive, répertoire de travail fixe.
- Aucun interpréteur ou outil supplémentaire accessible à distance.
- Les wrappers doivent être audités ligne par ligne avant mise en production.
- Si une séparation non-root est possible, les opérations privilégiées passent par des commandes sudoers individuelles, sans autoriser `sudo bash`, `sudo env`, `sudo sh` ou un interpréteur générique.
- Si le fonctionnement exige un agent root, ce risque doit être explicitement accepté ; l’agent reste isolé, minimal, non exposé publiquement et limité au registre.
- Verrou global pour empêcher deux opérations HIS incompatibles en parallèle.
- Timeout par opération, arrêt propre et état d’échec explicite. Une opération non interruptible ne doit pas être tuée brutalement sans stratégie de reprise.
- Pas de mise à jour automatique de HIS déclenchée par une requête distante.

## 6. Jobs, audit et journaux

Les opérations longues sont asynchrones. Le client reçoit un identifiant de job, puis interroge son état.

États autorisés :

- `queued`
- `running`
- `succeeded`
- `failed`
- `cancelled` (uniquement si une annulation sûre est implémentée)

Chaque job conserve au minimum :

- identifiant de job et `requestId` ;
- acteur ProxUI authentifié et hôte cible ;
- service, opération, mode et paramètres validés (sans secret) ;
- horodatages de création, démarrage et fin ;
- code de sortie et résumé expurgé ;
- empreinte/version du code HIS utilisé.

Les journaux ne doivent jamais contenir mots de passe, tokens, clés privées, fichiers .env, secrets de configuration, en-têtes d’authentification ou corps complets contenant des secrets. Prévoir une liste de masquage et des tests avec secrets canaris.

Les événements d’audit sont append-only autant que possible. La rétention et la rotation sont configurées ; les permissions empêchent l’utilisateur ProxUI de modifier les traces de l’agent.

## 7. API minimale envisagée

- `GET /v1/health` : disponibilité de l’agent, sans information sensible.
- `GET /v1/capabilities` : liste des opérations effectivement activées, version protocole et version HIS.
- `POST /v1/jobs` : valide et met en file une opération autorisée.
- `GET /v1/jobs/{jobId}` : état et résumé expurgé.
- `GET /v1/jobs/{jobId}/logs` : logs expurgés, avec pagination et limite de taille.

Pas d’endpoint shell, fichier, téléchargement arbitraire, terminal, proxy HTTP générique ou exécution de script. Les endpoints d’écriture doivent être protégés par mTLS et contrôle de rôle côté ProxUI.

## 8. Déploiement et cycle de validation

Avant d’activer une seule opération :

1. Finaliser l’inventaire des fonctions HIS et de leurs effets réels.
2. Construire le registre de wrappers uniquement à partir de fonctions auditées.
3. Écrire des tests unitaires pour chaque validation et chaque refus (paramètre inconnu, service inconnu, opération inconnue, rejeu, expiration, confirmation manquante, double job).
4. Tester sur une VM/CT Proxmox de laboratoire sans données importantes.
5. Tester les scénarios d’interruption, de redémarrage agent, de perte réseau et de logs contenant des secrets.
6. Faire une revue de sécurité du service systemd, des certificats, des ACL et du pare-feu.
7. Activer d’abord les opérations strictement en lecture seule.
8. Activer les opérations de modification une par une ; les suppressions restent désactivées tant qu’une confirmation renforcée et une procédure de sauvegarde/restauration n’ont pas été validées.

## 9. État actuel

À la date de mise à jour (21 décembre 2026) :

- L’agent mTLS (`agent/` du dépôt `kstor4u/HIS`) et le client ProxUI (`backend/src/services/his/client.ts`) existent. Une seule opération est acceptée : `status`, en lecture seule, pour 13 services via des sondes à commande fixe.
- ProxUI : `POST /api/his/services/:serviceId/status` (administrateur uniquement, audité) crée un job ; `GET /api/his/jobs/:jobId` en lit le résultat. Une sonde déjà en file ou en cours pour le même service est réutilisée plutôt que dupliquée, et toute réponse de l’agent dont l’identité ne correspond pas à la demande est rejetée.
- Le client est autorisé par son CN **et** par le SAN URI `urn:proxui:instance:<CN>` émis par `agent/certificates/issue.sh`.
- Aucune opération d’installation, de configuration ou de suppression n’est exposée : le catalogue reste descriptif pour celles-ci.
- Aucun déploiement réel n’a été réalisé sur un serveur Proxmox ; le plan de validation préproduction est dans le dépôt HIS (`docs/HIS_AGENT_PREPROD_VALIDATION.md`).
- Non encore automatisé dans HIS : règle de pare-feu CT 114 → hôte:9443 et dépôt des certificats clients dans `/opt/proxui/secrets/his-agent` avec le propriétaire attendu par le backend.
- Les identifiants d’invités des sondes sont fixés dans l’agent (valeurs par défaut de HIS) ; une installation qui les modifie devra adapter l’agent.
