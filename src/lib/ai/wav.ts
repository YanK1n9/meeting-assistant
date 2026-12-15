// Pure helpers for turning PCM samples into 16-bit mono WAV chunks.
// No browser APIs here, so they can be unit-tested in Node.

/** Target sample rate for speech recognition. */
export const ASR_SAMPLE_RATE = 16000

/**
 * Chunk length in seconds. 120 s of 16 kHz 16-bit mono WAV is ~3.84 MB, which stays
 * under Vercel's 4.5 MB request-body limit and the ASR provider's 5 min / 10 MB limit.
 */
export const CHUNK_SECONDS = 120

/** Split samples into consecutive chunks of at most `chunkSeconds`. */
export function splitSamples(
  samples: Float32Array,
  sampleRate: number,
  chunkSeconds: number = CHUNK_SECONDS,
): Float32Array[] {
  const size = Math.floor(sampleRate * chunkSeconds)
  if (size <= 0) throw new Error('chunk size must be positive')
  const chunks: Float32Array[] = []
  for (let start = 0; start < samples.length; start += size) {
    chunks.push(samples.subarray(start, Math.min(start + size, samples.length)))
  }
  return chunks
}

/** Encode mono float samples in [-1, 1] as a 16-bit PCM WAV file. */
export function encodeWav(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const bytesPerSample = 2
  const dataSize = samples.length * bytesPerSample
  const buffer = new ArrayBuffer(44 + dataSize)
  const view = new DataView(buffer)

  const writeString = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i))
  }

  writeString(0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeString(8, 'WAVE')
  writeString(12, 'fmt ')
  view.setUint32(16, 16, true) // fmt chunk size
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * bytesPerSample, true) // byte rate
  view.setUint16(32, bytesPerSample, true) // block align
  view.setUint16(34, 16, true) // bits per sample
  writeString(36, 'data')
  view.setUint32(40, dataSize, true)

  let offset = 44
  for (let i = 0; i < samples.length; i++, offset += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true)
  }
  return buffer
}
