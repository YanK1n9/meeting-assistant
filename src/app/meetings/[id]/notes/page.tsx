'use client'

import { useParams } from 'next/navigation'
import { useState, useEffect, useRef } from 'react'
import { Meeting } from '@/lib/types'
import { getMeetingById } from '@/lib/supabase'
import { ArrowLeft, Mic, FileText, Sparkles, Loader2, Upload, Headphones } from 'lucide-react'
import Link from 'next/link'
import MeetingMinutes from '@/components/MeetingMinutes'
import { transcribeAudio, requestMinutes } from '@/lib/ai/client'

export default function MeetingNotesPage() {
  const params = useParams()
  const [meeting, setMeeting] = useState<Meeting | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [inputMode, setInputMode] = useState<'audio' | 'text'>('text')
  const [rawText, setRawText] = useState('')
  const [transcribedText, setTranscribedText] = useState('')
  const [isTranscribing, setIsTranscribing] = useState(false)
  const [isGenerating, setIsGenerating] = useState(false)
  const [generatedMinutes, setGeneratedMinutes] = useState<any>(null)
  const [audioFile, setAudioFile] = useState<File | null>(null)
  const [isRecording, setIsRecording] = useState(false)
  const [recordingTime, setRecordingTime] = useState(0)
  const [aiError, setAiError] = useState<string | null>(null)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const recordingIntervalRef = useRef<NodeJS.Timeout | null>(null)

  useEffect(() => {
    async function loadMeeting() {
      try {
        setLoading(true)
        setError(null)
        const data = await getMeetingById(params.id as string)
        if (data) {
          setMeeting(data)
          const saved = localStorage.getItem(`minutes_${(data as any).id}`)
          if (saved) {
            setGeneratedMinutes(JSON.parse(saved))
          }
        } else {
          setError('会议未找到')
        }
      } catch (err: any) {
        console.error('加载会议详情失败:', err)
        setError(err.message || '加载会议详情失败')
      } finally {
        setLoading(false)
      }
    }

    if (params.id) {
      loadMeeting()
    }
  }, [params.id])

  useEffect(() => {
    return () => {
      if (recordingIntervalRef.current) {
        clearInterval(recordingIntervalRef.current)
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop()
      }
    }
  }, [])

  const startRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const mediaRecorder = new MediaRecorder(stream)
      const chunks: Blob[] = []

      mediaRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) {
          chunks.push(e.data)
        }
      }

      mediaRecorder.onstop = () => {
        const type = mediaRecorder.mimeType || 'audio/webm'
        const blob = new Blob(chunks, { type })
        const file = new File([blob], `recording_${Date.now()}.webm`, { type })
        setAudioFile(file)
        handleTranscription(file)
      }

      mediaRecorderRef.current = mediaRecorder
      mediaRecorder.start()
      setIsRecording(true)
      setRecordingTime(0)

      recordingIntervalRef.current = setInterval(() => {
        setRecordingTime((prev) => prev + 1)
      }, 1000)
    } catch (err) {
      console.error('录音失败:', err)
      alert('无法访问麦克风,请检查权限设置')
    }
  }

  const stopRecording = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop()
      mediaRecorderRef.current.stream.getTracks().forEach((track) => track.stop())
    }
    if (recordingIntervalRef.current) {
      clearInterval(recordingIntervalRef.current)
    }
    setIsRecording(false)
  }

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) {
      setAudioFile(file)
      handleTranscription(file)
    }
  }

  const handleTranscription = async (file: File) => {
    setIsTranscribing(true)
    setTranscribedText('')
    setAiError(null)
    setProgress(null)
    try {
      const text = await transcribeAudio(file, (done, total) => setProgress({ done, total }))
      if (!text) throw new Error('没有识别到语音内容')
      setTranscribedText(text)
    } catch (err: any) {
      setAiError(err?.message || '语音识别失败')
    } finally {
      setIsTranscribing(false)
      setProgress(null)
    }
  }

  const handleTextSubmit = () => {
    if (!rawText.trim()) return
    setTranscribedText(rawText)
  }

  const generateMinutes = async () => {
    if (!transcribedText || !meeting) return
    setIsGenerating(true)
    setAiError(null)
    try {
      const minutes = await requestMinutes(
        {
          title: meeting.title,
          meetingType: meeting.meeting_type,
          scheduledAt: meeting.scheduled_at,
          attendees: meeting.attendees,
        },
        transcribedText,
      )
      setGeneratedMinutes(minutes)
      localStorage.setItem(`minutes_${meeting.id}`, JSON.stringify(minutes))
    } catch (err: any) {
      setAiError(err?.message || '纪要生成失败')
    } finally {
      setIsGenerating(false)
    }
  }

  const formatTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60)
    const secs = seconds % 60
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="text-center">
          <Loader2 className="w-8 h-8 text-primary animate-spin mx-auto mb-4" />
          <p className="text-slate-500">加载中...</p>
        </div>
      </div>
    )
  }

  if (error || !meeting) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="text-center">
          <h2 className="text-xl font-semibold text-slate-900 mb-2">{error || '会议未找到'}</h2>
          <p className="text-slate-500 mb-6">该会议可能已被删除或不存在</p>
          <Link
            href="/meetings"
            className="inline-flex items-center gap-2 px-4 py-2 bg-primary text-white rounded-lg hover:bg-primary/90 transition-colors"
          >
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
            <Link
              href={`/meetings/${meeting.id}`}
              className="p-2 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-lg transition-colors"
            >
              <ArrowLeft className="w-5 h-5" />
            </Link>
            <div>
              <h1 className="text-lg font-semibold text-slate-900">会议纪要生成</h1>
              <p className="text-sm text-slate-500">{meeting.title}</p>
            </div>
          </div>
        </div>
      </nav>

      <div className="max-w-5xl mx-auto px-6 py-8">
        {!generatedMinutes ? (
          <div className="space-y-6">
            <div className="bg-white rounded-xl border border-slate-200 p-6">
              <h2 className="text-lg font-semibold text-slate-900 mb-4">输入会议内容</h2>

              <div className="flex gap-2 mb-6">
                <button
                  onClick={() => setInputMode('text')}
                  className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                    inputMode === 'text'
                      ? 'bg-primary text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  <FileText className="w-4 h-4" />
                  粘贴简记文本
                </button>
                <button
                  onClick={() => setInputMode('audio')}
                  className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                    inputMode === 'audio'
                      ? 'bg-primary text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  <Mic className="w-4 h-4" />
                  上传录音文件
                </button>
              </div>

              {inputMode === 'text' ? (
                <div className="space-y-4">
                  <textarea
                    value={rawText}
                    onChange={(e) => setRawText(e.target.value)}
                    placeholder="请粘贴会议简记文本,或手动输入会议内容..."
                    className="w-full h-64 px-4 py-3 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary resize-none"
                  />
                  <button
                    onClick={handleTextSubmit}
                    disabled={!rawText.trim()}
                    className="flex items-center gap-2 px-6 py-2.5 bg-primary text-white rounded-lg hover:bg-primary/90 transition-colors font-medium disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <Sparkles className="w-4 h-4" />
                    开始解析
                  </button>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="border-2 border-dashed border-slate-300 rounded-xl p-8 text-center hover:border-primary transition-colors">
                    <Upload className="w-12 h-12 text-slate-400 mx-auto mb-4" />
                    <p className="text-slate-600 font-medium mb-2">拖拽录音文件到此处,或点击上传</p>
                    <p className="text-sm text-slate-400 mb-4">支持浏览器可解码的音频（MP3、WAV、M4A、WebM 等），长录音会自动分段识别</p>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="audio/*"
                      onChange={handleFileUpload}
                      className="hidden"
                    />
                    <button
                      onClick={() => fileInputRef.current?.click()}
                      className="px-4 py-2 bg-primary text-white rounded-lg hover:bg-primary/90 transition-colors text-sm font-medium"
                    >
                      选择文件
                    </button>
                  </div>

                  <div className="flex items-center gap-4">
                    <div className="flex-1 h-px bg-slate-200" />
                    <span className="text-sm text-slate-400">或</span>
                    <div className="flex-1 h-px bg-slate-200" />
                  </div>

                  <div className="flex items-center justify-center">
                    <button
                      onClick={isRecording ? stopRecording : startRecording}
                      className={`flex items-center gap-2 px-6 py-3 rounded-lg font-medium transition-colors ${
                        isRecording
                          ? 'bg-red-500 text-white hover:bg-red-600'
                          : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                      }`}
                    >
                      {isRecording ? (
                        <>
                          <div className="w-3 h-3 bg-white rounded-full animate-pulse" />
                          录音中 {formatTime(recordingTime)}
                        </>
                      ) : (
                        <>
                          <Mic className="w-5 h-5" />
                          开始录音
                        </>
                      )}
                    </button>
                  </div>

                  {audioFile && (
                    <div className="flex items-center gap-3 p-3 bg-slate-50 rounded-lg">
                      <Headphones className="w-5 h-5 text-primary" />
                      <span className="text-sm text-slate-700">{audioFile.name}</span>
                      <span className="text-xs text-slate-500">
                        ({(audioFile.size / 1024 / 1024).toFixed(1)} MB)
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>

            {aiError && (
              <div className="bg-red-50 border border-red-200 text-red-700 rounded-xl p-4 text-sm">{aiError}</div>
            )}

            {isTranscribing && (
              <div className="bg-white rounded-xl border border-slate-200 p-6">
                <div className="flex items-center gap-3 mb-4">
                  <Loader2 className="w-5 h-5 text-primary animate-spin" />
                  <h3 className="font-semibold text-slate-900">
                    正在转录语音{progress && progress.total > 0 ? `（${progress.done}/${progress.total} 段）` : '...'}
                  </h3>
                </div>
                <div className="space-y-2">
                  <div className="h-3 bg-slate-100 rounded animate-pulse" style={{ width: '80%' }} />
                  <div className="h-3 bg-slate-100 rounded animate-pulse" style={{ width: '60%' }} />
                  <div className="h-3 bg-slate-100 rounded animate-pulse" style={{ width: '90%' }} />
                </div>
              </div>
            )}

            {transcribedText && !isTranscribing && (
              <div className="bg-white rounded-xl border border-slate-200 p-6">
                <div className="flex items-center justify-between mb-4">
                  <h3 className="font-semibold text-slate-900">转录结果</h3>
                  <button
                    onClick={() => setTranscribedText('')}
                    className="text-sm text-slate-500 hover:text-slate-700"
                  >
                    重新输入
                  </button>
                </div>
                <div className="bg-slate-50 rounded-lg p-4 max-h-64 overflow-y-auto">
                  <p className="text-slate-700 whitespace-pre-wrap text-sm leading-relaxed">{transcribedText}</p>
                </div>
                <div className="mt-4 flex items-center justify-between">
                  <p className="text-sm text-slate-500">
                    共 {transcribedText.length} 字符
                  </p>
                  <button
                    onClick={generateMinutes}
                    disabled={isGenerating}
                    className="flex items-center gap-2 px-6 py-2.5 bg-primary text-white rounded-lg hover:bg-primary/90 transition-colors font-medium disabled:opacity-50"
                  >
                    {isGenerating ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        AI 生成中...
                      </>
                    ) : (
                      <>
                        <Sparkles className="w-4 h-4" />
                        生成结构化纪要
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <MeetingMinutes
            minutes={generatedMinutes}
            meeting={meeting}
            onRegenerate={() => {
              setGeneratedMinutes(null)
              setTranscribedText('')
              setRawText('')
            }}
          />
        )}
      </div>
    </div>
  )
}
