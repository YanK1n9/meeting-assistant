// Meetings and per-meeting data, kept in the signed-in user's server-side store (lib/kv.ts).
import { Meeting } from '@/lib/types'
import { kvGet, kvSet, kvRemove, kvKeys } from '@/lib/kv'

export const MEETINGS_KEY = 'meetings'

/** Per-meeting keys; removed together with the meeting. */
export const meetingKey = {
  minutes: (id: string) => `minutes_${id}`,
  agenda: (id: string) => `agenda_${id}`,
  materials: (id: string) => `materials_${id}`,
  file: (materialId: string) => `file_${materialId}`,
}

export function getMeetings(): Meeting[] {
  return kvGet<Meeting[]>(MEETINGS_KEY) ?? []
}

export function getMeetingById(id: string): Meeting | null {
  return getMeetings().find((m) => m.id === id) ?? null
}

export function saveMeetings(meetings: Meeting[]): void {
  kvSet(MEETINGS_KEY, meetings)
}

export function deleteMeetingData(id: string): void {
  const materials = kvGet<{ id: string }[]>(meetingKey.materials(id)) ?? []
  for (const m of materials) kvRemove(meetingKey.file(m.id))
  for (const key of [meetingKey.minutes(id), meetingKey.agenda(id), meetingKey.materials(id)]) {
    if (kvKeys(key).includes(key)) kvRemove(key)
  }
}

export function generateId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 9)
}
