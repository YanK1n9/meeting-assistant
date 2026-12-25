// Everything except the login page and the auth endpoints needs a session cookie. This only
// checks that the cookie is present; route handlers validate it (see lib/server/auth.ts).
import { NextResponse, type NextRequest } from 'next/server'

const PUBLIC = [/^\/login$/, /^\/api\/auth\/(send-code|verify)$/]

// The Location must be absolute (Vercel rejects a relative one with MIDDLEWARE_INVOCATION_FAILED),
// but behind nginx req.nextUrl's origin is the internal localhost:3000, so use the forwarded host.
function publicOrigin(req: NextRequest): string {
  const first = (name: string) => req.headers.get(name)?.split(',')[0].trim()
  const host = first('x-forwarded-host') || first('host')
  if (!host) return req.nextUrl.origin
  const proto = first('x-forwarded-proto') || req.nextUrl.protocol.replace(':', '')
  return `${proto}://${host}`
}

export function middleware(req: NextRequest) {
  const { pathname, search } = req.nextUrl
  if (PUBLIC.some((re) => re.test(pathname))) return NextResponse.next()
  if (req.cookies.get('ma_session')?.value) return NextResponse.next()
  if (pathname.startsWith('/api/')) return NextResponse.json({ error: '请先登录' }, { status: 401 })
  const target = pathname === '/' ? '/login' : `/login?next=${encodeURIComponent(pathname + search)}`
  return NextResponse.redirect(new URL(target, publicOrigin(req)), 307)
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
}
