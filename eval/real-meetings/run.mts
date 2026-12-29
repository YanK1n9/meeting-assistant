// Real-meeting evaluation: AI minutes vs. human minutes, with every extra AI statement checked
// against the transcript. See README.md in this folder.
//
// All meeting data lives OUTSIDE the repository, in $MEETING_EVAL_DATA:
//   meetings/<id>/meta.json            {"title","date":"2026-11-03T14:00","attendees":[...]}
//   meetings/<id>/audio.(m4a|mp3|wav)  optional, for the asr step
//   meetings/<id>/human_minutes.md     the minutes written at the time
//   meetings/<id>/transcripts/<asr>.txt  produced by `asr`, or dropped in by hand (e.g. local.txt from FunASR)
//   meetings/<id>/points.json          produced by `points`, then reviewed by hand
//   runs/<variant>/<id>.json, <id>.judge.json
//   audit/  report.md
//
//   node eval/real-meetings/run.mts <step> [options]
//   steps: init | asr | points | asr-check | generate | judge | audit-export | audit-score | report
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { parseMinutes, type GeneratedMinutes, type MeetingContext } from '../../src/lib/ai/minutes.ts'
import {
  checkDataDir, chunkTranscript, numberLines, scoreMeeting, pool as poolScores, wilson, sampleStratified, cohenKappa, toCsv, parseCsv,
  asrSummary, attributeMisses, type AsrPointCheck,
  type HumanPoint, type PointJudgement, type ClaimJudgement, type ActionJudgement, type Scores, type Grounding, type Coverage,
} from './lib.mts'
import {
  generationMessages, mergeMessages, extractPointsMessages, extractClaimsMessages, groundMessages, coverageMessages, structuredClaims, asrCheckMessages, type PromptVersion,
} from './prompts.mts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '..', '..')
const envFile = join(REPO, '.env.local')
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '')
  }
}

// ---------- args ----------
const [step, ...rest] = process.argv.slice(2)
const opt = (name: string, dflt: string) => {
  const i = rest.indexOf(`--${name}`)
  return i >= 0 ? rest[i + 1] : dflt
}
const flag = (name: string) => rest.includes(`--${name}`)
const list = (name: string, dflt: string) => opt(name, dflt).split(',').map((s) => s.trim()).filter(Boolean)

const DATA = checkDataDir(process.env.MEETING_EVAL_DATA, REPO)
const P = {
  meetings: join(DATA, 'meetings'),
  m: (id: string, ...f: string[]) => join(DATA, 'meetings', id, ...f),
  run: (variant: string, ...f: string[]) => join(DATA, 'runs', variant, ...f),
  audit: (...f: string[]) => join(DATA, 'audit', ...f),
}
const readJson = (f: string) => JSON.parse(readFileSync(f, 'utf8'))
const writeJson = (f: string, v: unknown) => {
  mkdirSync(dirname(f), { recursive: true })
  writeFileSync(f, JSON.stringify(v, null, 2))
}
const meetingIds = () => {
  const only = opt('meetings', '')
  const all = existsSync(P.meetings) ? readdirSync(P.meetings).filter((d) => existsSync(P.m(d, 'meta.json'))).sort() : []
  return only ? all.filter((d) => only.split(',').includes(d)) : all
}
const meetingCtx = (id: string): MeetingContext => {
  const meta = readJson(P.m(id, 'meta.json'))
  return { title: meta.title ?? id, meetingType: meta.type ?? null, scheduledAt: meta.date ?? null, attendees: meta.attendees ?? [] }
}

// ---------- models ----------
interface Model { name: string; url: string; key?: string; model: string }
const bailian = (model: string): Model => ({ name: model, url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', key: 'DASHSCOPE_API_KEY', model })
const MODELS: Record<string, () => Model> = {
  'deepseek-flash': () => ({ name: 'deepseek-flash', url: 'https://api.deepseek.com/chat/completions', key: 'DEEPSEEK_API_KEY', model: 'deepseek-flash' }),
  'qwen-plus': () => bailian('qwen-plus'),
  // Alibaba Cloud Model Studio (Bailian), same endpoint and key. Free quota per model is about 1M tokens.
  'qwen4-max': () => bailian('qwen4-max'), // default judge: different model from those under test
  'glm-5.4': () => bailian('glm-5.4'), // cross-check judge from another model family
  'kimi-k3.1-pro': () => bailian('kimi-k3.1-pro'),
  'qwen4-35b-a3b': () => bailian('qwen4-35b-a3b'), // open-weight: stand-in for a local deployment
  'deepseek-v4.1-flash': () => bailian(process.env.BAILIAN_DEEPSEEK_MODEL ?? 'deepseek-v4.1-flash-1214'),
  // Any OpenAI-compatible server on the lab machine (vLLM, Ollama, ...). Nothing leaves the network.
  local: () => ({ name: 'local', url: `${process.env.LOCAL_LLM_URL?.replace(/\/$/, '') ?? 'http://localhost:11434/v1'}/chat/completions`, key: process.env.LOCAL_LLM_KEY ? 'LOCAL_LLM_KEY' : undefined, model: process.env.LOCAL_LLM_MODEL ?? 'qwen2.5:14b' }),
}
const getModel = (n: string) => {
  if (!MODELS[n]) throw new Error(`unknown model ${n}; known: ${Object.keys(MODELS).join(', ')}`)
  return MODELS[n]()
}

interface CallLog { ms: number; promptTokens: number; completionTokens: number }
async function chat(model: Model, messages: unknown[], log: CallLog[], opts: { temperature?: number; maxTokens?: number } = {}): Promise<{ content: string; finish: string }> {
  const key = model.key ? process.env[model.key] : undefined
  if (model.key && !key) throw new Error(`missing ${model.key}`)
  for (let attempt = 0; attempt < 3; attempt++) {
    const t0 = Date.now()
    const res = await fetch(model.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({ model: model.model, messages, response_format: { type: 'json_object' }, max_tokens: opts.maxTokens ?? 16000, ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}) }),
      signal: AbortSignal.timeout(300_000),
    }).catch(() => null)
    if (res?.ok) {
      const j = await res.json()
      log.push({ ms: Date.now() - t0, promptTokens: j?.usage?.prompt_tokens ?? 0, completionTokens: j?.usage?.completion_tokens ?? 0 })
      const c = j?.choices?.[0]
      if (typeof c?.message?.content === 'string' && c.message.content.trim()) return { content: c.message.content, finish: c.finish_reason ?? '' }
    } else if (res && res.status !== 429 && res.status < 500) {
      throw new Error(`${model.name} HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`)
    }
    await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)))
  }
  throw new Error(`${model.name}: no usable response after retries`)
}

/** Call and JSON-parse, one retry on invalid JSON. Reports whether the first attempt parsed. */
async function chatJson<T>(model: Model, messages: unknown[], log: CallLog[], parse: (raw: string) => T, opts = {}): Promise<{ value: T; raw: string; firstTry: boolean }> {
  let lastErr: unknown
  for (let attempt = 0; attempt < 2; attempt++) {
    const { content, finish } = await chat(model, messages, log, opts)
    try {
      if (finish === 'length') throw new Error('output truncated')
      return { value: parse(content), raw: content, firstTry: attempt === 0 }
    } catch (err) {
      lastErr = err
    }
  }
  throw lastErr
}

const CONCURRENCY = Number(opt('concurrency', '4'))
async function runPool<T>(items: T[], fn: (x: T) => Promise<void>) {
  const queue = [...items]
  let done = 0
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
    while (queue.length) {
      const x = queue.shift()!
      try {
        await fn(x)
      } catch (err) {
        console.error('  failed:', JSON.stringify(x).slice(0, 120), '-', String(err).slice(0, 200))
      }
      console.log(`  ${++done}/${items.length}`)
    }
  }))
}

// ---------- steps ----------

function init() {
  const ex = P.m('example-001')
  mkdirSync(join(ex, 'transcripts'), { recursive: true })
  if (!existsSync(join(ex, 'meta.json'))) {
    writeJson(join(ex, 'meta.json'), { title: '组会', date: '2026-11-03T14:00', attendees: ['参会人A', '参会人B'], consent: '记录同意方式与日期' })
    writeFileSync(join(ex, 'human_minutes.md'), '# 当时的人工纪要粘贴在这里\n')
  }
  console.log(`data directory ready: ${DATA}\none folder per meeting under meetings/, see example-001/`)
}

/** Cloud ASR (qwen3-asr-flash) in 120 s chunks; needs ffmpeg. For local ASR, write transcripts/<engine>.txt yourself. */
async function asr() {
  const engine = 'qwen3-asr'
  const key = process.env.DASHSCOPE_API_KEY
  if (!key) throw new Error('missing DASHSCOPE_API_KEY')
  for (const id of meetingIds()) {
    const out = P.m(id, 'transcripts', `${engine}.txt`)
    if (existsSync(out) && !flag('force')) continue
    const meta = readJson(P.m(id, 'meta.json'))
    if (!meta.consent) { console.log(`${id}: skipped, meta.json has no "consent" field (cloud ASR sends the audio to Alibaba Cloud)`); continue }
    const audio = readdirSync(P.m(id)).find((f) => /^audio\.(m4a|mp3|wav|aac|flac|ogg|webm|mp4)$/i.test(f))
    if (!audio) { console.log(`${id}: no audio file`); continue }
    const tmp = join(tmpdir(), `mtg-asr-${id}-${Date.now()}`)
    mkdirSync(tmp)
    try {
      execFileSync('ffmpeg', ['-loglevel', 'error', '-i', P.m(id, audio), '-ac', '1', '-ar', '16000', '-f', 'segment', '-segment_time', '120', join(tmp, '%04d.wav')])
      const parts = readdirSync(tmp).sort()
      const texts: string[] = []
      const t0 = Date.now()
      for (const f of parts) {
        const wav = readFileSync(join(tmp, f))
        const res = await fetch('https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
          body: JSON.stringify({ model: 'qwen3-asr-flash', messages: [{ role: 'user', content: [{ type: 'input_audio', input_audio: { data: `data:audio/wav;base64,${wav.toString('base64')}` } }] }], asr_options: { enable_itn: true } }),
          signal: AbortSignal.timeout(120_000),
        })
        if (!res.ok) throw new Error(`ASR HTTP ${res.status}`)
        texts.push(((await res.json())?.choices?.[0]?.message?.content ?? '').trim())
        process.stdout.write(`\r${id}: ${texts.length}/${parts.length} chunks`)
      }
      writeFileSync(out, texts.join('\n'))
      writeJson(P.m(id, 'transcripts', `${engine}.meta.json`), { chunks: parts.length, audioSeconds: parts.length * 120, ms: Date.now() - t0 })
      console.log()
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  }
}

const judgeModel = () => getModel(opt('judge', process.env.JUDGE_MODEL ?? 'qwen4-max'))

/** Split each human minutes file into atomic points. Review points.json by hand before judging. */
async function points() {
  const ids = meetingIds().filter((id) => existsSync(P.m(id, 'human_minutes.md')) && (flag('force') || !existsSync(P.m(id, 'points.json'))))
  const model = judgeModel()
  await runPool(ids, async (id) => {
    const log: CallLog[] = []
    const { value } = await chatJson(model, extractPointsMessages(meetingCtx(id), readFileSync(P.m(id, 'human_minutes.md'), 'utf8')), log, (raw) => {
      const pts = JSON.parse(raw)?.points
      if (!Array.isArray(pts) || !pts.length) throw new Error('no points')
      return pts
    }, { temperature: 0 })
    const pts: HumanPoint[] = value.map((p: any, i: number) => ({
      id: `P${i + 1}`,
      type: ['decision', 'action', 'info'].includes(p.type) ? p.type : 'info',
      text: String(p.text ?? ''),
      ...(p.type === 'action' ? { assignee: String(p.assignee ?? '未指定'), deadline: String(p.deadline ?? '未指定') } : {}),
    }))
    writeJson(P.m(id, 'points.json'), { reviewed: false, judge: model.name, points: pts })
    console.log(`${id}: ${pts.length} points`)
  })
  console.log('\nReview each points.json against human_minutes.md, fix it, and set "reviewed": true. `judge` refuses unreviewed files.')
}

/** Check each reviewed human point against the raw transcript: present / misrecognized / absent, plus entity results. */
async function asrCheck() {
  const model = judgeModel()
  const engines = list('asr', 'qwen3-asr')
  const jobs = meetingIds().flatMap((id) => engines.map((asr) => ({ id, asr })))
    .filter(({ id, asr }) => existsSync(P.m(id, 'transcripts', `${asr}.txt`)) && (flag('force') || !existsSync(P.m(id, `asr_check.${asr}.json`))))
  for (const { id } of jobs) {
    const pf = P.m(id, 'points.json')
    if (!existsSync(pf) || !readJson(pf).reviewed) throw new Error(`${id}: points.json missing or not reviewed`)
  }
  await runPool(jobs, async ({ id, asr }) => {
    const pts: HumanPoint[] = readJson(P.m(id, 'points.json')).points
    const numbered = numberLines(readFileSync(P.m(id, 'transcripts', `${asr}.txt`), 'utf8').trim()).numbered
    const log: CallLog[] = []
    const got = new Map<string, any>()
    for (let i = 0; i < pts.length; i += BATCH) {
      const r = await chatJson(model, asrCheckMessages(meetingCtx(id), numbered, pts.slice(i, i + BATCH)), log, (raw) => {
        const res = JSON.parse(raw)?.results
        if (!Array.isArray(res)) throw new Error('no results')
        return res
      }, { temperature: 0 })
      for (const x of r.value) got.set(String(x.id), x)
    }
    const checks: AsrPointCheck[] = pts.map((p) => {
      const x = got.get(p.id) ?? {}
      return {
        id: p.id,
        status: ['present', 'misrecognized', 'absent'].includes(x.status) ? x.status : 'absent',
        entities: (Array.isArray(x.entities) ? x.entities : []).map((e: any) => ({
          text: String(e.text ?? ''), kind: String(e.kind ?? 'other'),
          result: ['correct', 'misrecognized', 'absent'].includes(e.result) ? e.result : 'absent',
          ...(e.heard ? { heard: String(e.heard) } : {}),
        })),
        evidence: Array.isArray(x.evidence) ? x.evidence.map(String) : [],
      }
    })
    writeJson(P.m(id, `asr_check.${asr}.json`), { judge: model.name, asr, checks, summary: asrSummary(checks), calls: log })
    const s = asrSummary(checks)
    console.log(`${id} [${asr}]: ${s.present}/${s.misrecognized}/${s.absent} present/misrecognized/absent; entity accuracy ${s.entityAccuracy === null ? '–' : (s.entityAccuracy * 100).toFixed(0) + '%'}`)
  })
}

/**
 * Rough token estimate before spending quota (Chinese text ≈ 1 token per character, plus prompt
 * overhead). Judge input dominates: the numbered transcript is sent once per batch of 25 claims.
 */
function estimate() {
  const variants = Number(opt('variants', '1'))
  const claimsPerMeeting = Number(opt('claims', '60'))
  let gen = 0, judgeTok = 0, asrTok = 0, chars = 0
  const ids = meetingIds()
  for (const id of ids) {
    const tdir = P.m(id, 'transcripts')
    const t = existsSync(tdir) ? readdirSync(tdir).find((f) => f.endsWith('.txt')) : undefined
    const n = t ? readFileSync(join(tdir, t), 'utf8').length : Number(opt('chars', '30000'))
    chars += n
    const pts = existsSync(P.m(id, 'points.json')) ? readJson(P.m(id, 'points.json')).points.length : 30
    const T = n * 1.1 + 1500
    gen += T + 3000
    const batches = Math.ceil(claimsPerMeeting / BATCH)
    judgeTok += batches * (T + 2500) + 6000 /* claims + coverage */
    asrTok += Math.ceil(pts / BATCH) * (T + 3000)
  }
  const M = (x: number) => `${(x / 1e6).toFixed(2)}M`
  console.log(`${ids.length} meetings, ${Math.round(chars / 1000)}k transcript chars, ${variants} variant(s), ~${claimsPerMeeting} AI statements per minutes
  generate:   ${M(gen * variants)}  (per model)
  asr-check:  ${M(asrTok)}  (judge model, once per ASR engine)
  judge:      ${M(judgeTok * variants)}  (judge model)
  judge model total: ${M(asrTok + judgeTok * variants)} (input-dominated; reasoning tokens add some output on top) — free quota is about 1M per model; beyond it is billed unless "用完即停" is on.`)
}

interface GenRecord {
  meeting: string; variant: string; model: string; strategy: string; prompt: PromptVersion; asr: string
  minutes: GeneratedMinutes; raw: string; firstTryParsed: boolean; chunks: number; transcriptChars: number; calls: CallLog[]
}

async function generate() {
  const models = list('models', 'deepseek-flash')
  const strategies = list('strategies', 'whole')
  const prompts = list('prompts', 'v1') as PromptVersion[]
  const asrEngine = opt('asr', 'qwen3-asr')
  const chunkChars = Number(opt('chunk-chars', '8000'))
  const jobs = meetingIds().flatMap((id) => models.flatMap((m) => strategies.flatMap((s) => prompts.map((p) => ({ id, m, s, p })))))
    .filter(({ id }) => existsSync(P.m(id, 'transcripts', `${asrEngine}.txt`)))
  console.log(`${jobs.length} generations`)
  await runPool(jobs, async ({ id, m, s, p }) => {
    const variant = `${m}__${s}__${p}__${asrEngine}`
    const out = P.run(variant, `${id}.json`)
    if (existsSync(out) && !flag('force')) return
    if (m !== 'local' && !readJson(P.m(id, 'meta.json')).consent) throw new Error(`${id}: no consent recorded; only --models local may be used`)
    const model = getModel(m)
    const meeting = meetingCtx(id)
    const plain = readFileSync(P.m(id, 'transcripts', `${asrEngine}.txt`), 'utf8').trim()
    const text = p === 'v2' ? numberLines(plain).numbered : plain
    const log: CallLog[] = []
    let rec: Pick<GenRecord, 'minutes' | 'raw' | 'firstTryParsed' | 'chunks'>
    if (s === 'whole') {
      const r = await chatJson(model, generationMessages(p, meeting, text), log, parseMinutes)
      rec = { minutes: r.value, raw: r.raw, firstTryParsed: r.firstTry, chunks: 1 }
    } else if (s === 'segmented') {
      const chunks = chunkTranscript(text, chunkChars)
      const parts: unknown[] = []
      let firstTry = true
      for (let i = 0; i < chunks.length; i++) {
        const r = await chatJson(model, generationMessages(p, meeting, chunks[i], { i, n: chunks.length }), log, (raw) => { parseMinutes(raw); return JSON.parse(raw) })
        parts.push(r.value)
        firstTry &&= r.firstTry
      }
      const r = chunks.length === 1
        ? { value: parseMinutes(JSON.stringify(parts[0])), raw: JSON.stringify(parts[0]), firstTry: true }
        : await chatJson(model, mergeMessages(p, meeting, parts), log, parseMinutes)
      rec = { minutes: r.value, raw: r.raw, firstTryParsed: firstTry && r.firstTry, chunks: chunks.length }
    } else throw new Error(`unknown strategy ${s}`)
    const full: GenRecord = { meeting: id, variant, model: m, strategy: s, prompt: p, asr: asrEngine, ...rec, transcriptChars: plain.length, calls: log }
    writeJson(out, full)
  })
}

interface JudgeRecord {
  judge: string; points: PointJudgement[]; claims: ClaimJudgement[]; actions: ActionJudgement[]
  aiActionCount: number; aiActionSupported: number; scores: Scores; calls: CallLog[]
}

const BATCH = 25
async function judge() {
  const model = judgeModel()
  const variants = existsSync(join(DATA, 'runs')) ? readdirSync(join(DATA, 'runs')) : []
  const jobs = variants.flatMap((v) => readdirSync(P.run(v)).filter((f) => /^[^.]+\.json$/.test(f)).map((f) => ({ v, id: f.replace(/\.json$/, '') })))
    .filter(({ v, id }) => meetingIds().includes(id) && (flag('force') || !existsSync(P.run(v, `${id}.judge.json`))))
  for (const id of new Set(jobs.map((j) => j.id))) {
    const pf = P.m(id, 'points.json')
    if (!existsSync(pf) || !readJson(pf).reviewed) throw new Error(`${id}: points.json missing or not reviewed`)
  }
  console.log(`${jobs.length} judgements with ${model.name}`)
  await runPool(jobs, async ({ v, id }) => {
    const gen: GenRecord = readJson(P.run(v, `${id}.json`))
    if (gen.model === model.name) console.warn(`  note: ${v} is judged by its own model`)
    const meeting = meetingCtx(id)
    const pts: HumanPoint[] = readJson(P.m(id, 'points.json')).points
    const numbered = numberLines(readFileSync(P.m(id, 'transcripts', `${gen.asr}.txt`), 'utf8').trim()).numbered
    const log: CallLog[] = []
    const opts = { temperature: 0 }

    // claims: structured fields directly, free text via the judge
    const free = await chatJson(model, extractClaimsMessages(gen.minutes), log, (raw) => {
      const c = JSON.parse(raw)?.claims
      if (!Array.isArray(c)) throw new Error('no claims')
      return c
    }, opts)
    const claims = [
      ...structuredClaims(gen.minutes),
      ...free.value.map((c: any, i: number) => ({ id: `S${i + 1}`, section: String(c.section ?? 'summary'), text: String(c.text ?? '') })).filter((c: any) => c.text),
    ]

    // grounding against the transcript, in batches
    const grounded = new Map<string, { grounding: Grounding; evidence: string[] }>()
    for (let i = 0; i < claims.length; i += BATCH) {
      const batch = claims.slice(i, i + BATCH)
      const r = await chatJson(model, groundMessages(meeting, numbered, batch), log, (raw) => {
        const res = JSON.parse(raw)?.results
        if (!Array.isArray(res)) throw new Error('no results')
        return res
      }, opts)
      for (const x of r.value) {
        const g = ['supported', 'unsupported', 'contradicted'].includes(x.grounding) ? x.grounding : 'unsupported'
        grounded.set(String(x.id), { grounding: g, evidence: Array.isArray(x.evidence) ? x.evidence.map(String) : [] })
      }
    }
    const missing = claims.filter((c) => !grounded.has(c.id))
    if (missing.length) throw new Error(`judge skipped claims ${missing.map((c) => c.id).join(',')}`)
    const cj: ClaimJudgement[] = claims.map((c) => ({ ...c, ...grounded.get(c.id)! }))

    // coverage of human points, in batches to avoid output truncation on long meetings
    const COV_BATCH = 40
    const byId = new Map<string, any>()
    for (let i = 0; i < pts.length; i += COV_BATCH) {
      const batch = pts.slice(i, i + COV_BATCH)
      const cov = await chatJson(model, coverageMessages(batch, claims), log, (raw) => {
        const res = JSON.parse(raw)?.results
        if (!Array.isArray(res) || res.length < batch.length) throw new Error('incomplete coverage results')
        return res
      }, opts)
      for (const x of cov.value) byId.set(String(x.id), x)
    }
    const pj: PointJudgement[] = pts.map((p) => {
      const x: any = byId.get(p.id) ?? {}
      return { id: p.id, coverage: (['covered', 'partial', 'missing'].includes(x.coverage) ? x.coverage : 'missing') as Coverage, claimIds: Array.isArray(x.claimIds) ? x.claimIds.map(String) : [] }
    })
    const aj: ActionJudgement[] = pts.filter((p) => p.type === 'action').map((p) => {
      const x: any = byId.get(p.id) ?? {}
      const ai = typeof x.aiAction === 'string' && /^A\d+$/.test(x.aiAction) ? Number(x.aiAction.slice(1)) - 1 : null
      const b = (v: unknown) => (typeof v === 'boolean' ? v : null)
      return { pointId: p.id, aiIndex: ai, assigneeOk: ai === null ? null : b(x.assigneeOk), deadlineOk: ai === null ? null : b(x.deadlineOk) }
    })
    const aiActs = cj.filter((c) => c.section === 'action')
    const aiActionSupported = aiActs.filter((c) => c.grounding === 'supported').length
    const rec: JudgeRecord = {
      judge: model.name, points: pj, claims: cj, actions: aj, aiActionCount: aiActs.length, aiActionSupported,
      scores: scoreMeeting(pts, pj, cj, aj, aiActs.length, aiActionSupported), calls: log,
    }
    writeJson(P.run(v, `${id}.judge.json`), rec)
  })
}

/** Blind audit sheet: the judge's label is kept in a separate key file. */
function auditExport() {
  const frac = Number(opt('frac', '0.2'))
  const seed = Number(opt('seed', '20261218'))
  type Item = { uid: string; kind: 'coverage' | 'grounding'; variant: string; meeting: string; id: string; item: string; context: string; judge: string }
  const items: Item[] = []
  for (const v of readdirSync(join(DATA, 'runs'))) {
    for (const f of readdirSync(P.run(v)).filter((f) => f.endsWith('.judge.json'))) {
      const id = f.replace('.judge.json', '')
      const j: JudgeRecord = readJson(P.run(v, f))
      const gen: GenRecord = readJson(P.run(v, `${id}.json`))
      const pts: HumanPoint[] = readJson(P.m(id, 'points.json')).points
      const { lines } = numberLines(readFileSync(P.m(id, 'transcripts', `${gen.asr}.txt`), 'utf8').trim())
      const claimText = new Map(j.claims.map((c) => [c.id, c.text]))
      for (const p of j.points) {
        const hp = pts.find((x) => x.id === p.id)!
        items.push({ uid: `${v}|${id}|${p.id}`, kind: 'coverage', variant: v, meeting: id, id: p.id, item: hp.text, context: `AI 纪要：${gen.minutes.summary} / 判定引用：${p.claimIds.map((c) => claimText.get(c)).filter(Boolean).join('；')}`, judge: p.coverage })
      }
      for (const c of j.claims) {
        const ev = c.evidence.map((e) => `${e} ${lines[Number(e.replace(/^L/, ''))] ?? ''}`).join(' | ')
        items.push({ uid: `${v}|${id}|${c.id}`, kind: 'grounding', variant: v, meeting: id, id: c.id, item: c.text, context: ev, judge: c.grounding })
      }
    }
  }
  // stratify by kind × judge label so rare labels (contradicted, missing) are audited too
  const sample = sampleStratified(items, (x) => `${x.kind}:${x.judge}`, frac, seed)
  const rows = sample.map((x) => ({ uid: x.uid, kind: x.kind, meeting: x.meeting, item: x.item, context: x.context, human: '', note: '' }))
  mkdirSync(P.audit(), { recursive: true })
  writeFileSync(P.audit('audit.csv'), toCsv(rows))
  writeJson(P.audit('audit_key.json'), Object.fromEntries(sample.map((x) => [x.uid, x.judge])))
  console.log(`${rows.length} of ${items.length} items → ${P.audit('audit.csv')}
Fill "human" without looking at audit_key.json:
  coverage rows: covered / partial / missing   (context lists the AI statements the judge matched; check the full AI minutes in runs/ when needed)
  grounding rows: supported / unsupported / contradicted   (check against meetings/<id>/transcripts/)`)
}

function auditScore() {
  const rows = parseCsv(readFileSync(P.audit('audit.csv'), 'utf8')).filter((r) => r.human.trim())
  const key: Record<string, string> = readJson(P.audit('audit_key.json'))
  const out: string[] = ['| kind | n | raw agreement | Cohen\'s κ |', '|---|---|---|---|']
  const disagreements: string[] = []
  for (const kind of ['coverage', 'grounding']) {
    const r = rows.filter((x) => x.kind === kind)
    const a = r.map((x) => key[x.uid])
    const b = r.map((x) => x.human.trim().toLowerCase())
    const k = cohenKappa(a, b)
    out.push(`| ${kind} | ${k.n} | ${(k.agreement * 100).toFixed(0)}% | ${k.kappa === null ? '–' : k.kappa.toFixed(2)} |`)
    // binary view for grounding: is it a hallucination or not
    if (kind === 'grounding') {
      const kb = cohenKappa(a.map((x) => String(x !== 'supported')), b.map((x) => String(x !== 'supported')))
      out.push(`| grounding (hallucination yes/no) | ${kb.n} | ${(kb.agreement * 100).toFixed(0)}% | ${kb.kappa === null ? '–' : kb.kappa.toFixed(2)} |`)
    }
    r.forEach((x, i) => { if (a[i] !== b[i]) disagreements.push(`- ${kind} ${x.uid}: judge=${a[i]} human=${b[i]} — ${x.item}${x.note ? `（${x.note}）` : ''}`) })
  }
  const text = [...out, '', `Disagreements (${disagreements.length}):`, ...disagreements].join('\n')
  writeFileSync(P.audit('agreement.md'), text + '\n')
  console.log(text)
}

function report() {
  const pct = (x: number | null | undefined) => (x === null || x === undefined ? '–' : `${(x * 100).toFixed(1)}%`)
  const ci = (k: number, n: number) => { const [lo, hi] = wilson(k, n); return `[${(lo * 100).toFixed(0)}, ${(hi * 100).toFixed(0)}]` }
  const rows: string[] = []
  const detail: string[] = []
  for (const v of readdirSync(join(DATA, 'runs')).sort()) {
    const ids = readdirSync(P.run(v)).filter((f) => f.endsWith('.judge.json')).map((f) => f.replace('.judge.json', ''))
    if (!ids.length) continue
    const gens: GenRecord[] = ids.map((id) => readJson(P.run(v, `${id}.json`)))
    const js: JudgeRecord[] = ids.map((id) => readJson(P.run(v, `${id}.judge.json`)))
    const s = poolScores(js.map((j) => j.scores))
    const covered = js.reduce((k, j) => k + j.points.filter((p) => p.coverage === 'covered').length, 0)
    const bad = js.reduce((k, j) => k + j.claims.filter((c) => c.grounding !== 'supported').length, 0)
    const sumA = (f: (j: JudgeRecord) => [number, number]) => { const [k, n] = js.map(f).reduce(([a, b], [c, d]) => [a + c, b + d], [0, 0]); return n ? k / n : null }
    const actRecall = sumA((j) => [j.actions.filter((a) => a.aiIndex !== null).length, j.actions.length])
    const actPrec = sumA((j) => [j.aiActionSupported, j.aiActionCount])
    const assignee = sumA((j) => { const m = j.actions.filter((a) => a.assigneeOk !== null); return [m.filter((a) => a.assigneeOk).length, m.length] })
    const deadline = sumA((j) => { const m = j.actions.filter((a) => a.deadlineOk !== null); return [m.filter((a) => a.deadlineOk).length, m.length] })
    const fmt = gens.filter((g) => g.firstTryParsed).length / gens.length
    const hours = gens.reduce((k, g) => {
      const meta = P.m(g.meeting, 'transcripts', `${g.asr}.meta.json`)
      return k + (existsSync(meta) ? readJson(meta).audioSeconds / 3600 : 0)
    }, 0)
    const ms = gens.reduce((k, g) => k + g.calls.reduce((a, c) => a + c.ms, 0), 0)
    const tok = gens.reduce((k, g) => k + g.calls.reduce((a, c) => a + c.promptTokens + c.completionTokens, 0), 0)
    rows.push(`| ${v.replace(/__/g, ' · ')} | ${s.meetings} | ${pct(s.recall)} | ${pct(s.recallStrict)} ${ci(covered, s.points)} | ${pct(s.hallucination)} ${ci(bad, s.claims)} | ${pct(s.contradiction)} | ${s.extraSupported} | ${pct(actRecall)} / ${pct(actPrec)} | ${pct(assignee)} / ${pct(deadline)} | ${pct(fmt)} | ${hours ? `${(ms / 1000 / hours).toFixed(0)} s` : '–'} | ${hours ? `${Math.round(tok / hours / 1000)}k` : `${Math.round(tok / gens.length / 1000)}k/场`} |`)
    for (const [i, j] of js.entries()) detail.push(`| ${v.replace(/__/g, ' · ')} | ${ids[i]} | ${j.scores.points} | ${pct(j.scores.recall)} | ${j.scores.claims} | ${pct(j.scores.hallucination)} | ${j.scores.extraSupported} |`)
  }
  // ASR quality (per engine) and why points were missed (per variant)
  const asrRows: string[] = []
  const errs: string[] = []
  const engines = new Set<string>()
  for (const id of meetingIds()) for (const f of readdirSync(P.m(id)).filter((f) => /^asr_check\..+\.json$/.test(f))) engines.add(f.slice(10, -5))
  for (const asr of [...engines].sort()) {
    const all = meetingIds().filter((id) => existsSync(P.m(id, `asr_check.${asr}.json`))).flatMap((id) => readJson(P.m(id, `asr_check.${asr}.json`)).checks as AsrPointCheck[])
    const s = asrSummary(all)
    const kinds = Object.entries(s.byKind).sort().map(([k, v]) => `${k} ${v.correct}/${v.n}`).join(', ')
    asrRows.push(`| ${asr} | ${s.points} | ${pct(s.present / s.points)} | ${pct(s.misrecognized / s.points)} | ${pct(s.absent / s.points)} | ${pct(s.entityAccuracy)} | ${kinds} |`)
    for (const c of all) for (const e of c.entities) if (e.result === 'misrecognized' && errs.length < 30) errs.push(`${asr}: ${e.text} → ${e.heard ?? '?'}`)
  }
  const attrRows: string[] = []
  for (const v of readdirSync(join(DATA, 'runs')).sort()) {
    const asr = v.split('__')[3]
    const tot = { missed: 0, summarizer: 0, asr_error: 0, asr_absent: 0, unchecked: 0 }
    for (const f of readdirSync(P.run(v)).filter((f) => f.endsWith('.judge.json'))) {
      const id = f.replace('.judge.json', '')
      const cf = P.m(id, `asr_check.${asr}.json`)
      const a = attributeMisses(readJson(P.run(v, f)).points, existsSync(cf) ? readJson(cf).checks : [])
      for (const k of Object.keys(tot) as (keyof typeof tot)[]) tot[k] += a[k]
    }
    if (tot.missed) attrRows.push(`| ${v.replace(/__/g, ' · ')} | ${tot.missed} | ${tot.summarizer} | ${tot.asr_error} | ${tot.asr_absent} | ${tot.unchecked} |`)
  }

  const judges = new Set<string>()
  for (const v of readdirSync(join(DATA, 'runs'))) for (const f of readdirSync(P.run(v)).filter((f) => f.endsWith('.judge.json'))) judges.add(readJson(P.run(v, f)).judge)
  const agreement = existsSync(P.audit('agreement.md')) ? readFileSync(P.audit('agreement.md'), 'utf8').split('\n\nDisagreements')[0] : '_not run yet_'
  const text = [
    `# Real-meeting evaluation`, '',
    `Judge: ${[...judges].join(', ')}. Recall = covered + ½ partial over human points; strict = covered only. Hallucination = (unsupported + contradicted) / AI statements. Brackets: Wilson 95% interval (items pooled across meetings; meetings are not independent samples). "Extra" = AI statements supported by the transcript but absent from the human minutes.`, '',
    '| variant (model · strategy · prompt · ASR) | meetings | recall | strict recall | hallucination | contradicted | extra | action recall / precision | assignee / deadline correct | JSON first try | latency per audio hour | tokens per audio hour |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|',
    ...rows, '',
    '## Recognition quality (reference: reviewed human points)', '',
    'present = the point is in the transcript with its key information right; misrecognized = there, but a name, number, date or term is wrong; absent = not found. Entity accuracy counts only the entities named in the human minutes, so this is not a character error rate.', '',
    '| ASR | points | present | misrecognized | absent | entity accuracy | by kind (correct/total) |', '|---|---|---|---|---|---|---|',
    ...(asrRows.length ? asrRows : ['| _run asr-check_ | | | | | | |']), '',
    ...(errs.length ? ['Misrecognized entities (first 30, rename before publishing):', '', ...errs.map((e) => `- ${e}`), ''] : []),
    '## Why points were missed', '',
    'Points the minutes missed or only partly covered, by what the ASR check found for them: summarizer = transcript was right, so the minutes step lost it; ASR error = key information misrecognized; ASR absent = not in the transcript (lost by ASR, or added by the note-taker from outside the meeting).', '',
    '| variant | missed or partial | summarizer | ASR error | ASR absent | not checked |', '|---|---|---|---|---|---|',
    ...attrRows, '',
    '## Judge vs. human audit', '', agreement, '',
    '## Per meeting', '', '| variant | meeting | points | recall | AI statements | hallucination | extra |', '|---|---|---|---|---|---|---|', ...detail,
  ].join('\n')
  writeFileSync(join(DATA, 'report.md'), text + '\n')
  console.log(text)
  console.log(`\nwritten to ${join(DATA, 'report.md')}. It contains meeting ids only; rename them before copying anything into the repo.`)
}

const STEPS: Record<string, () => unknown> = { init, estimate, asr, points, 'asr-check': asrCheck, generate, judge, 'audit-export': auditExport, 'audit-score': auditScore, report }
if (!STEPS[step]) {
  console.log(`usage: node eval/real-meetings/run.mts <${Object.keys(STEPS).join('|')}> [--meetings a,b] [--force]
  generate --models deepseek-flash,qwen-plus,local --strategies whole,segmented --prompts v1,v2 --asr qwen3-asr [--chunk-chars 8000]
  estimate [--variants 4] [--claims 60]
  points | asr-check [--asr qwen3-asr,local] | judge [--judge qwen4-max|glm-5.4|kimi-k3.1-pro]
  audit-export [--frac 0.2] [--seed N]`)
  process.exit(1)
}
await STEPS[step]()
