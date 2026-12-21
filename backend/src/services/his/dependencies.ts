import { hisServices } from './catalog.js'

export type DependencyKind =
  | 'required'
  | 'conditional'
  | 'integration'
  | 'host-prerequisite'
  | 'deployment-order'

export interface DependencyEvidence {
  file: string
  symbol?: string
  detail: string
}

export interface ServiceDependency {
  from: string
  to: string
  kind: DependencyKind
  condition?: 'maps-auth-authelia' | 'wireguard-dns-enabled'
  evidence: DependencyEvidence[]
}

export interface HisPlanOptions {
  mapsAuth?: 'none' | 'basic' | 'authelia' | 'auto'
  authEnabled?: boolean
  dnsEnabled?: boolean
  dnsForWireguard?: boolean
}

export interface HisDependencyPlan {
  requested: string[]
  services: string[]
  addedRequired: string[]
  integrations: Array<{ service: string; requires: string; kind: 'integration' }>
  hostPrerequisites: string[]
  deploymentOrder: string[]
}

export class HisDependencyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'HisDependencyError'
  }
}

// "from" is the consumer and "to" is its prerequisite, except for
// deployment-order edges where from must be deployed before to.
export const hisDependencies: ServiceDependency[] = [
  {
    from: 'proxui', to: 'swag', kind: 'required',
    evidence: [{ file: 'installer/ct/95-proxui.sh', symbol: 'create_proxui_ct', detail: 'Le parcours ProxUI refuse de continuer si SWAG est désactivé.' }],
  },
  {
    from: 'arr', to: 'docker', kind: 'required',
    evidence: [{ file: 'installer/vm/30-docker.sh', detail: 'ARR est déployé dans la VM Docker et vérifie que celle-ci est active.' }],
  },
  {
    from: 'crowdsec', to: 'swag', kind: 'required',
    evidence: [{ file: 'installer/ct/60-crowdsec.sh', symbol: 'configure_crowdsec', detail: 'CrowdSec est installé dans l’environnement SWAG.' }],
  },
  {
    from: 'portal', to: 'swag', kind: 'required',
    evidence: [{ file: 'installer/ct/50-portal.sh', symbol: 'portal_apply', detail: 'Le portail écrit ses fichiers dans le CT SWAG.' }],
  },
  {
    from: 'maps', to: 'auth', kind: 'conditional', condition: 'maps-auth-authelia',
    evidence: [{ file: 'installer/ct/63-authelia.sh', detail: 'Maps utilise Authelia lorsque MAPS_AUTH=authelia, ou auto avec AUTH activé.' }],
  },
  {
    from: 'wireguard', to: 'dns', kind: 'conditional', condition: 'wireguard-dns-enabled',
    evidence: [{ file: 'installer/ct/40-wireguard.sh', detail: 'L’adresse DNS AdGuard est injectée lorsque DNS et DNS_FOR_WG sont activés.' }],
  },
  {
    from: 'mail', to: 'swag', kind: 'integration',
    evidence: [{ file: 'installer/ct/70-mail.sh', detail: 'Mail peut synchroniser les certificats SWAG lorsqu’ils sont disponibles ; aucune garde générale ne rend SWAG obligatoire.' }],
  },
  {
    from: 'swag', to: 'docker', kind: 'integration',
    evidence: [{ file: 'installer/ct/20-swag.sh', detail: 'SWAG peut publier des applications Docker selon les options et sous-domaines configurés.' }],
  },
  {
    from: 'files', to: 'docker', kind: 'deployment-order',
    evidence: [{ file: 'installer/main.sh', detail: 'L’orchestration exécute Files avant Docker.' }],
  },
  {
    from: 'docker', to: 'swag', kind: 'deployment-order',
    evidence: [{ file: 'installer/main.sh', detail: 'L’orchestration exécute Docker avant SWAG.' }],
  },
  {
    from: 'swag', to: 'wireguard', kind: 'deployment-order',
    evidence: [{ file: 'installer/main.sh', detail: 'L’orchestration exécute SWAG avant WireGuard.' }],
  },
  {
    from: 'wireguard', to: 'dns', kind: 'deployment-order',
    evidence: [{ file: 'installer/main.sh', detail: 'L’orchestration configure WireGuard avant DNS, même lorsque DNS est utilisé par WireGuard.' }],
  },
  {
    from: 'wireguard', to: 'node', kind: 'deployment-order',
    evidence: [{ file: 'installer/main.sh', detail: 'L’orchestration exécute WireGuard avant Node.' }],
  },
  {
    from: 'node', to: 'auth', kind: 'deployment-order',
    evidence: [{ file: 'installer/main.sh', detail: 'L’orchestration exécute Node avant Authelia.' }],
  },
  {
    from: 'auth', to: 'maps', kind: 'deployment-order',
    evidence: [{ file: 'installer/main.sh', detail: 'L’orchestration exécute Authelia avant Maps.' }],
  },
  {
    from: 'maps', to: 'webapps', kind: 'deployment-order',
    evidence: [{ file: 'installer/main.sh', detail: 'L’orchestration exécute Maps avant les webapps.' }],
  },
  {
    from: 'webapps', to: 'mail', kind: 'deployment-order',
    evidence: [{ file: 'installer/main.sh', detail: 'L’orchestration exécute les webapps avant Mail.' }],
  },
  {
    from: 'mail', to: 'dns', kind: 'deployment-order',
    evidence: [{ file: 'installer/main.sh', detail: 'L’orchestration exécute Mail avant DNS.' }],
  },
  {
    from: 'dns', to: 'monitor', kind: 'deployment-order',
    evidence: [{ file: 'installer/main.sh', detail: 'L’orchestration exécute DNS avant Monitor.' }],
  },
  {
    from: 'monitor', to: 'proxui', kind: 'deployment-order',
    evidence: [{ file: 'installer/main.sh', detail: 'L’orchestration exécute Monitor avant ProxUI.' }],
  },
  {
    from: 'proxui', to: 'ai', kind: 'deployment-order',
    evidence: [{ file: 'installer/main.sh', detail: 'L’orchestration exécute ProxUI avant AI.' }],
  },
  {
    from: 'ai', to: 'crowdsec', kind: 'deployment-order',
    evidence: [{ file: 'installer/main.sh', detail: 'L’orchestration exécute AI avant CrowdSec.' }],
  },
  {
    from: 'crowdsec', to: 'arr', kind: 'deployment-order',
    evidence: [{ file: 'installer/main.sh', detail: 'L’orchestration exécute CrowdSec avant ARR.' }],
  },
  {
    from: 'arr', to: 'xmrig', kind: 'deployment-order',
    evidence: [{ file: 'installer/main.sh', detail: 'L’orchestration exécute ARR avant XMRig.' }],
  },
]

const serviceIds = new Set(hisServices.map((service) => service.id))
const hostResources = new Set(['host:proxmox-network-storage'])

export function validateHisDependencies(edges: ServiceDependency[] = hisDependencies): void {
  for (const edge of edges) {
    if (!serviceIds.has(edge.from)) throw new HisDependencyError(`Service source inconnu : ${edge.from}`)
    if (!serviceIds.has(edge.to) && !hostResources.has(edge.to)) {
      throw new HisDependencyError(`Cible de dépendance inconnue : ${edge.to}`)
    }
    if (edge.kind === 'conditional' && !edge.condition) {
      throw new HisDependencyError(`Condition absente : ${edge.from} -> ${edge.to}`)
    }
    if (edge.kind !== 'conditional' && edge.condition) {
      throw new HisDependencyError(`Condition inattendue : ${edge.from} -> ${edge.to}`)
    }
    if (edge.evidence.length === 0 || edge.evidence.some((item) => !item.file || !item.detail)) {
      throw new HisDependencyError(`Preuve manquante : ${edge.from} -> ${edge.to}`)
    }
  }

  for (const kind of ['required', 'deployment-order'] as const) {
    const graph = new Map<string, string[]>()
    for (const edge of edges.filter((item) => item.kind === kind)) {
      const from = kind === 'required' ? edge.to : edge.from
      const to = kind === 'required' ? edge.from : edge.to
      graph.set(from, [...(graph.get(from) ?? []), to])
    }
    const visiting = new Set<string>()
    const visited = new Set<string>()
    const visit = (node: string): void => {
      if (visiting.has(node)) throw new HisDependencyError(`Cycle ${kind} détecté autour de ${node}`)
      if (visited.has(node)) return
      visiting.add(node)
      for (const next of graph.get(node) ?? []) visit(next)
      visiting.delete(node)
      visited.add(node)
    }
    for (const node of graph.keys()) visit(node)
  }
}

function isConditionalActive(edge: ServiceDependency, options: HisPlanOptions): boolean {
  if (edge.condition === 'maps-auth-authelia') {
    return options.mapsAuth === 'authelia'
      || (options.mapsAuth === 'auto' && options.authEnabled === true)
  }
  if (edge.condition === 'wireguard-dns-enabled') {
    return options.dnsEnabled === true && options.dnsForWireguard === true
  }
  return false
}

export function buildHisDependencyPlan(
  selected: string[],
  options: HisPlanOptions = {},
  edges: ServiceDependency[] = hisDependencies,
): HisDependencyPlan {
  validateHisDependencies(edges)
  const requested = [...new Set(selected)]
  for (const id of requested) {
    if (!serviceIds.has(id)) throw new HisDependencyError(`Service sélectionné inconnu : ${id}`)
  }

  const included = new Set(requested)
  const requiredEdges = edges.filter((edge) =>
    edge.kind === 'required'
    || (edge.kind === 'conditional' && isConditionalActive(edge, options)),
  )

  let changed = true
  while (changed) {
    changed = false
    for (const edge of requiredEdges) {
      if (included.has(edge.from) && !included.has(edge.to)) {
        included.add(edge.to)
        changed = true
      }
    }
  }

  // Conditional cycles are rejected only when the active plan reaches them.
  // They do not override the installer's observed deployment order.
  const activeDependencyGraph = new Map<string, string[]>()
  for (const edge of requiredEdges.filter((item) => included.has(item.from) && included.has(item.to))) {
    activeDependencyGraph.set(edge.to, [...(activeDependencyGraph.get(edge.to) ?? []), edge.from])
  }
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const visitDependency = (node: string): void => {
    if (visiting.has(node)) throw new HisDependencyError(`Cycle de dépendances actives détecté autour de ${node}`)
    if (visited.has(node)) return
    visiting.add(node)
    for (const next of activeDependencyGraph.get(node) ?? []) visitDependency(next)
    visiting.delete(node)
    visited.add(node)
  }
  for (const node of activeDependencyGraph.keys()) visitDependency(node)

  const activeServices = [...included]
  const orderEdges = [
    ...requiredEdges
      .filter((edge) => edge.kind === 'required' && included.has(edge.from) && included.has(edge.to))
      .map((edge) => ({ from: edge.to, to: edge.from })),
    ...edges
      .filter((edge) => edge.kind === 'deployment-order' && included.has(edge.from) && included.has(edge.to))
      .map((edge) => ({ from: edge.from, to: edge.to })),
  ]
  const outgoing = new Map<string, string[]>(activeServices.map((id): [string, string[]] => [id, []]))
  const indegree = new Map<string, number>(activeServices.map((id): [string, number] => [id, 0]))
  for (const edge of orderEdges) {
    outgoing.get(edge.from)!.push(edge.to)
    indegree.set(edge.to, indegree.get(edge.to)! + 1)
  }

  const ready = activeServices.filter((id) => indegree.get(id) === 0)
  const deploymentOrder: string[] = []
  while (ready.length) {
    const current = ready.shift()!
    deploymentOrder.push(current)
    for (const next of outgoing.get(current) ?? []) {
      indegree.set(next, indegree.get(next)! - 1)
      if (indegree.get(next) === 0) ready.push(next)
    }
  }
  if (deploymentOrder.length !== activeServices.length) {
    throw new HisDependencyError('Cycle deployment-order détecté dans le plan actif')
  }

  const integrations = edges
    .filter((edge) => edge.kind === 'integration' && included.has(edge.from) && included.has(edge.to))
    .map((edge) => ({ service: edge.from, requires: edge.to, kind: 'integration' as const }))

  const hostPrerequisites = edges
    .filter((edge) => edge.kind === 'host-prerequisite' && included.has(edge.from))
    .map((edge) => edge.to)

  return {
    requested,
    services: deploymentOrder,
    addedRequired: deploymentOrder.filter((id) => !requested.includes(id)),
    integrations,
    hostPrerequisites: [...new Set(hostPrerequisites)],
    deploymentOrder,
  }
}

validateHisDependencies()
