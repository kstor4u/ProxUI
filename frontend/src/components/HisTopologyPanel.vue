<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from '../i18n'
import { buildHisTopology, type HisTopologyFreshness, type HisTopologyMatch, type HisTopologyRuntimeEntry, type HisTopologyService } from '../services/hisTopology'

const props = defineProps<{
  services: Array<{ serviceId: string; matches: HisTopologyMatch[] }>
  entries: HisTopologyRuntimeEntry[]
  servers: Array<{ id: string; name: string }>
  coverage: 'complete' | 'partial' | 'unavailable'
  names: Record<string, string>
}>()
const { t } = useI18n()

const topology = computed(() => buildHisTopology(props.services, props.entries, Object.fromEntries(props.servers.map((server) => [server.id, server.name]))))
const healthLabels: Record<string, string> = { healthy: 'Sain', degraded: 'Dégradé', stopped: 'Arrêté', 'not-installed': 'Non installé', unknown: 'Inconnu' }
const freshnessLabels: Record<HisTopologyFreshness, string> = { fresh: 'À jour', stale: 'Périmé', unknown: 'Non vérifié' }
const guestStates: Record<string, string> = { running: 'En fonctionnement', stopped: 'Arrêté', unknown: 'Inconnu' }

const serviceName = (id: string) => props.names[id] ?? id
const health = (service: HisTopologyService) => service.health
  ? `${t(healthLabels[service.health.state] ?? 'Inconnu')} · ${t(freshnessLabels[service.health.freshness])}`
  : t('Non vérifié')
const version = (service: HisTopologyService) => service.version?.value
  ? `${service.version.value} · ${t(freshnessLabels[service.version.freshness])}`
  : t('Inconnue')
</script>

<template>
  <section class="panel his-topology" aria-labelledby="his-topology-heading">
    <div class="section-heading">
      <div>
        <p class="eyebrow">{{ t('SUPERVISION APPLICATIVE') }}</p>
        <h2 id="his-topology-heading">{{ t('Nœuds, invités et services') }}</h2>
      </div>
    </div>
    <p class="muted">{{ t('La présence d’un invité ne prouve pas que ses services fonctionnent : santé, version et fraîcheur sont observées séparément.') }}</p>
    <p v-if="coverage !== 'complete'" class="notice" role="status">{{ t('Inventaire Proxmox incomplet : des invités peuvent manquer.') }}</p>
    <p v-if="!topology.nodes.length" class="muted">{{ t('Aucun service HIS rattaché à un invité.') }}</p>
    <article v-for="node in topology.nodes" :key="node.key">
      <h3>{{ node.serverName }} · {{ node.node }}</h3>
      <ul>
        <li v-for="guest in node.guests" :key="guest.key">
          <strong>{{ guest.type.toUpperCase() }} {{ guest.vmid }}<template v-if="guest.name"> · {{ guest.name }}</template></strong>
          <span class="muted"> — {{ t(guestStates[guest.status] ?? 'Inconnu') }}</span>
          <ul>
            <li v-for="service in guest.services" :key="service.key">
              {{ serviceName(service.serviceId) }}
              <span class="muted"> — {{ t('Santé') }} : {{ health(service) }} — {{ t('Version') }} : {{ version(service) }}</span>
            </li>
          </ul>
        </li>
      </ul>
    </article>
    <p v-if="topology.unplaced.length" class="notice">
      {{ t('Observations sans nœud identifié') }} :
      {{ topology.unplaced.map((entry) => `${serviceName(entry.serviceId)} (${entry.guest.type.toUpperCase()} ${entry.guest.id})`).join(', ') }}
    </p>
  </section>
</template>

<style scoped>
.his-topology{margin-bottom:20px}
.his-topology ul{margin:.25rem 0 .75rem;padding-left:1.25rem}
</style>
