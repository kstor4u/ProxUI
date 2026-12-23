import { describe, expect, it } from 'vitest'
import { validateApplicationTemplateParameters, type ApplicationTemplateParameter } from './applicationTemplateParameters'

const definitions: ApplicationTemplateParameter[] = [
  { key: 'name', type: 'string', required: true, minLength: 3, maxLength: 12 },
  { key: 'workers', type: 'integer', required: true, minimum: 1, maximum: 8 },
  { key: 'enabled', type: 'boolean', required: true },
  { key: 'secret', type: 'secret', required: false, minLength: 8, maxLength: 128 },
  { key: 'region', type: 'string', required: true, allowedValues: ['eu', 'us'] },
]

describe('validateApplicationTemplateParameters', () => {
  it('accepts valid required values, false booleans and optional empty secrets', () => {
    expect(validateApplicationTemplateParameters(definitions, {
      name: 'paperless', workers: 4, enabled: false, secret: '', region: 'eu',
    })).toEqual([])
  })

  it('reports missing required values without treating false or zero as empty', () => {
    expect(validateApplicationTemplateParameters(definitions, {
      name: '', workers: 0, enabled: false, region: 'ap',
    })).toEqual([
      { key: 'name', code: 'required' },
      { key: 'workers', code: 'minimum' },
      { key: 'region', code: 'allowed_value' },
    ])
  })

  it('rejects unsafe integer values and wrong primitive types', () => {
    expect(validateApplicationTemplateParameters(definitions, {
      name: 'valid', workers: 1.5, enabled: 'true', secret: 123, region: 'eu',
    })).toEqual([
      { key: 'workers', code: 'type' },
      { key: 'enabled', code: 'type' },
      { key: 'secret', code: 'type' },
    ])
  })

  it('enforces string bounds and integer maximums', () => {
    expect(validateApplicationTemplateParameters(definitions, {
      name: 'x'.repeat(13), workers: 9, enabled: true, region: 'us',
    })).toEqual([
      { key: 'name', code: 'max_length' },
      { key: 'workers', code: 'maximum' },
    ])
  })
})
