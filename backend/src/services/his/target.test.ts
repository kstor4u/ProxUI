import { describe, expect, it } from 'vitest'
import { HisAgentTargetError, validateHisAgentBaseUrl } from './target.js'

describe('validateHisAgentBaseUrl', () => {
  const cidrs = ['10.10.10.0/24']

  it('accepts a fixed HTTPS endpoint inside the explicit allowlist', () => {
    expect(validateHisAgentBaseUrl('https://10.10.10.1:9443/', cidrs)).toBe('https://10.10.10.1:9443')
  })

  it('rejects HTTP, DNS names, and non-standard ports', () => {
    expect(() => validateHisAgentBaseUrl('http://10.10.10.1:9443', cidrs)).toThrow(HisAgentTargetError)
    expect(() => validateHisAgentBaseUrl('https://his.internal:9443', cidrs)).toThrow(HisAgentTargetError)
    expect(() => validateHisAgentBaseUrl('https://10.10.10.1:443', cidrs)).toThrow(HisAgentTargetError)
  })

  it('rejects credentials, query strings, and paths', () => {
    expect(() => validateHisAgentBaseUrl('https://user:pass@10.10.10.1:9443', cidrs)).toThrow(HisAgentTargetError)
    expect(() => validateHisAgentBaseUrl('https://10.10.10.1:9443/?x=1', cidrs)).toThrow(HisAgentTargetError)
    expect(() => validateHisAgentBaseUrl('https://10.10.10.1:9443/api', cidrs)).toThrow(HisAgentTargetError)
  })

  it('rejects loopback, link-local, and out-of-range targets', () => {
    expect(() => validateHisAgentBaseUrl('https://127.0.0.1:9443', ['127.0.0.1/32'])).toThrow(HisAgentTargetError)
    expect(() => validateHisAgentBaseUrl('https://169.254.1.1:9443', ['169.254.0.0/16'])).toThrow(HisAgentTargetError)
    expect(() => validateHisAgentBaseUrl('https://10.10.11.1:9443', cidrs)).toThrow(HisAgentTargetError)
  })

  it('requires valid, non-empty CIDR allowlists', () => {
    expect(() => validateHisAgentBaseUrl('https://10.10.10.1:9443', [])).toThrow(HisAgentTargetError)
    expect(() => validateHisAgentBaseUrl('https://10.10.10.1:9443', ['not-a-cidr'])).toThrow(HisAgentTargetError)
  })
})
