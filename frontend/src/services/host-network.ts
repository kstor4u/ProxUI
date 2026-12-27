export interface HostNetworkStatus {
  apiVersion: 1
  available: boolean
  partial: boolean
  reason?: string
  observedAt: string
  networkManager?: { version: string | null; state: string; connectivity: string }
  interfaces: Array<{ name: string; kind: 'ethernet' | 'wifi' | 'other'; state: string; addresses: string[] }>
}

const unavailableMessages: Record<string, string> = {
  'agent-not-configured': 'L’agent hôte est désactivé.',
  'agent-unavailable': 'L’agent hôte ne répond pas.',
  'agent-response-invalid': 'La réponse de l’agent hôte est invalide.',
  'unsupported-platform': 'Cette plateforme hôte n’est pas prise en charge.',
  'network-manager-unavailable': 'NetworkManager est indisponible sur cet hôte.',
}

export function hostNetworkAvailabilityMessage(reason?: string, locale: 'fr' | 'en' = 'fr'): string {
  if (locale === 'en') {
    const messages: Record<string, string> = {
      'agent-not-configured': 'The host agent is disabled.',
      'agent-unavailable': 'The host agent is not responding.',
      'agent-response-invalid': 'The host agent response is invalid.',
      'unsupported-platform': 'This host platform is not supported.',
      'network-manager-unavailable': 'NetworkManager is unavailable on this host.',
    }
    return messages[reason ?? ''] ?? 'Host network status is unavailable.'
  }
  return unavailableMessages[reason ?? ''] ?? 'État réseau hôte indisponible.'
}

export function hostNetworkLabel(value: string, locale: 'fr' | 'en' = 'fr'): string {
  if (locale === 'en') {
    const labels: Record<string, string> = {
      wifi: 'Wi-Fi', ethernet: 'Ethernet', other: 'Other', unknown: 'Unknown', connected: 'VPN connected', disconnecting: 'VPN disconnecting',
      activated: 'Connected', unavailable: 'Unavailable', disconnected: 'Disconnected',
      unmanaged: 'Unmanaged', prepare: 'Preparing', config: 'Configuring',
      'ip-config': 'IP configuration', 'ip-check': 'IP check', secondaries: 'Finalizing',
      deactivating: 'Disconnecting', failed: 'Failed', asleep: 'Asleep', connecting: 'Connecting',
      'connected-local': 'Connected locally', 'connected-site': 'Limited connectivity',
      'connected-global': 'Connected to the internet', none: 'No access', portal: 'Captive portal',
      limited: 'Limited access', full: 'Internet access',
    }
    return labels[value] ?? value
  }
  const labels: Record<string, string> = {
    wifi: 'Wi-Fi', ethernet: 'Ethernet', other: 'Autre', unknown: 'Inconnu', connected: 'VPN connecté', disconnecting: 'Déconnexion VPN',
    activated: 'Connectée', unavailable: 'Indisponible', disconnected: 'Déconnectée',
    unmanaged: 'Non gérée', prepare: 'Préparation', config: 'Configuration',
    'ip-config': 'Configuration IP', 'ip-check': 'Vérification IP', secondaries: 'Finalisation',
    deactivating: 'Déconnexion', failed: 'Échec', asleep: 'Veille', connecting: 'Connexion',
    'connected-local': 'Connectée au réseau local', 'connected-site': 'Connectivité limitée',
    'connected-global': 'Connectée à Internet', none: 'Aucun accès', portal: 'Portail captif',
    limited: 'Accès limité', full: 'Accès Internet',
  }
  return labels[value] ?? value
}


export function hostNetworkConnectivityGuidance(connectivity: string, locale: 'fr' | 'en' = 'fr'): string | null {
  if (connectivity !== 'portal') return null
  return locale === 'en'
    ? 'NetworkManager reports a captive portal. Open a web page in your browser and complete the sign-in yourself; ProxUI does not bypass the portal.'
    : 'NetworkManager signale un portail captif. Ouvre une page web dans ton navigateur pour effectuer toi-même l’authentification ; ProxUI ne contourne pas le portail.'
}
