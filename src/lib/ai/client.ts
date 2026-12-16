// Browser-side helpers: decode any audio the browser can play, resample to 16 kHz mono,
// split into WAV chunks, and call the server routes.
import { ASR_SAMPLE_RATE, CHUNK_SECONDS, encodeWav, splitSamples } from './wav'
import type { GeneratedMinutes, MeetingContext } from './minutes'
import type { GuardReport } from './guard'

/** Decode an audio file and return 16 kHz mono WAV chunks of at most CHUNK_SECONDS each. */
export async function audioFileToWavChunks(file: Blob): Promise<Blob[]> {
  const encoded = await file.arrayBuffer()
  const ctx = new AudioContext()
  let decoded: AudioBuffer
  try {
    decoded = await ctx.decodeAudioData(encoded)
  } catch {
    throw new Error('无法解码该音频文件，请换用 mp3、wav、m4a 或 webm 格式')
  } finally {
    void ctx.close()
  }

  // Mix down to mono and resample in one pass.
  const frames = Math.ceil(decoded.duration * ASR_SAMPLE_RATE)
  if (frames === 0) throw new Error('音频为空')
  const offline = new OfflineAudioContext(1, frames, ASR_SAMPLE_RATE)
  const source = offline.createBufferSource()
  source.buffer = decoded
  source.connect(offline.destination)
  source.start()
  const rendered = await offline.startRendering()

  return splitSamples(rendered.getChannelData(0), ASR_SAMPLE_RATE, CHUNK_SECONDS).map(
    (chunk) => new Blob([encodeWav(chunk, ASR_SAMPLE_RATE)], { type: 'audio/wav' }),
  )
}

async function readError(res: Response): Promise<string> {
  try {
    const body = await res.json()
    if (typeof body?.error === 'string') return body.error
  } catch {
    // fall through
  }
  return `请求失败（${res.status}）`
}

/**
 * Transcribe an audio file chunk by chunk. Chunks are sent sequentially so the
 * transcript stays in order and progress can be reported.
 */
export async function transcribeAudio(
  file: Blob,
  onProgress?: (done: number, total: number) => void,
): Promise<string> {
  const chunks = await audioFileToWavChunks(file)
  const parts: string[] = []
  onProgress?.(0, chunks.length)
  for (let i = 0; i < chunks.length; i++) {
    const form = new FormData()
    form.append('audio', chunks[i], `chunk_${i}.wav`)
    const res = await fetch('/api/transcribe', { method: 'POST', body: form })
    if (!res.ok) throw new Error(`第 ${i + 1}/${chunks.length} 段识别失败：${await readError(res)}`)
    const { text } = await res.json()
    if (text) parts.push(text)
    onProgress?.(i + 1, chunks.length)
  }
  return parts.join('\n')
}

export async function requestMinutes(
  meeting: MeetingContext,
  transcript: string,
): Promise<GeneratedMinutes & { guard: GuardReport; generatedAt: string }> {
  const res = await fetch('/api/minutes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ meeting, transcript }),
  })
  if (!res.ok) throw new Error(await readError(res))
  const { minutes } = await res.json()
  return minutes
}
