import { describe, it, expect } from 'vitest'
import { NextRequest } from 'next/server'
import { middleware } from '../middleware'

const run = (url: string, headers: Record<string, string> = {}) => middleware(new NextRequest(url, { headers }))

describe('login redirect', () => {
  it('uses an absolute URL on the public host', () => {
    const res = run('https://app.example.com/', { host: 'app.example.com' })
    expect(res.status).toBe(307)
    expect(res.headers.get('location')).toBe('https://app.example.com/login')
  })
  it('uses the forwarded host behind a proxy, not the internal origin', () => {
    const res = run('http://localhost:3000/search?q=a', { host: 'meet.example.com', 'x-forwarded-proto': 'https' })
    expect(res.headers.get('location')).toBe('https://meet.example.com/login?next=%2Fsearch%3Fq%3Da')
  })
  it('lets public pages and requests with a session cookie through', () => {
    expect(run('https://app.example.com/login').headers.get('location')).toBeNull()
    expect(run('https://app.example.com/', { cookie: 'ma_session=x' }).headers.get('location')).toBeNull()
  })
  it('answers 401 for API calls without a session', () => {
    expect(run('https://app.example.com/api/store').status).toBe(401)
  })
})
