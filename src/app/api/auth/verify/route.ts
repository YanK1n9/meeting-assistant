import { NextResponse } from 'next/server'
import { normalizeMainlandPhone, maskPhone } from '@/lib/phone'
import { verifyCode, SmsError } from '@/lib/server/sms'
import { findOrCreateUser, startSession } from '@/lib/server/auth'

export const runtime = 'nodejs'

/** Sign in, registering the number on first use. */
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}))
  const phone = normalizeMainlandPhone(body?.phone)
  const code = typeof body?.code === 'string' ? body.code.trim() : ''
  if (!phone) return NextResponse.json({ error: '目前仅支持中国大陆手机号' }, { status: 400 })
  if (!/^\d{4,8}$/.test(code)) return NextResponse.json({ error: '请输入短信验证码' }, { status: 400 })
  try {
    await verifyCode(phone, code)
  } catch (err) {
    if (err instanceof SmsError) return NextResponse.json({ error: err.message }, { status: err.status })
    console.error('[auth] verify failed:', err)
    return NextResponse.json({ error: '登录失败' }, { status: 500 })
  }
  const user = findOrCreateUser(phone)
  await startSession(user.id)
  return NextResponse.json({ ok: true, user: { phone: maskPhone(user.phone) } })
}
