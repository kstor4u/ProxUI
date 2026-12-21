import { Types } from 'mongoose'
import { ServerConnection } from '../../models/ServerConnection.js'
import { HisRuntimeRecord } from '../../models/HisRuntimeRecord.js'
import {
  hisRuntimeRegistryEntrySchema,
  type HisRuntimeRegistryEntry,
} from './runtime.js'

export class HisRuntimeRegistryError extends Error {
  constructor(readonly code: 'invalid_entry' | 'server_not_owned' | 'identity_mismatch', message: string) {
    super(message)
    this.name = 'HisRuntimeRegistryError'
  }
}

/**
 * Persist one explicitly identified runtime instance for a server owned by the
 * caller. This is an internal persistence boundary; no public ingestion route
 * is exposed until an authenticated discovery protocol is approved.
 */
export async function persistHisRuntimeEntry(
  ownerId: string,
  serverId: string,
  input: unknown,
): Promise<HisRuntimeRegistryEntry> {
  const parsed = hisRuntimeRegistryEntrySchema.safeParse(input)
  if (!parsed.success) {
    throw new HisRuntimeRegistryError('invalid_entry', 'Entrée runtime HIS invalide.')
  }
  if (!Types.ObjectId.isValid(ownerId) || !Types.ObjectId.isValid(serverId) || parsed.data.guest.serverId !== serverId) {
    throw new HisRuntimeRegistryError('identity_mismatch', 'L’identité du serveur ne correspond pas à l’entrée runtime.')
  }

  const ownedServer = await ServerConnection.exists({ _id: serverId, ownerId })
  if (!ownedServer) {
    throw new HisRuntimeRegistryError('server_not_owned', 'Serveur Proxmox introuvable pour cet utilisateur.')
  }

  await HisRuntimeRecord.findOneAndUpdate(
    { ownerId, serverId, instanceId: parsed.data.instanceId },
    { $set: { entry: parsed.data }, $setOnInsert: { ownerId, serverId, instanceId: parsed.data.instanceId } },
    { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
  )
  return parsed.data
}

/** Read only records belonging to the authenticated user. */
export async function listHisRuntimeEntries(ownerId: string): Promise<HisRuntimeRegistryEntry[]> {
  if (!Types.ObjectId.isValid(ownerId)) return []
  const records = await HisRuntimeRecord.find({ ownerId }).sort({ serverId: 1, instanceId: 1 }).lean()
  const entries: HisRuntimeRegistryEntry[] = []
  for (const record of records) {
    const parsed = hisRuntimeRegistryEntrySchema.safeParse(record.entry)
    // Legacy/corrupt rows are omitted, never coerced into a plausible state.
    if (parsed.success) entries.push(parsed.data)
  }
  return entries
}
