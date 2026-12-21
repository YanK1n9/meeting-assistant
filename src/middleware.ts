// Everything except the login page and the auth endpoints needs a session cookie. This only
// checks that the cookie is present; route handlers validate it (see lib/server/auth.ts).
import { NextResponse, type NextRequest } from 'next/server'

const PUBLIC = [/^\/login$/, /^\/api\/auth\/(send-code|verify)$/]

export function middleware(req: NextRequest) {
  const { pathname, search } = req.nextUrl
  if (PUBLIC.some((re) => re.test(pathname))) return NextResponse.next()
  if (req.cookies.get('ma_session')?.value) return NextResponse.next()
  if (pathname.startsWith('/api/')) return NextResponse.json({ error: '请先登录' }, { status: 401 })
  // Relative Location: behind nginx, req.nextUrl's origin is the internal localhost:3000.
  const target = pathname === '/' ? '/login' : `/login?next=${encodeURIComponent(pathname + search)}`
  return new NextResponse(null, { status: 307, headers: { Location: target } })
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
}
