const allowedPublicKeyTypes = new Set([
  'ssh-ed25519', 'ssh-rsa', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521',
  'sk-ssh-ed25519@openssh.com', 'sk-ecdsa-sha2-nistp256@openssh.com',
])

export function isSshPublicKey(value: string): boolean {
  if (/[\r\n\u0000-\u001f]/.test(value)) return false
  const parts = value.trim().split(/\s+/)
  if ((parts.length !== 2 && parts.length !== 3) || !allowedPublicKeyTypes.has(parts[0])) return false
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(parts[1]) || parts[1].length % 4 === 1) return false
  const decoded = Buffer.from(parts[1], 'base64')
  return decoded.length >= 16 && decoded.length <= 2048
    && decoded.toString('base64').replace(/=+$/, '') === parts[1].replace(/=+$/, '')
}
