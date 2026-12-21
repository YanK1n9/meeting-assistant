// Sessions: a random token in an httpOnly cookie; only its SHA-256 is stored.
import 'server-only'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { cookies, headers } from 'next/headers'
import { NextResponse } from 'next/server'
import { getDb } from './db'

export const SESSION_COOKIE = 'ma_session'
const SESSION_DAYS = 30

export interface SessionUser { id: string; phone: string }

const sha = (s: string) => createHash('sha256').update(s).digest('hex')

export function findOrCreateUser(phone: string): SessionUser {
  const db = getDb()
  const now = new Date().toISOString()
  const existing = db.prepare('SELECT id, phone FROM users WHERE phone = ?').get(phone) as SessionUser | undefined
  if (existing) {
    db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(now, existing.id)
    return existing
  }
  const user = { id: randomUUID(), phone }
  db.prepare('INSERT INTO users (id, phone, created_at, last_login_at) VALUES (?, ?, ?, ?)').run(user.id, phone, now, now)
  return user
}

export async function startSession(userId: string): Promise<void> {
  const token = randomBytes(32).toString('base64url')
  const expires = Date.now() + SESSION_DAYS * 86_400_000
  const db = getDb()
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(sha(token), userId, expires)
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now())
  const proto = (await headers()).get('x-forwarded-proto')
  ;(await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: proto === 'https',
    path: '/',
    expires: new Date(expires),
  })
}

export async function endSession(): Promise<void> {
  const jar = await cookies()
  const token = jar.get(SESSION_COOKIE)?.value
  if (token) getDb().prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha(token))
  jar.delete(SESSION_COOKIE)
}

export async function currentUser(): Promise<SessionUser | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value
  if (!token) return null
  const row = getDb()
    .prepare('SELECT u.id, u.phone, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?')
    .get(sha(token)) as (SessionUser & { expires_at: number }) | undefined
  if (!row || row.expires_at < Date.now()) return null
  return { id: row.id, phone: row.phone }
}

/** For route handlers: the signed-in user, or a 401 response to return as is. */
export async function requireUser(): Promise<SessionUser | NextResponse> {
  const user = await currentUser()
  return user ?? NextResponse.json({ error: '请先登录' }, { status: 401 })
}

export async function clientIp(): Promise<string> {
  const h = await headers()
  return h.get('x-real-ip') || h.get('x-forwarded-for')?.split(',')[0].trim() || 'unknown'
}
