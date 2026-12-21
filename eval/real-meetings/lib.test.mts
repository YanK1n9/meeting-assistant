import { describe, it, expect } from 'vitest'
import { join } from 'node:path'
import { checkDataDir, chunkTranscript, numberLines, scoreMeeting, pool, wilson, sampleStratified, cohenKappa, toCsv, parseCsv, type HumanPoint } from './lib.mts'

describe('checkDataDir', () => {
  const repo = join('/tmp', 'repo')
  it('rejects a missing value or a path inside the repo', () => {
    expect(() => checkDataDir(undefined, repo)).toThrow()
    expect(() => checkDataDir(repo, repo)).toThrow()
    expect(() => checkDataDir(join(repo, 'data'), repo)).toThrow()
  })
  it('accepts a sibling directory', () => {
    expect(checkDataDir(join('/tmp', 'repo-data'), repo)).toContain('repo-data')
  })
})

describe('chunkTranscript', () => {
  it('splits at sentence ends and keeps all text', () => {
    const t = '第一句话。第二句话！第三句话？第四句。'
    const chunks = chunkTranscript(t, 10)
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.join('').replace(/\n/g, '')).toBe(t)
    expect(chunks.every((c) => !c.startsWith('话'))).toBe(true)
  })
  it('numbers lines', () => {
    expect(numberLines('甲。乙。').numbered).toBe('[L0] 甲。\n[L1] 乙。')
  })
})

describe('scoreMeeting', () => {
  const pts: HumanPoint[] = [
    { id: 'P1', type: 'info', text: 'a' },
    { id: 'P2', type: 'action', text: 'b', assignee: '张三', deadline: '2026-12-23' },
    { id: 'P3', type: 'decision', text: 'c' },
    { id: 'P4', type: 'info', text: 'd' },
  ]
  const s = scoreMeeting(
    pts,
    [
      { id: 'P1', coverage: 'covered', claimIds: ['S1'] },
      { id: 'P2', coverage: 'covered', claimIds: ['A1'] },
      { id: 'P3', coverage: 'partial', claimIds: ['D1'] },
      { id: 'P4', coverage: 'missing', claimIds: [] },
    ],
    [
      { id: 'S1', text: '', section: 'summary', grounding: 'supported', evidence: [] },
      { id: 'A1', text: '', section: 'action', grounding: 'supported', evidence: [] },
      { id: 'D1', text: '', section: 'decision', grounding: 'contradicted', evidence: [] },
      { id: 'S2', text: '', section: 'discussion', grounding: 'supported', evidence: [] },
      { id: 'S3', text: '', section: 'discussion', grounding: 'unsupported', evidence: [] },
    ],
    [{ pointId: 'P2', aiIndex: 0, assigneeOk: true, deadlineOk: false }],
    1,
    1,
  )
  it('computes recall with half credit for partial', () => {
    expect(s.recall).toBeCloseTo(2.5 / 4)
    expect(s.recallStrict).toBeCloseTo(0.5)
  })
  it('counts unsupported and contradicted as hallucination, and extra supported claims', () => {
    expect(s.hallucination).toBeCloseTo(2 / 5)
    expect(s.contradiction).toBeCloseTo(1 / 5)
    expect(s.extraSupported).toBe(1) // S2: supported, not linked to any human point
  })
  it('scores action items', () => {
    expect(s.actionRecall).toBe(1)
    expect(s.assigneeAcc).toBe(1)
    expect(s.deadlineAcc).toBe(0)
  })
  it('pools by points and claims', () => {
    const p = pool([s, { ...s, points: 0, claims: 5, hallucination: 0, recall: 0, recallStrict: 0 }])
    expect(p.recall).toBeCloseTo(2.5 / 4)
    expect(p.hallucination).toBeCloseTo(2 / 10)
  })
})

describe('statistics', () => {
  it('wilson interval contains the point estimate', () => {
    const [lo, hi] = wilson(10, 100)
    expect(lo).toBeLessThan(0.1)
    expect(hi).toBeGreaterThan(0.1)
    expect(wilson(0, 0)).toEqual([0, 1])
  })
  it('kappa: perfect, chance-level, and known value', () => {
    expect(cohenKappa(['a', 'b', 'a'], ['a', 'b', 'a']).kappa).toBe(1)
    // po = 0.7, pe = 0.7·0.6 + 0.3·0.4 = 0.54 → κ = 0.16 / 0.46
    const a = [...Array(25).fill('y'), ...Array(10).fill('y'), ...Array(5).fill('n'), ...Array(10).fill('n')]
    const b = [...Array(25).fill('y'), ...Array(10).fill('n'), ...Array(5).fill('y'), ...Array(10).fill('n')]
    expect(cohenKappa(a, b).kappa).toBeCloseTo(0.16 / 0.46)
  })
  it('stratified sample is reproducible and covers every stratum', () => {
    const items = [...Array(50).fill(0).map((_, i) => ({ i, l: 'common' })), { i: 99, l: 'rare' }]
    const s1 = sampleStratified(items, (x) => x.l, 0.2, 7)
    const s2 = sampleStratified(items, (x) => x.l, 0.2, 7)
    expect(s1).toEqual(s2)
    expect(s1.length).toBe(11)
    expect(s1.some((x) => x.l === 'rare')).toBe(true)
  })
})

describe('csv', () => {
  it('round-trips commas, quotes and newlines', () => {
    const rows = [{ a: '1,2', b: 'say "hi"\n下一行', c: '' }]
    expect(parseCsv(toCsv(rows))).toEqual(rows)
  })
})

import { asrSummary, attributeMisses } from './lib.mts'
describe('asr check', () => {
  const checks = [
    { id: 'P1', status: 'present' as const, entities: [{ text: '张伟', kind: 'name', result: 'correct' as const }], evidence: [] },
    { id: 'P2', status: 'misrecognized' as const, entities: [{ text: '15号', kind: 'date', result: 'misrecognized' as const, heard: '50号' }, { text: '李娜', kind: 'name', result: 'correct' as const }], evidence: [] },
    { id: 'P3', status: 'absent' as const, entities: [], evidence: [] },
  ]
  it('summarizes entity accuracy by kind', () => {
    const s = asrSummary(checks)
    expect(s.entityAccuracy).toBeCloseTo(2 / 3)
    expect(s.byKind.name).toEqual({ n: 2, correct: 2, misrecognized: 0 })
    expect(s.absent).toBe(1)
  })
  it('attributes only missed or partial points', () => {
    const a = attributeMisses([
      { id: 'P1', coverage: 'missing', claimIds: [] },
      { id: 'P2', coverage: 'partial', claimIds: [] },
      { id: 'P3', coverage: 'missing', claimIds: [] },
      { id: 'P4', coverage: 'covered', claimIds: [] },
      { id: 'P5', coverage: 'missing', claimIds: [] },
    ], checks)
    expect(a).toEqual({ missed: 4, summarizer: 1, asr_error: 1, asr_absent: 1, unchecked: 1 })
  })
})
