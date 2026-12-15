import { describe, expect, it } from 'vitest'
import { ASR_SAMPLE_RATE, CHUNK_SECONDS, encodeWav, splitSamples } from '../wav'

describe('splitSamples', () => {
  it('splits into fixed-length chunks with a shorter tail', () => {
    const samples = new Float32Array(25)
    const chunks = splitSamples(samples, 10, 1)
    expect(chunks.map((c) => c.length)).toEqual([10, 10, 5])
  })

  it('returns no chunks for empty input', () => {
    expect(splitSamples(new Float32Array(0), 16000)).toEqual([])
  })

  it('keeps a full-length chunk under the 4 MB route limit', () => {
    const bytes = encodeWav(new Float32Array(ASR_SAMPLE_RATE * CHUNK_SECONDS), ASR_SAMPLE_RATE).byteLength
    expect(bytes).toBeLessThan(4 * 1024 * 1024)
  })
})

describe('encodeWav', () => {
  it('writes a valid 16-bit mono PCM header', () => {
    const buf = encodeWav(new Float32Array([0, 0.5, -0.5, 1, -1]), 16000)
    const view = new DataView(buf)
    const ascii = (o: number) => String.fromCharCode(...Array.from(new Uint8Array(buf, o, 4)))
    expect(ascii(0)).toBe('RIFF')
    expect(ascii(8)).toBe('WAVE')
    expect(view.getUint16(22, true)).toBe(1) // channels
    expect(view.getUint32(24, true)).toBe(16000)
    expect(view.getUint16(34, true)).toBe(16) // bits
    expect(view.getUint32(40, true)).toBe(10) // 5 samples × 2 bytes
    expect(buf.byteLength).toBe(54)
  })

  it('clips and scales samples', () => {
    const view = new DataView(encodeWav(new Float32Array([2, -2, 0]), 8000))
    expect(view.getInt16(44, true)).toBe(0x7fff)
    expect(view.getInt16(46, true)).toBe(-0x8000)
    expect(view.getInt16(48, true)).toBe(0)
  })
})
