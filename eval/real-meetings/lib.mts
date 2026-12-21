// Pure helpers for the real-meeting evaluation: data-location guard, transcript chunking,
// metric aggregation, audit sampling and Cohen's kappa. No network, no file writes.
import { resolve, relative, isAbsolute } from 'node:path'

// ---------- data stays outside the repository ----------

/**
 * Recordings, transcripts and human minutes must never be inside the git checkout.
 * Returns the resolved data directory or throws.
 */
export function checkDataDir(dataDir: string | undefined, repoRoot: string): string {
  if (!dataDir) throw new Error('set MEETING_EVAL_DATA to a directory OUTSIDE the repository (e.g. an encrypted folder)')
  const abs = resolve(dataDir)
  const rel = relative(resolve(repoRoot), abs)
  if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) {
    throw new Error(`MEETING_EVAL_DATA (${abs}) is inside the repository; move the data out`)
  }
  return abs
}

// ---------- transcript chunking for the "segmented" strategy ----------

export function splitSentences(text: string): string[] {
  return text.split(/(?<=[。！？!?\n])/).map((s) => s.trim()).filter(Boolean)
}

/** Greedy split at sentence boundaries into chunks of at most `maxChars` (a single long sentence may exceed it). */
export function chunkTranscript(text: string, maxChars: number): string[] {
  const chunks: string[] = []
  let cur = ''
  for (const s of splitSentences(text)) {
    if (cur && cur.length + s.length > maxChars) {
      chunks.push(cur)
      cur = ''
    }
    cur += (cur ? '\n' : '') + s
  }
  if (cur) chunks.push(cur)
  return chunks
}

/** Number sentences so the judge (and prompt v2) can cite evidence as [L12]. */
export function numberLines(text: string): { numbered: string; lines: string[] } {
  const lines = splitSentences(text)
  return { lines, numbered: lines.map((s, i) => `[L${i}] ${s}`).join('\n') }
}

// ---------- judge output types ----------

/** One atomic point from the human minutes (the recall denominator). */
export interface HumanPoint {
  id: string
  type: 'decision' | 'action' | 'info'
  text: string
  assignee?: string
  deadline?: string
}

export type Coverage = 'covered' | 'partial' | 'missing'
export type Grounding = 'supported' | 'unsupported' | 'contradicted'

export interface PointJudgement { id: string; coverage: Coverage; claimIds: string[] }
export interface ClaimJudgement { id: string; text: string; section: string; grounding: Grounding; evidence: string[] }
export interface ActionJudgement { pointId: string; aiIndex: number | null; assigneeOk: boolean | null; deadlineOk: boolean | null }

export interface Scores {
  points: number
  recall: number // covered + 0.5 * partial, over points
  recallStrict: number // covered only
  claims: number
  hallucination: number // (unsupported + contradicted) / claims
  contradiction: number
  extraSupported: number // supported claims linked to no human point: things the human notes missed
  actionRecall: number | null
  actionPrecision: number | null
  assigneeAcc: number | null
  deadlineAcc: number | null
}

const ratio = (k: number, n: number): number | null => (n ? k / n : null)

export function scoreMeeting(
  points: HumanPoint[],
  pj: PointJudgement[],
  cj: ClaimJudgement[],
  aj: ActionJudgement[],
  aiActionCount: number,
  aiActionSupported: number,
): Scores {
  const cov = (c: Coverage) => pj.filter((p) => p.coverage === c).length
  const linked = new Set(pj.flatMap((p) => (p.coverage === 'missing' ? [] : p.claimIds)))
  const bad = cj.filter((c) => c.grounding !== 'supported').length
  const matched = aj.filter((a) => a.aiIndex !== null)
  const withAssignee = matched.filter((a) => a.assigneeOk !== null)
  const withDeadline = matched.filter((a) => a.deadlineOk !== null)
  return {
    points: points.length,
    recall: ratio(cov('covered') + 0.5 * cov('partial'), points.length) ?? 0,
    recallStrict: ratio(cov('covered'), points.length) ?? 0,
    claims: cj.length,
    hallucination: ratio(bad, cj.length) ?? 0,
    contradiction: ratio(cj.filter((c) => c.grounding === 'contradicted').length, cj.length) ?? 0,
    extraSupported: cj.filter((c) => c.grounding === 'supported' && !linked.has(c.id)).length,
    actionRecall: ratio(matched.length, aj.length),
    actionPrecision: ratio(aiActionSupported, aiActionCount),
    assigneeAcc: ratio(withAssignee.filter((a) => a.assigneeOk).length, withAssignee.length),
    deadlineAcc: ratio(withDeadline.filter((a) => a.deadlineOk).length, withDeadline.length),
  }
}

/** Micro-average across meetings for the headline rates (weights by points / claims). */
export function pool(scores: Scores[]) {
  const sum = (f: (s: Scores) => number) => scores.reduce((k, s) => k + f(s), 0)
  const P = sum((s) => s.points)
  const C = sum((s) => s.claims)
  return {
    meetings: scores.length,
    points: P,
    claims: C,
    recall: ratio(sum((s) => s.recall * s.points), P),
    recallStrict: ratio(sum((s) => s.recallStrict * s.points), P),
    hallucination: ratio(sum((s) => s.hallucination * s.claims), C),
    contradiction: ratio(sum((s) => s.contradiction * s.claims), C),
    extraSupported: sum((s) => s.extraSupported),
  }
}

/** Wilson 95% interval for k successes out of n, as [lo, hi]. */
export function wilson(k: number, n: number, z = 1.96): [number, number] {
  if (!n) return [0, 1]
  const p = k / n
  const d = 1 + (z * z) / n
  const c = (p + (z * z) / (2 * n)) / d
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d
  return [Math.max(0, c - h), Math.min(1, c + h)]
}

// ---------- human audit ----------

/** Deterministic PRNG so the audit sample is reproducible from the seed. */
export function mulberry32(seed: number) {
  return () => {
    seed |= 0
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Stratified sample: `frac` of each stratum (at least one), reproducible. */
export function sampleStratified<T>(items: T[], stratum: (x: T) => string, frac: number, seed: number): T[] {
  const rand = mulberry32(seed)
  const groups = new Map<string, T[]>()
  for (const x of items) groups.set(stratum(x), [...(groups.get(stratum(x)) ?? []), x])
  const out: T[] = []
  for (const [, g] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
    const arr = [...g]
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1))
      ;[arr[i], arr[j]] = [arr[j], arr[i]]
    }
    out.push(...arr.slice(0, Math.max(1, Math.round(arr.length * frac))))
  }
  return out
}

/** Cohen's kappa for two raters over the same items (any label set). */
export function cohenKappa(a: string[], b: string[]): { kappa: number | null; agreement: number; n: number } {
  if (a.length !== b.length) throw new Error('rater arrays differ in length')
  const n = a.length
  if (!n) return { kappa: null, agreement: 0, n }
  const labels = [...new Set([...a, ...b])]
  const po = a.filter((x, i) => x === b[i]).length / n
  const pe = labels.reduce((k, l) => k + (a.filter((x) => x === l).length / n) * (b.filter((x) => x === l).length / n), 0)
  return { kappa: pe === 1 ? null : (po - pe) / (1 - pe), agreement: po, n }
}

// ---------- CSV (audit sheets are edited in Excel/WPS) ----------

export function toCsv(rows: Record<string, string | number>[]): string {
  if (!rows.length) return ''
  const cols = Object.keys(rows[0])
  const esc = (v: unknown) => {
    const s = String(v ?? '')
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  // BOM so Excel opens UTF-8 Chinese correctly.
  return '﻿' + [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\r\n') + '\r\n'
}

export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let q = false
  const s = text.replace(/^﻿/, '')
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (q) {
      if (ch === '"' && s[i + 1] === '"') { cell += '"'; i++ }
      else if (ch === '"') q = false
      else cell += ch
    } else if (ch === '"') q = true
    else if (ch === ',') { row.push(cell); cell = '' }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++
      row.push(cell); rows.push(row); row = []; cell = ''
    } else cell += ch
  }
  if (cell || row.length) { row.push(cell); rows.push(row) }
  const [head, ...body] = rows.filter((r) => r.some((c) => c !== ''))
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])))
}

// ---------- ASR check and attribution of missed points ----------

export type AsrStatus = 'present' | 'misrecognized' | 'absent'
export interface AsrEntity { text: string; kind: string; result: 'correct' | 'misrecognized' | 'absent'; heard?: string }
export interface AsrPointCheck { id: string; status: AsrStatus; entities: AsrEntity[]; evidence: string[] }

export function asrSummary(checks: AsrPointCheck[]) {
  const ents = checks.flatMap((c) => c.entities)
  const byKind: Record<string, { n: number; correct: number; misrecognized: number }> = {}
  for (const e of ents) {
    const k = (byKind[e.kind] ??= { n: 0, correct: 0, misrecognized: 0 })
    k.n++
    if (e.result === 'correct') k.correct++
    if (e.result === 'misrecognized') k.misrecognized++
  }
  const st = (s: AsrStatus) => checks.filter((c) => c.status === s).length
  return {
    points: checks.length,
    present: st('present'),
    misrecognized: st('misrecognized'),
    absent: st('absent'),
    entities: ents.length,
    entityAccuracy: ents.length ? ents.filter((e) => e.result === 'correct').length / ents.length : null,
    byKind,
  }
}

/**
 * Why was a human point missed (or only partly covered) by the AI minutes?
 *   summarizer  the transcript has it, correctly recognized
 *   asr_error   the transcript has it, but key information was misrecognized
 *   asr_absent  not in the transcript (lost by ASR, or the human minutes added it from outside the meeting)
 */
export function attributeMisses(pj: PointJudgement[], checks: AsrPointCheck[]) {
  const byId = new Map(checks.map((c) => [c.id, c.status]))
  const out = { missed: 0, summarizer: 0, asr_error: 0, asr_absent: 0, unchecked: 0 }
  for (const p of pj) {
    if (p.coverage === 'covered') continue
    out.missed++
    const s = byId.get(p.id)
    if (s === 'present') out.summarizer++
    else if (s === 'misrecognized') out.asr_error++
    else if (s === 'absent') out.asr_absent++
    else out.unchecked++
  }
  return out
}
