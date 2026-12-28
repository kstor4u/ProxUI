# Wi-Fi, portail captif et VPN — périmètre V0.5

## Décision de sécurité

La V0.5 livre la conception et les diagnostics en lecture seule. Elle n'active aucune modification réseau de l'hôte ProxUI. L'interface principale, le backend et l'agent HIS ne doivent jamais devenir un proxy shell ou un proxy D-Bus général.

La conception détaillée et ses contraintes d'architecture sont maintenues dans [HOST_NETWORK_DESIGN.md](HOST_NETWORK_DESIGN.md). La validation de l'agent de diagnostic sur VM jetable est définie dans [HOST_NETWORK_VM_VALIDATION.md](HOST_NETWORK_VM_VALIDATION.md).

## Matrice fonctionnelle

| Domaine | V0.5 | Non livré / gate |
| --- | --- | --- |
| État réseau hôte | Lecture NetworkManager, interfaces, adresses et connectivité | Aucun changement de profil, d'adresse ou de route |
| Wi-Fi | Détection des interfaces ; code de scan ponctuel en lecture seule (SSID, BSSID, puissance, fréquence, sécurité), protégé par cooldown et désactivé par défaut | Activation du scan après validation VM et autorisation explicite ; ajout de profil, connexion/déconnexion et stockage de secrets non implémentés |
| Portail captif | Détection NetworkManager et consigne d'assistance localisée FR/EN dans l'interface lorsque l'état `portal` est signalé | Aucun contournement, aucune acceptation automatique ; navigateur isolé non implémenté |
| WireGuard | État VPN agrégé en lecture seule ; prévalidation d'un profil sans secret ; import local d'un fichier client `.conf` dont `PrivateKey` et `PresharedKey` restent dans le navigateur | Création/activation de tunnel hôte, routage et kill switch non implémentés ; aucun secret importé n'est transmis à l'API |
| OpenVPN | Option documentée pour une étude ultérieure | Pas un prérequis V0.5, aucun moteur ni import de profil |
| Réseau Proxmox | Inventaire par nœud des interfaces et bridges ; configuration réseau de l'invité dans le workflow admin existant | Aucun changement de bridge ou de réseau hôte depuis la vue Infrastructure |
| Stockages Proxmox | Inventaire capacité/type/contenu par nœud | Aucune création/suppression/activation/modification de storage |

## Conditions avant toute fonction d'écriture

1. Agent local séparé, compte système non privilégié et interface typée à routes fixes.
2. Permissions D-Bus/Polkit exactes documentées et validées pour chaque version supportée.
3. Transaction réseau avec profil candidat, échéance de rollback, confirmation depuis une nouvelle connexion et récupération après crash/redémarrage.
4. Retour automatique à l'état antérieur si la confirmation n'arrive pas ; procédure de récupération locale si le rollback échoue.
5. Tests unitaires simulés, tests d'intégration sur VM Linux jetable, vérification que le réseau n'a pas changé en dehors du scénario demandé.
6. Revue de sécurité indépendante et GO humain explicite avant activation.
7. Pour le portail captif interactif : navigateur jetable isolé, egress strict, isolation des plages de gestion Proxmox, de l'API, de MongoDB et de l'agent ; si cette isolation ne peut pas être démontrée, conserver la détection seule.

## État

La V0.5 livre le diagnostic réseau en lecture seule, l'aide utilisateur FR/EN pour les portails captifs signalés par NetworkManager et le code du scan Wi-Fi ponctuel. Cette aide ne lance pas de navigateur isolé, ne réalise aucune authentification et ne contourne pas le portail. Le scan reste désactivé par défaut dans l'agent systemd. L'import WireGuard disponible dans l'interface ne fait qu'extraire localement les champs publics nécessaires à la prévalidation des routes ; les clés privée et prépartagée sont exclues de l'objet envoyé au backend. Son activation attend la validation sur VM jetable et une autorisation explicite de l'opérateur. Lorsqu'il est activé, il est limité côté agent à un appel par interface toutes les 30 secondes et côté API à cinq appels par minute et par client. Aucun profil, secret, connexion, route ou configuration VPN n'est modifié ou renvoyé. Le runbook de validation VM reste à exécuter par un opérateur ayant accès à un environnement jetable.
