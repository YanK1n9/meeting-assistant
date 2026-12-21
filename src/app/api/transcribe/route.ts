import { NextResponse } from 'next/server'
import { requireUser } from '@/lib/server/auth'
import { transcribeWav, ProviderError } from '@/lib/ai/providers'

export const runtime = 'nodejs'

// The browser sends 16 kHz mono WAV chunks of at most 120 s (~3.84 MB).
const MAX_BYTES = 4 * 1024 * 1024

export async function POST(req: Request) {
  const user = await requireUser()
  if (user instanceof NextResponse) return user
  let form: FormData
  try {
    form = await req.formData()
  } catch {
    return NextResponse.json({ error: '请求格式应为 multipart/form-data' }, { status: 400 })
  }
  const audio = form.get('audio')
  if (!(audio instanceof Blob)) {
    return NextResponse.json({ error: '缺少 audio 字段' }, { status: 400 })
  }
  if (audio.size === 0 || audio.size > MAX_BYTES) {
    return NextResponse.json({ error: '音频分片大小应在 0–4 MB 之间' }, { status: 413 })
  }
  const bytes = await audio.arrayBuffer()
  const header = new TextDecoder().decode(bytes.slice(0, 12))
  if (!header.startsWith('RIFF') || !header.endsWith('WAVE')) {
    return NextResponse.json({ error: '只接受 WAV 分片' }, { status: 415 })
  }

  try {
    const text = await transcribeWav(bytes)
    return NextResponse.json({ text })
  } catch (err) {
    if (err instanceof ProviderError) return NextResponse.json({ error: err.message }, { status: err.status })
    console.error('[transcribe]', err)
    return NextResponse.json({ error: '语音识别失败' }, { status: 500 })
  }
}
