export type HisStatusHistoryObservation = {
  jobId: string
  serviceId: string
  guestId: number
  state: string
  observedAt: string
  components: Array<{ name: string; state: string }>
}

export type HisStatusTransition = {
  id: string
  serviceId: string
  guestId: number
  fromState: string
  toState: string
  observedAt: string
  componentChanges: Array<{ name: string; fromState: string; toState: string }>
}

export function buildHisStatusTransitions(
  observations: HisStatusHistoryObservation[],
): HisStatusTransition[] {
  const groups = new Map<string, HisStatusHistoryObservation[]>()
  for (const observation of observations) {
    const key = `${observation.serviceId}:${observation.guestId}`
    const group = groups.get(key) ?? []
    group.push(observation)
    groups.set(key, group)
  }

  const transitions: HisStatusTransition[] = []
  for (const group of groups.values()) {
    const ordered = [...group].sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt))
    for (let index = 1; index < ordered.length; index += 1) {
      const previous = ordered[index - 1]
      const current = ordered[index]
      const previousComponents = new Map(previous.components.map((component) => [component.name, component.state]))
      const componentChanges = current.components.flatMap((component) => {
        const fromState = previousComponents.get(component.name)
        return fromState !== undefined && fromState !== component.state
          ? [{ name: component.name, fromState, toState: component.state }]
          : []
      })
      if (previous.state === current.state && componentChanges.length === 0) continue
      transitions.push({
        id: `${current.jobId}:${previous.state}:${current.state}`,
        serviceId: current.serviceId,
        guestId: current.guestId,
        fromState: previous.state,
        toState: current.state,
        observedAt: current.observedAt,
        componentChanges,
      })
    }
  }
  return transitions
    .sort((a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt))
    .slice(0, 30)
}
