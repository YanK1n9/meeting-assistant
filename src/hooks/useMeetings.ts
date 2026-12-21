import { useState, useCallback } from 'react'
import { Meeting, MeetingType } from '@/lib/types'
import { getMeetings, saveMeetings, deleteMeetingData, generateId } from '@/lib/storage'

export interface MeetingFormData {
  title: string
  scheduled_at: string
  attendees: string[]
  location: string
  meeting_type: MeetingType
}

const byDate = (a: Meeting, b: Meeting) =>
  new Date(a.scheduled_at || '').getTime() - new Date(b.scheduled_at || '').getTime()

/** Meetings of the signed-in user. The store is already loaded by AppShell, so this is synchronous. */
export function useMeetings() {
  const [meetings, setMeetings] = useState<Meeting[]>(() => [...getMeetings()].sort(byDate))

  const commit = useCallback((next: Meeting[]) => {
    const sorted = [...next].sort(byDate)
    saveMeetings(sorted)
    setMeetings(sorted)
  }, [])

  const addMeeting = async (data: MeetingFormData) => {
    const now = new Date().toISOString()
    const meeting: Meeting = {
      id: generateId(),
      user_id: 'self',
      title: data.title,
      scheduled_at: data.scheduled_at,
      attendees: data.attendees,
      location: data.location,
      meeting_type: data.meeting_type,
      status: 'upcoming',
      duration_min: 0, // unknown: statistics fall back to the agenda total
      tags: [],
      created_at: now,
      updated_at: now,
    }
    commit([...getMeetings(), meeting])
    return meeting
  }

  const updateMeeting = async (id: string, data: MeetingFormData) => {
    const now = new Date().toISOString()
    commit(getMeetings().map((m) => (m.id === id ? { ...m, ...data, updated_at: now } : m)))
  }

  const deleteMeeting = async (id: string) => {
    commit(getMeetings().filter((m) => m.id !== id))
    deleteMeetingData(id)
  }

  return { meetings, loading: false, error: null as string | null, addMeeting, updateMeeting, deleteMeeting }
}
