import { NextResponse } from 'next/server'
import { currentUser } from '@/lib/server/auth'
import { maskPhone } from '@/lib/phone'

export const runtime = 'nodejs'

export async function GET() {
  const user = await currentUser()
  if (!user) return NextResponse.json({ error: '请先登录' }, { status: 401 })
  return NextResponse.json({ user: { phone: maskPhone(user.phone) } })
}
