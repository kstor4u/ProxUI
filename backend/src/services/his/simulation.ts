import { hisServices } from './catalog.js'
import { buildHisDependencyPlan, type HisPlanOptions } from './dependencies.js'

export interface HisInstallSimulation {
  mode: 'simulation-only'
  requested: string[]
  deploymentOrder: string[]
  automaticallyAdded: Array<{ id: string; name: string; reason: 'required-dependency' }>
  integrations: Array<{ service: string; requires: string; explanation: string }>
  embeddedServices: Array<{ id: string; name: string; guestId: number }>
  reviewRequired: Array<{ id: string; name: string; risk: string }>
  executionAvailable: false
}

/**
 * Produces an explanatory, side-effect-free preview. It never queues jobs,
 * contacts an agent, changes desired state, or invokes the installer.
 */
export function simulateHisInstallSelection(
  selected: string[],
  options: HisPlanOptions = {},
): HisInstallSimulation {
  const plan = buildHisDependencyPlan(selected, options)
  const byId = new Map(hisServices.map((service) => [service.id, service]))

  return {
    mode: 'simulation-only',
    requested: plan.requested,
    deploymentOrder: plan.deploymentOrder,
    automaticallyAdded: plan.addedRequired.map((id) => {
      const service = byId.get(id)!
      return { id, name: service.name, reason: 'required-dependency' as const }
    }),
    integrations: plan.integrations.map((integration) => ({
      ...integration,
      explanation: integration.service === 'mail'
        ? 'Intégration de certificats facultative ; SWAG ne devient pas un prérequis.'
        : 'Intégration détectée ; elle ne sélectionne pas automatiquement le service associé.',
    })),
    embeddedServices: plan.deploymentOrder
      .map((id) => byId.get(id)!)
      .filter((service) => service.kind === 'embedded' && service.guestId !== undefined)
      .map((service) => ({ id: service.id, name: service.name, guestId: service.guestId! })),
    reviewRequired: plan.deploymentOrder
      .map((id) => byId.get(id)!)
      .filter((service) => service.risk === 'high' || service.risk === 'destructive')
      .map((service) => ({ id: service.id, name: service.name, risk: service.risk })),
    executionAvailable: false,
  }
}
