'use client'

import { useParams } from 'next/navigation'
import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'
import { getMeetingById } from '@/lib/storage'
import MinutesWorkspace from '@/components/MinutesWorkspace'

export default function MeetingNotesPage() {
  const params = useParams()
  const meeting = getMeetingById(params.id as string)

  if (!meeting) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="text-center">
          <h2 className="text-xl font-semibold text-slate-900 mb-2">会议未找到</h2>
          <p className="text-slate-500 mb-6">该会议可能已被删除或不存在</p>
          <Link href="/meetings" className="inline-flex items-center gap-2 px-4 py-2 bg-primary text-white rounded-lg hover:bg-primary/90 transition-colors">
            <ArrowLeft className="w-4 h-4" />
            返回会议列表
          </Link>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <nav className="bg-white border-b border-slate-200 sticky top-0 z-40">
        <div className="max-w-7xl mx-auto px-6 py-4">
          <div className="flex items-center gap-4">
            <Link href={`/meetings/${meeting.id}`} aria-label="返回会议详情" className="p-2 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-lg transition-colors">
              <ArrowLeft className="w-5 h-5" />
            </Link>
            <div>
              <h1 className="text-lg font-semibold text-slate-900">会议纪要</h1>
              <p className="text-sm text-slate-500">{meeting.title}</p>
            </div>
          </div>
        </div>
      </nav>
      <div className="max-w-5xl mx-auto px-6 py-8">
        <MinutesWorkspace meeting={meeting} />
      </div>
    </div>
  )
}
