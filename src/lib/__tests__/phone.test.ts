import { describe, it, expect } from 'vitest'
import { normalizeMainlandPhone, maskPhone } from '../phone'

describe('normalizeMainlandPhone', () => {
  it('accepts mainland mobile numbers with or without +86', () => {
    expect(normalizeMainlandPhone('13812345678')).toBe('13812345678')
    expect(normalizeMainlandPhone('+86 138-1234-5678')).toBe('13812345678')
    expect(normalizeMainlandPhone('008613812345678')).toBe('13812345678')
    expect(normalizeMainlandPhone('8619912345678')).toBe('19912345678')
  })
  it('rejects other regions and malformed numbers', () => {
    expect(normalizeMainlandPhone('+85291234567')).toBeNull() // Hong Kong
    expect(normalizeMainlandPhone('+886912345678')).toBeNull() // Taiwan
    expect(normalizeMainlandPhone('+14155552671')).toBeNull()
    expect(normalizeMainlandPhone('12812345678')).toBeNull() // 12x is not a mobile prefix
    expect(normalizeMainlandPhone('1381234567')).toBeNull()
    expect(normalizeMainlandPhone('138123456789')).toBeNull()
    expect(normalizeMainlandPhone(undefined)).toBeNull()
  })
  it('masks the middle digits', () => {
    expect(maskPhone('13812345678')).toBe('138****5678')
  })
})
