export interface PublicServerConnectionSource {
  _id: unknown
  name: string
  baseUrl: string
  username: string
  tokenId: string
  lastCheckedAt?: Date | null
  lastStatus: 'unknown' | 'online' | 'offline'
  createdAt?: Date
}

/** Explicit allowlist DTO: encrypted token material can never be serialized. */
export function toPublicServerConnection(connection: PublicServerConnectionSource) {
  return {
    id: String(connection._id),
    name: connection.name,
    baseUrl: connection.baseUrl,
    username: connection.username,
    tokenId: connection.tokenId,
    lastCheckedAt: connection.lastCheckedAt,
    lastStatus: connection.lastStatus,
    createdAt: connection.createdAt,
  }
}
