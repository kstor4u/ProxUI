# Boucle autonome ProxUI : GitHub, Codex et pilote technique IA

## Rôles

- **Codex** réalise les modifications sur une branche dédiée et ouvre des PR.
- **GitHub Actions** surveille la branche et exécute le CI.
- **Le pilote technique IA** analyse les PR, extraits de diff, états CI et l'issue #3. Il publie une revue en français et peut transmettre une seule tâche sûre à Codex.
- **L'utilisateur** conserve la décision finale : revue humaine et fusion des PR.

Le pilote utilise l'API OpenAI Responses. C'est une exécution API distincte de la conversation ChatGPT en cours : elle ne récupère pas automatiquement son historique ni son contexte privé. Les règles et le contexte utiles au projet sont transmis explicitement par le workflow.

## Déclenchement

`.github/workflows/branch-monitor.yml` surveille la branche `main` toutes les cinq minutes et publie les changements d'état CI.

`.github/workflows/ai-technical-pilot.yml` s'exécute manuellement uniquement (activation volontaire). Il n'appelle l'API que lorsque l'état des PR ouvertes, de l'issue #3 ou du dernier CI de `main` a changé. Il collecte les métadonnées des PR, les fichiers modifiés et des extraits de diff limités, l'issue #3 et le dernier CI. Il publie ensuite un rapport dans l'issue « ProxUI AI technical pilot » et transmet au plus une tâche à Codex si une action sûre est possible.

Le pilote IA est désactivé par défaut et ne s'exécute que sur déclenchement manuel. Il nécessite un secret `OPENAI_API_KEY` et entraîne une consommation facturée séparément par l'API OpenAI. Aucun appel n'est effectué par la planification tant qu'une planification n'est pas explicitement réactivée. La variable de dépôt `PROXOS_PILOT_MODEL` doit contenir un identifiant de modèle API disponible.

## Activation

1. Créer une clé API OpenAI dans le projet API souhaité.
2. Dans GitHub : **Settings → Secrets and variables → Actions → New repository secret**.
3. Ajouter le secret `OPENAI_API_KEY`. Ne jamais le placer dans le code, un fichier commité, un commentaire ou un log.
4. Fusionner la PR qui ajoute ce workflow.
5. Lancer éventuellement « ProxUI AI technical pilot » manuellement dans l'onglet Actions.

Sans `OPENAI_API_KEY`, le workflow s'arrête proprement et n'appelle pas l'API.

## Garde-fous

- Permissions minimales : lecture du code, des PR et des runs CI ; écriture limitée aux commentaires/issues.
- Pas de fusion automatique, pas de push vers `main`, pas d'exécution de commandes proposées par le modèle.
- Le modèle n'a aucun outil d'accès au dépôt : il analyse uniquement les données fournies et rédige un rapport ou une consigne.
- Une seule tâche Codex est transmise par changement d'état.
- Les contenus des PR, issues et diffs sont considérés comme des données non fiables.
- Aucune opération réelle Wi-Fi, VPN, Proxmox ou réseau hôte n'est autorisée.
- Tous les changements restent soumis au CI et à une revue humaine avant fusion.

## Coûts et limites

Le workflow est manuel et l'appel API est ignoré si aucun changement suivi n'est détecté. Chaque appel consomme le quota API du projet OpenAI associé à la clé. Cette exécution API n'est pas littéralement la session ChatGPT actuelle et n'a pas automatiquement accès à ses conversations.
