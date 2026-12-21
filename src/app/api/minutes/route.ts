import { NextResponse } from 'next/server'
import { requireUser } from '@/lib/server/auth'
import { generateGuardedMinutes, ProviderError } from '@/lib/ai/providers'
import { MAX_TRANSCRIPT_CHARS, type MeetingContext } from '@/lib/ai/minutes'

export const runtime = 'nodejs'
export const maxDuration = 60

export async function POST(req: Request) {
  const user = await requireUser()
  if (user instanceof NextResponse) return user
  let body: any
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: '请求体应为 JSON' }, { status: 400 })
  }

  const transcript = typeof body?.transcript === 'string' ? body.transcript.trim() : ''
  if (!transcript) return NextResponse.json({ error: '转写稿为空' }, { status: 400 })
  if (transcript.length > MAX_TRANSCRIPT_CHARS) {
    return NextResponse.json({ error: `转写稿超过 ${MAX_TRANSCRIPT_CHARS} 字` }, { status: 413 })
  }

  const m = body?.meeting ?? {}
  const meeting: MeetingContext = {
    title: typeof m.title === 'string' && m.title.trim() ? m.title.trim().slice(0, 200) : '未命名会议',
    meetingType: typeof m.meetingType === 'string' ? m.meetingType.slice(0, 50) : null,
    scheduledAt: typeof m.scheduledAt === 'string' ? m.scheduledAt.slice(0, 40) : null,
    attendees: Array.isArray(m.attendees)
      ? m.attendees.filter((a: unknown): a is string => typeof a === 'string').slice(0, 50)
      : [],
  }

  try {
    const { minutes, guard } = await generateGuardedMinutes(meeting, transcript)
    return NextResponse.json({ minutes: { ...minutes, guard, generatedAt: new Date().toISOString() } })
  } catch (err) {
    if (err instanceof ProviderError) return NextResponse.json({ error: err.message }, { status: err.status })
    console.error('[minutes]', err)
    return NextResponse.json({ error: '纪要生成失败' }, { status: 500 })
  }
}
