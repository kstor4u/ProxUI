import { describe, expect, it } from 'vitest'
import { hostNetworkAvailabilityMessage, hostNetworkConnectivityGuidance, hostNetworkLabel } from './host-network.js'

describe('host network labels', () => {
  it('maps agent and NetworkManager states to French labels', () => {
    expect(hostNetworkAvailabilityMessage('agent-not-configured')).toBe('L’agent hôte est désactivé.')
    expect(hostNetworkLabel('portal')).toBe('Portail captif')
    expect(hostNetworkLabel('wifi')).toBe('Wi-Fi')
  })

  it('keeps unknown values safe and readable', () => {
    expect(hostNetworkAvailabilityMessage('unexpected')).toBe('État réseau hôte indisponible.')
    expect(hostNetworkLabel('future-state')).toBe('future-state')
  })

  it('provides captive portal guidance in French and English only when detected', () => {
    expect(hostNetworkConnectivityGuidance('portal', 'fr')).toContain('NetworkManager signale un portail captif sur l’hôte ProxUI')
    expect(hostNetworkConnectivityGuidance('portal', 'en')).toContain('NetworkManager reports a captive portal on the ProxUI host')
    expect(hostNetworkConnectivityGuidance('full', 'fr')).toBeNull()
    expect(hostNetworkConnectivityGuidance('unknown', 'en')).toBeNull()
  })

})
