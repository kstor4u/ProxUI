import mongoose from 'mongoose'
import { env } from '../config/env.js'
import { ApplicationSecret } from '../models/ApplicationSecret.js'
import { ServerConnection } from '../models/ServerConnection.js'
import { decryptSecret, encryptSecret } from '../services/security/crypto.js'

async function rotate() {
  const probe = 'proxui-encryption-key-rotation-self-test'
  if (decryptSecret(encryptSecret(probe)) !== probe) throw new Error('Active encryption key self-test failed.')

  await mongoose.connect(env.MONGODB_URI)
  let serversScanned = 0
  let serversRotated = 0
  let serverConflicts = 0
  let secretsScanned = 0
  let secretsRotated = 0
  let secretConflicts = 0

  const servers = ServerConnection.find({})
    .select('+encryptedTokenSecret +encryptionIv +encryptionAuthTag')
    .cursor()
  for await (const server of servers) {
    serversScanned += 1
    const original = {
      ciphertext: server.encryptedTokenSecret,
      iv: server.encryptionIv,
      authTag: server.encryptionAuthTag,
    }
    const replacement = encryptSecret(decryptSecret(original))
    const result = await ServerConnection.updateOne({
      _id: server._id,
      encryptedTokenSecret: original.ciphertext,
      encryptionIv: original.iv,
      encryptionAuthTag: original.authTag,
    }, {
      $set: {
        encryptedTokenSecret: replacement.ciphertext,
        encryptionIv: replacement.iv,
        encryptionAuthTag: replacement.authTag,
      },
    })
    if (result.modifiedCount === 1) serversRotated += 1
    else serverConflicts += 1
  }

  const secrets = ApplicationSecret.find({})
    .select('+ciphertext +iv +authTag')
    .cursor()
  for await (const secret of secrets) {
    secretsScanned += 1
    const original = {
      ciphertext: secret.ciphertext,
      iv: secret.iv,
      authTag: secret.authTag,
    }
    const replacement = encryptSecret(decryptSecret(original))
    const result = await ApplicationSecret.updateOne({
      _id: secret._id,
      ciphertext: original.ciphertext,
      iv: original.iv,
      authTag: original.authTag,
    }, {
      $set: {
        ciphertext: replacement.ciphertext,
        iv: replacement.iv,
        authTag: replacement.authTag,
      },
    })
    if (result.modifiedCount === 1) secretsRotated += 1
    else secretConflicts += 1
  }

  if (serverConflicts || secretConflicts) throw new Error('Concurrent credential updates detected; rerun after inspecting the instance.')

  const expectedPrefix = env.PROXOS_ENCRYPTION_ACTIVE_KEY_ID + ':'
  let serversVerified = 0
  const verifyServers = ServerConnection.find({}).select('+encryptedTokenSecret +encryptionIv +encryptionAuthTag').cursor()
  for await (const server of verifyServers) {
    if (!server.encryptedTokenSecret.startsWith(expectedPrefix)) throw new Error('A Proxmox credential was not encrypted with the active key.')
    decryptSecret({ ciphertext: server.encryptedTokenSecret, iv: server.encryptionIv, authTag: server.encryptionAuthTag })
    serversVerified += 1
  }
  let secretsVerified = 0
  const verifySecrets = ApplicationSecret.find({}).select('+ciphertext +iv +authTag').cursor()
  for await (const secret of verifySecrets) {
    if (!secret.ciphertext.startsWith(expectedPrefix)) throw new Error('An application secret was not encrypted with the active key.')
    decryptSecret({ ciphertext: secret.ciphertext, iv: secret.iv, authTag: secret.authTag })
    secretsVerified += 1
  }

  process.stdout.write(JSON.stringify({ serversScanned, serversRotated, serversVerified, applicationSecretsScanned: secretsScanned, applicationSecretsRotated: secretsRotated, applicationSecretsVerified: secretsVerified }) + '\n')
}

try {
  await rotate()
} catch {
  process.stderr.write('Encryption key rotation failed. No plaintext credentials were logged. Keep all old keys configured and inspect the database before retrying.\n')
  process.exitCode = 1
} finally {
  await mongoose.disconnect().catch(() => undefined)
}
