// Per-user key-value store backing everything the app used to keep in localStorage.
//   GET                      → { items: { key: value } }
//   PUT    { key, value }    → upsert (value is any JSON)
//   DELETE { key }           → remove
import { NextResponse } from 'next/server'
import { getDb } from '@/lib/server/db'
import { requireUser } from '@/lib/server/auth'

export const runtime = 'nodejs'

const KEY_RE = /^[\w.:-]{1,200}$/
const MAX_VALUE_BYTES = 8 * 1024 * 1024
const MAX_TOTAL_BYTES = 200 * 1024 * 1024

export async function GET() {
  const user = await requireUser()
  if (user instanceof NextResponse) return user
  const rows = getDb().prepare('SELECT key, value FROM kv WHERE user_id = ?').all(user.id) as { key: string; value: string }[]
  const items: Record<string, unknown> = {}
  for (const r of rows) {
    try {
      items[r.key] = JSON.parse(r.value)
    } catch {
      // skip corrupt rows
    }
  }
  return NextResponse.json({ items })
}

export async function PUT(req: Request) {
  const user = await requireUser()
  if (user instanceof NextResponse) return user
  const body = await req.json().catch(() => null)
  const key = body?.key
  if (typeof key !== 'string' || !KEY_RE.test(key) || !('value' in (body ?? {}))) {
    return NextResponse.json({ error: '请求格式错误' }, { status: 400 })
  }
  const value = JSON.stringify(body.value)
  if (Buffer.byteLength(value) > MAX_VALUE_BYTES) return NextResponse.json({ error: '内容过大（单项上限 8 MB）' }, { status: 413 })
  const db = getDb()
  const total = db.prepare('SELECT COALESCE(SUM(LENGTH(value)), 0) AS n FROM kv WHERE user_id = ? AND key != ?').get(user.id, key) as { n: number }
  if (total.n + value.length > MAX_TOTAL_BYTES) return NextResponse.json({ error: '存储空间已满（上限 200 MB）' }, { status: 413 })
  db.prepare('INSERT INTO kv (user_id, key, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
    .run(user.id, key, value, new Date().toISOString())
  return NextResponse.json({ ok: true })
}

export async function DELETE(req: Request) {
  const user = await requireUser()
  if (user instanceof NextResponse) return user
  const body = await req.json().catch(() => null)
  if (typeof body?.key !== 'string') return NextResponse.json({ error: '请求格式错误' }, { status: 400 })
  getDb().prepare('DELETE FROM kv WHERE user_id = ? AND key = ?').run(user.id, body.key)
  return NextResponse.json({ ok: true })
}
