import { NextResponse } from 'next/server'
import { normalizeMainlandPhone } from '@/lib/phone'
import { sendCode, SmsError } from '@/lib/server/sms'
import { clientIp } from '@/lib/server/auth'

export const runtime = 'nodejs'

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}))
  const phone = normalizeMainlandPhone(body?.phone)
  if (!phone) return NextResponse.json({ error: '目前仅支持中国大陆手机号' }, { status: 400 })
  try {
    const retryAfter = await sendCode(phone, await clientIp())
    return NextResponse.json({ ok: true, retryAfter })
  } catch (err) {
    if (err instanceof SmsError) return NextResponse.json({ error: err.message }, { status: err.status })
    console.error('[auth] send-code failed:', err)
    return NextResponse.json({ error: '验证码发送失败' }, { status: 500 })
  }
}
