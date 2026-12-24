import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseTelegramCommand } from './commands.js'

describe('Telegram command parsing', () => {
  it('parses commands and arguments', () => {
    expect(parseTelegramCommand('/status 507f1f77bcf86cd799439011')).toEqual({
      command: '/status',
      args: ['507f1f77bcf86cd799439011'],
    })
  })

  it('removes an optional bot username and normalizes command casing', () => {
    expect(parseTelegramCommand('/VMS@ProxOSBot server-1')).toEqual({
      command: '/vms',
      args: ['server-1'],
    })
  })

  it('handles empty input safely', () => {
    expect(parseTelegramCommand('')).toEqual({ command: '', args: [] })
  })
})


describe('Telegram Proxmox mutation boundary', () => {
  it('uses the shared mutation lock and durable idempotency service for guest actions', () => {
    const source = readFileSync(new URL('./bot.ts', import.meta.url), 'utf8')
    expect(source).toContain('isProxmoxMutationLocked()')
    expect(source).toContain('executeProxmoxMutation(')
    expect(source).toContain('idempotencyKey: randomBytes(32).toString(\'hex\')')
    expect(source).toContain('deletionPendingAt: null')
    expect(source.match(/client\\.runGuestAction\\(/g)).toHaveLength(1)
    expect(source.indexOf('executeProxmoxMutation(')).toBeLessThan(source.indexOf('client.runGuestAction('))
  })
})
