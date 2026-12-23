export interface SocketSession {
  userId?: string
  sessionVersion?: number
}

export function getSocketUserId(
  session: SocketSession | undefined,
): string | null {
  const userId = session?.userId
  return typeof userId === 'string' && userId.trim().length > 0
    ? userId
    : null
}

export async function hasActiveSocketUser(
  userId: string,
  sessionVersion: number,
  findUser: (id: string) => Promise<{ sessionVersion?: number; deletionPendingAt?: Date | null } | null | undefined>,
): Promise<boolean> {
  const user = await findUser(userId)
  return Boolean(user && !user.deletionPendingAt && (user.sessionVersion ?? 0) === sessionVersion)
}
