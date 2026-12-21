import { beforeEach, describe, expect, it } from 'vitest'
import { setLocale, useI18n } from './i18n'

describe('application locale', () => {
  beforeEach(() => setLocale('fr'))

  it('defaults to French and translates known labels into English', () => {
    const { t } = useI18n()
    expect(t('Vue d’ensemble')).toBe('Vue d’ensemble')
    setLocale('en')
    expect(t('Vue d’ensemble')).toBe('Overview')
    expect(t('Stockage & réseau')).toBe('Storage & network')
  })

  it('keeps unknown and dynamic text unchanged', () => {
    const { t } = useI18n()
    setLocale('en')
    expect(t('A dynamic server name')).toBe('A dynamic server name')
  })

  it('can switch back to French', () => {
    const { t } = useI18n()
    setLocale('en')
    setLocale('fr')
    expect(t('Users')).toBe('Users')
    expect(t('Utilisateurs')).toBe('Utilisateurs')
  })
})
