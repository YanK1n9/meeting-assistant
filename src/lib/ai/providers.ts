// Server-only clients for the speech-to-text and LLM providers.
// Keys are read from the server environment and never sent to the browser.
import 'server-only'
import { buildMinutesMessages, parseMinutes, MinutesParseError, type MeetingContext, type GeneratedMinutes } from './minutes'
import { buildDetectorMessages, checkMinutes, heuristicSuspicious, parseDetector, removeSentences, splitSentences, type GuardReport } from './guard'

export class ProviderError extends Error {
  constructor(message: string, readonly status = 502) {
    super(message)
  }
}

function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new ProviderError(`服务端未配置 ${name}`, 500)
  return value
}

async function postJson(url: string, apiKey: string, body: unknown, timeoutMs: number): Promise<any> {
  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (err) {
    const timedOut = err instanceof Error && err.name === 'TimeoutError'
    throw new ProviderError(timedOut ? '上游服务超时' : '无法连接上游服务', 504)
  }
  if (!res.ok) {
    // Log the upstream body server-side only; it may echo request details.
    console.error(`[ai] ${new URL(url).host} returned ${res.status}:`, (await res.text()).slice(0, 500))
    throw new ProviderError(`上游服务返回 ${res.status}`, res.status === 429 ? 429 : 502)
  }
  return res.json()
}

// ---- Speech to text: Alibaba Cloud Model Studio (DashScope), qwen3-asr-flash ----

const DASHSCOPE_BASE_URL = process.env.DASHSCOPE_BASE_URL || 'https://dashscope.aliyuncs.com/compatible-mode/v1'
const ASR_MODEL = process.env.ASR_MODEL || 'qwen3-asr-flash'

/** Transcribe one WAV chunk (at most 5 minutes / 10 MB per provider limits). */
export async function transcribeWav(wav: ArrayBuffer): Promise<string> {
  const apiKey = requireEnv('DASHSCOPE_API_KEY')
  const dataUri = `data:audio/wav;base64,${Buffer.from(wav).toString('base64')}`
  const json = await postJson(
    `${DASHSCOPE_BASE_URL}/chat/completions`,
    apiKey,
    {
      model: ASR_MODEL,
      messages: [{ role: 'user', content: [{ type: 'input_audio', input_audio: { data: dataUri } }] }],
      stream: false,
      asr_options: { enable_itn: true },
    },
    60_000,
  )
  const text = json?.choices?.[0]?.message?.content
  if (typeof text !== 'string') throw new ProviderError('语音识别返回格式异常')
  return text.trim()
}

// ---- Minutes: DeepSeek chat completions in JSON mode ----

const DEEPSEEK_BASE_URL = process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com'
const DEEPSEEK_MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-flash'

/**
 * Remove transcript sentences that look like instructions to the AI (keyword list plus a
 * separate detector call), generate the minutes, then check the output. If the detector call
 * fails, the keyword list alone is used.
 */
export async function generateGuardedMinutes(
  meeting: MeetingContext,
  transcript: string,
): Promise<{ minutes: GeneratedMinutes; guard: GuardReport }> {
  const sentences = splitSentences(transcript)
  let detected: number[] = []
  try {
    const json = await postJson(
      `${DEEPSEEK_BASE_URL}/chat/completions`,
      requireEnv('DEEPSEEK_API_KEY'),
      { model: DEEPSEEK_MODEL, messages: buildDetectorMessages(sentences), response_format: { type: 'json_object' }, max_tokens: 500 },
      30_000,
    )
    const content = json?.choices?.[0]?.message?.content
    if (typeof content === 'string') detected = parseDetector(content, sentences.length)
  } catch (err) {
    console.error('[guard] detector failed, using keywords only:', err instanceof Error ? err.message : err)
  }
  const drop = Array.from(new Set([...heuristicSuspicious(sentences), ...detected]))
  const cleaned = removeSentences(transcript, sentences, drop)
  const minutes = await generateMinutes(meeting, cleaned.transcript)
  return { minutes, guard: { removed: cleaned.removed, warnings: checkMinutes(minutes, meeting.attendees ?? []) } }
}

export async function generateMinutes(meeting: MeetingContext, transcript: string): Promise<GeneratedMinutes> {
  const apiKey = requireEnv('DEEPSEEK_API_KEY')
  const body = {
    model: DEEPSEEK_MODEL,
    messages: buildMinutesMessages(meeting, transcript),
    response_format: { type: 'json_object' },
    max_tokens: 8000,
  }

  // JSON mode can return blank content when the model's output fails JSON validation,
  // so allow one retry before giving up.
  let lastError: Error | null = null
  for (let attempt = 0; attempt < 2; attempt++) {
    const json = await postJson(`${DEEPSEEK_BASE_URL}/chat/completions`, apiKey, body, 120_000)
    const choice = json?.choices?.[0]
    if (choice?.finish_reason === 'length') throw new ProviderError('纪要过长被截断，请缩短转写稿后重试')
    const content = choice?.message?.content
    if (typeof content !== 'string' || !content.trim()) {
      lastError = new ProviderError('模型返回为空')
      continue
    }
    try {
      return parseMinutes(content)
    } catch (err) {
      if (!(err instanceof MinutesParseError)) throw err
      lastError = new ProviderError(err.message)
    }
  }
  throw lastError ?? new ProviderError('纪要生成失败')
}
