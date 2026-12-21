import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { hisServices, type HisService } from './catalog.js'

// Garde-fou monorepo : le catalogue de l'UI doit rester aligné sur le schéma
// des réponses de l'installateur (installer/core/04-answers-schema.sh).
const schemaPath = resolve(__dirname, '../../../../installer/core/04-answers-schema.sh')
const schema = readFileSync(schemaPath, 'utf8')

interface SchemaVar { type: string; description: string }
const vars = new Map<string, SchemaVar>()
for (const line of schema.split('\n')) {
  if (!line.startsWith('V^')) continue
  const f = line.split('^')
  vars.set(f[2], { type: f[3], description: f.slice(7).join('^') })
}

describe('catalogue HIS ↔ installateur', () => {
  it('lit le schéma', () => {
    expect(vars.size).toBeGreaterThan(50)
  })

  const known = hisServices.filter((s): s is HisService & { configKey: string } => s.configKey !== undefined && s.configKey !== 'WEBAPP_LIST')
  it.each(known.map((s) => [s.id, s] as const))('%s : configKey présent et typé comme le mode par défaut', (_id, svc) => {
    const v = vars.get(svc.configKey)
    expect(v, `${svc.configKey} absent du schéma`).toBeDefined()
    expect(v!.type).toBe(typeof svc.defaultMode === 'boolean' ? 'bool' : 'str')
  })

  it.each(known.filter((s) => (s.kind === 'ct' || s.kind === 'vm') && s.guestId).map((s) => [s.id, s] as const))(
    '%s : identifiant d\'invité cité dans la description du schéma',
    (_id, svc) => {
      expect(vars.get(svc.configKey)!.description).toContain(String(svc.guestId))
    },
  )
})
