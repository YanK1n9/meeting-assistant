// Client-side view of the signed-in user's data (see /api/store). The whole store is loaded
// once after login (AppShell), so reads stay synchronous like the localStorage calls they
// replace; writes update the cache immediately and are sent to the server in order.
'use client'

type Listener = (error: string | null) => void

let cache: Record<string, unknown> | null = null
let queue: Promise<void> = Promise.resolve()
const listeners = new Set<Listener>()

export async function loadStore(): Promise<void> {
  const res = await fetch('/api/store', { cache: 'no-store' })
  if (res.status === 401) throw new UnauthorizedError()
  if (!res.ok) throw new Error('加载数据失败')
  cache = (await res.json()).items ?? {}
}

export function clearStore() {
  cache = null
}

export class UnauthorizedError extends Error {
  constructor() {
    super('请先登录')
  }
}

export function kvGet<T>(key: string): T | null {
  if (!cache) return null
  return (key in cache ? (cache[key] as T) : null)
}

export function kvKeys(prefix = ''): string[] {
  return cache ? Object.keys(cache).filter((k) => k.startsWith(prefix)) : []
}

function send(method: 'PUT' | 'DELETE', body: unknown) {
  queue = queue.then(async () => {
    try {
      const res = await fetch('/api/store', {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (res.status === 401) {
        window.location.href = '/login'
        return
      }
      if (!res.ok) {
        const msg = (await res.json().catch(() => ({})))?.error || '保存失败'
        listeners.forEach((l) => l(msg))
      } else {
        listeners.forEach((l) => l(null))
      }
    } catch {
      listeners.forEach((l) => l('网络错误，修改未保存'))
    }
  })
  return queue
}

export function kvSet(key: string, value: unknown): Promise<void> {
  if (cache) cache[key] = value
  return send('PUT', { key, value })
}

export function kvRemove(key: string): Promise<void> {
  if (cache) delete cache[key]
  return send('DELETE', { key })
}

/** Subscribe to save results: called with an error message, or null after a successful save. */
export function onSaveResult(l: Listener): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}
