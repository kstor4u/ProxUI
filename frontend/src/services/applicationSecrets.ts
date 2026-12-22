import { api } from './api'

export type ApplicationSecretMetadata = {
  secretRef: string
  name: string
  createdAt?: string
  updatedAt?: string
}

export async function listApplicationSecrets() {
  const response = await api.get<{ secrets: ApplicationSecretMetadata[] }>('/catalog/secrets')
  return response.data.secrets
}

export async function createApplicationSecret(name: string, value: string) {
  const response = await api.post<{ secret: ApplicationSecretMetadata }>('/catalog/secrets', { name, value })
  return response.data.secret
}

export async function revokeApplicationSecret(secretRef: string) {
  await api.delete('/catalog/secrets/' + encodeURIComponent(secretRef))
}
