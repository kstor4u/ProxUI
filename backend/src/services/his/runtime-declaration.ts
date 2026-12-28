import { Types } from 'mongoose'
import { z } from 'zod'
import { HisRuntimeRecord } from '../../models/HisRuntimeRecord.js'
import { hisServices } from './catalog.js'
import { fetchHisProxmoxServerInventories } from './proxmox-inventory.js'
import { findExactProxmoxGuestNode } from './runtime-proxmox.js'
import { listHisRuntimeEntries, persistHisRuntimeEntry } from './runtime-registry.js'
import type { HisRuntimeRegistryEntry } from './runtime.js'

/**
 * Manual statement by an administrator, always labelled "operator-declared".
 * It is not discovery: it carries no health claim, expires, and never replaces
 * an entry that came from the installer or an agent.
 */
export const DECLARATION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60

const instanceIdSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/)

export const hisRuntimeDeclarationSchema = z.object({
  serviceId: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  instanceId: instanceIdSchema,
  serverId: z.string().regex(/^[a-f0-9]{24}$/i),
  guestType: z.enum(['ct', 'vm']),
  guestId: z.number().int().min(100).max(999999),
  version: z.string().regex(/^[0-9A-Za-z][0-9A-Za-z._+-]{0,127}$/),
}).strict()

export type HisRuntimeDeclaration = z.infer<typeof hisRuntimeDeclarationSchema>

export class HisRuntimeDeclarationError extends Error {
  constructor(readonly code: 'invalid' | 'not_found' | 'conflict', message: string) {
    super(message)
    this.name = 'HisRuntimeDeclarationError'
  }
}

export async function declareHisRuntimeInstance(
  ownerId: string,
  input: HisRuntimeDeclaration,
  now = new Date(),
): Promise<HisRuntimeRegistryEntry> {
  const service = hisServices.find((item) => item.id === input.serviceId)
  if (!service) throw new HisRuntimeDeclarationError('invalid', 'Service hors catalogue.')
  if (service.kind === 'embedded' || service.kind === 'host') {
    throw new HisRuntimeDeclarationError('invalid', 'Seul un service disposant de son propre invité peut être déclaré.')
  }
  if ((service.kind === 'ct' || service.kind === 'vm') && service.kind !== input.guestType) {
    throw new HisRuntimeDeclarationError('invalid', 'Le type d’invité ne correspond pas au catalogue.')
  }

  const sameInstance = (await listHisRuntimeEntries(ownerId)).filter((entry) => entry.instanceId === input.instanceId)
  const existing = sameInstance.find((entry) => entry.guest.serverId === input.serverId)
  if (sameInstance.length > (existing ? 1 : 0)) {
    throw new HisRuntimeDeclarationError('conflict', 'Ce nom d’instance est déjà utilisé sur un autre serveur.')
  }
  if (existing && existing.source !== 'operator-declared') {
    throw new HisRuntimeDeclarationError('conflict', 'Cette instance provient d’une source automatique et ne peut pas être remplacée.')
  }

  const timestamp = now.toISOString()
  const entry: HisRuntimeRegistryEntry = {
    schemaVersion: 1,
    serviceId: service.id,
    instanceId: input.instanceId,
    relation: 'standalone',
    guest: { serverId: input.serverId, type: input.guestType, id: input.guestId },
    source: 'operator-declared',
    discoveredAt: existing?.discoveredAt ?? timestamp,
    lastSeenAt: timestamp,
    observations: {
      version: { value: input.version, source: 'operator-declared', observedAt: timestamp, maxAgeSeconds: DECLARATION_MAX_AGE_SECONDS },
    },
  }
  if (!findExactProxmoxGuestNode(entry, await fetchHisProxmoxServerInventories(ownerId))) {
    throw new HisRuntimeDeclarationError('not_found', 'Cet invité n’est pas visible dans l’inventaire Proxmox.')
  }
  return persistHisRuntimeEntry(ownerId, input.serverId, entry)
}

/** Only declarations can be withdrawn by hand. */
export async function removeHisRuntimeDeclaration(ownerId: string, serverId: string, instanceId: string): Promise<void> {
  if (!Types.ObjectId.isValid(serverId) || !instanceIdSchema.safeParse(instanceId).success) {
    throw new HisRuntimeDeclarationError('invalid', 'Identifiant d’instance invalide.')
  }
  const result = await HisRuntimeRecord.deleteOne({ ownerId, serverId, instanceId, 'entry.source': 'operator-declared' })
  if (!result.deletedCount) throw new HisRuntimeDeclarationError('not_found', 'Déclaration introuvable.')
}
