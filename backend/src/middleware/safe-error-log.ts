/** Log a fixed context and exception category without message, stack or attached request data. */
export function logSafeError(context: string, error: unknown): void {
  console.error(context, error instanceof Error ? 'Error' : 'UnknownError')
}
