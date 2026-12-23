import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer as createHttpsServer, request as httpsRequest, type Server as HttpsServer } from 'node:https'
import { checkServerIdentity } from 'node:tls'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { ProxmoxApiError, ProxmoxClient } from './client.js'

const expectedIp = '192.168.1.10'
const credentials = {
  baseUrl: `https://${expectedIp}:8006`,
  username: 'proxos@pve',
  tokenId: 'tls-test',
  tokenSecret: 'test-only-secret',
}
const allowedCidrs = ['192.168.1.0/24']

interface CertificatePair {
  key: Buffer
  cert: Buffer
}

let directory = ''
let trustedCa = Buffer.alloc(0)
let validCertificate: CertificatePair
let wrongSanCertificate: CertificatePair
let untrustedCertificate: CertificatePair
let server: HttpsServer | undefined

function runOpenSsl(args: string[]): void {
  execFileSync('openssl', args, { stdio: 'ignore' })
}

function createAuthority(name: string): { keyPath: string; certPath: string } {
  const keyPath = join(directory, name + '.key')
  const certPath = join(directory, name + '.crt')
  runOpenSsl([
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', keyPath, '-out', certPath, '-days', '2',
    '-subj', '/CN=' + name,
    '-addext', 'basicConstraints=critical,CA:TRUE',
    '-addext', 'keyUsage=critical,keyCertSign,cRLSign',
  ])
  return { keyPath, certPath }
}

function createLeaf(name: string, san: string, authority: { keyPath: string; certPath: string }): CertificatePair {
  const keyPath = join(directory, name + '.key')
  const requestPath = join(directory, name + '.csr')
  const certPath = join(directory, name + '.crt')
  const extensionPath = join(directory, name + '.ext')
  writeFileSync(extensionPath, [
    'basicConstraints=critical,CA:FALSE',
    'keyUsage=critical,digitalSignature,keyEncipherment',
    'extendedKeyUsage=serverAuth',
    'subjectAltName=IP:' + san,
    '',
  ].join('\n'))
  runOpenSsl([
    'req', '-new', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', keyPath, '-out', requestPath, '-subj', '/CN=Proxmox test node',
  ])
  runOpenSsl([
    'x509', '-req', '-in', requestPath,
    '-CA', authority.certPath, '-CAkey', authority.keyPath, '-CAcreateserial',
    '-out', certPath, '-days', '1', '-extfile', extensionPath,
  ])
  return { key: readFileSync(keyPath), cert: readFileSync(certPath) }
}

function createTlsFetch(ca: Buffer, port: number): typeof fetch {
  return (input, init) => new Promise<Response>((resolve, reject) => {
    const target = new URL(String(input))
    const request = httpsRequest({
      hostname: '127.0.0.1',
      port,
      path: target.pathname + target.search,
      method: init?.method ?? 'GET',
      headers: init?.headers as Record<string, string> | undefined,
      ca,
      rejectUnauthorized: true,
      // The TCP socket is redirected to loopback only by this test transport.
      // Certificate validation still uses the literal Proxmox IP from the URL.
      checkServerIdentity: (_hostname, certificate) => checkServerIdentity(expectedIp, certificate),
    }, (response) => {
      const chunks: Buffer[] = []
      response.on('data', (chunk: Buffer) => chunks.push(chunk))
      response.on('end', () => resolve(new Response(Buffer.concat(chunks), {
        status: response.statusCode ?? 500,
        headers: response.headers as HeadersInit,
      })))
    })
    request.on('error', reject)
    if (init?.body) request.write(init.body)
    request.end()
  })
}

async function startServer(certificate: CertificatePair): Promise<number> {
  server = createHttpsServer(certificate, (_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ data: { version: '8.3.0', release: '8.3', repoid: 'tls-test' } }))
  })
  await new Promise<void>((resolve, reject) => {
    server?.once('error', reject)
    server?.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('TLS fixture did not bind')
  return address.port
}

describe('Proxmox TLS certificate identity integration', () => {
  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), 'proxui-proxmox-tls-'))
    const trusted = createAuthority('trusted-root')
    const untrusted = createAuthority('untrusted-root')
    trustedCa = readFileSync(trusted.certPath)
    validCertificate = createLeaf('valid-ip-san', expectedIp, trusted)
    wrongSanCertificate = createLeaf('wrong-ip-san', '192.168.1.11', trusted)
    untrustedCertificate = createLeaf('untrusted-ip-san', expectedIp, untrusted)
  }, 30_000)

  afterEach(async () => {
    if (!server) return
    const current = server
    server = undefined
    await new Promise<void>((resolve, reject) => current.close(error => error ? reject(error) : resolve()))
  })

  afterAll(() => {
    if (directory) rmSync(directory, { recursive: true, force: true })
  })

  it('accepts a trusted certificate whose IP SAN exactly matches the configured Proxmox address', async () => {
    const port = await startServer(validCertificate)
    const client = new ProxmoxClient(credentials, createTlsFetch(trustedCa, port), 2_000, allowedCidrs)

    await expect(client.getVersion()).resolves.toMatchObject({ version: '8.3.0', release: '8.3' })
  })

  it('rejects a trusted certificate with a mismatched IP SAN', async () => {
    const port = await startServer(wrongSanCertificate)
    const client = new ProxmoxClient(credentials, createTlsFetch(trustedCa, port), 2_000, allowedCidrs)

    await expect(client.getVersion()).rejects.toMatchObject({
      name: 'ProxmoxApiError',
      message: 'Connexion au serveur Proxmox impossible.',
    } satisfies Partial<ProxmoxApiError>)
  })

  it('rejects a correctly named certificate signed by an untrusted CA', async () => {
    const port = await startServer(untrustedCertificate)
    const client = new ProxmoxClient(credentials, createTlsFetch(trustedCa, port), 2_000, allowedCidrs)

    await expect(client.getVersion()).rejects.toMatchObject({
      name: 'ProxmoxApiError',
      message: 'Connexion au serveur Proxmox impossible.',
    } satisfies Partial<ProxmoxApiError>)
  })
})
