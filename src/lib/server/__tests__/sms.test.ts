import { describe, it, expect, vi } from 'vitest'

vi.mock('server-only', () => ({}))
const { signRpc } = await import('../sms')

describe('signRpc', () => {
  // Worked example from Alibaba Cloud's RPC signature documentation (signature version 1.0).
  it('matches the documented example signature', () => {
    const params = {
      AccessKeyId: 'testid',
      Action: 'DescribeDedicatedHosts',
      Format: 'JSON',
      RegionId: 'cn-beijing',
      SignatureMethod: 'HMAC-SHA1',
      SignatureNonce: 'edb2b34af0af9a6d14deaf7c1a5315eb',
      SignatureVersion: '1.0',
      Timestamp: '2023-03-13T08:34:30Z',
      Version: '2014-05-26',
    }
    const qs = signRpc(params, 'testsecret', 'GET')
    expect(decodeURIComponent(qs.split('&Signature=')[1])).toBe('9NaGiOspFP5UPcwX8Iwt2YJXXuk=')
  })
  it('encodes reserved characters the RPC way', () => {
    const qs = signRpc({ A: 'a b*c~' }, 's')
    expect(qs.startsWith('A=a%20b%2Ac~&Signature=')).toBe(true)
  })
})
