import { describe, expect, it } from 'vitest'
import { buildApplicationCatalogQuery } from './applicationCatalog.js'

describe('application catalog query', () => {
  it('omits empty filters and applies stable pagination defaults', () => {
    expect(buildApplicationCatalogQuery()).toBe('limit=50&offset=0')
    expect(buildApplicationCatalogQuery({ q: '  ', category: '', limit: 20, offset: 10 })).toBe('limit=20&offset=10')
  })

  it('trims and bounds search text and serializes selected filters', () => {
    const query = new URLSearchParams(buildApplicationCatalogQuery({
      q: '  Paperless  ', category: 'documents', trustState: 'unverified', limit: 25, offset: 50,
    }))
    expect(query.get('q')).toBe('Paperless')
    expect(query.get('category')).toBe('documents')
    expect(query.get('trustState')).toBe('unverified')
    expect(query.get('limit')).toBe('25')
    expect(query.get('offset')).toBe('50')
  })
})
