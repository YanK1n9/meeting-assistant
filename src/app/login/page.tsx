'use client'

import { Suspense, useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { Loader2, Video } from 'lucide-react'
import { normalizeMainlandPhone } from '@/lib/phone'

function LoginForm() {
  const params = useSearchParams()
  const [phone, setPhone] = useState('')
  const [code, setCode] = useState('')
  const [agreed, setAgreed] = useState(false)
  const [sending, setSending] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [countdown, setCountdown] = useState(0)
  const [codeSent, setCodeSent] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (countdown <= 0) return
    const t = setTimeout(() => setCountdown((c) => c - 1), 1000)
    return () => clearTimeout(t)
  }, [countdown])

  const normalized = normalizeMainlandPhone(phone)

  const sendCode = async () => {
    setError(null)
    if (!normalized) {
      setError('请输入正确的中国大陆手机号')
      return
    }
    setSending(true)
    try {
      const res = await fetch('/api/auth/send-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: normalized }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || '验证码发送失败')
      setCodeSent(true)
      setCountdown(json.retryAfter ?? 60)
    } catch (err: any) {
      setError(err.message)
    } finally {
      setSending(false)
    }
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    if (!normalized) return setError('请输入正确的中国大陆手机号')
    if (!/^\d{4,8}$/.test(code.trim())) return setError('请输入短信验证码')
    if (!agreed) return setError('请先阅读并同意用户协议与隐私说明')
    setSubmitting(true)
    try {
      const res = await fetch('/api/auth/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: normalized, code: code.trim() }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || '登录失败')
      const next = params.get('next')
      window.location.href = next && next.startsWith('/') && !next.startsWith('//') ? next : '/'
    } catch (err: any) {
      setError(err.message)
      setSubmitting(false)
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <div>
        <label htmlFor="phone" className="block text-sm font-medium text-slate-700 mb-1.5">手机号</label>
        <div className="flex">
          <span className="inline-flex items-center px-3 rounded-l-lg border border-r-0 border-slate-300 bg-slate-50 text-slate-500 text-sm">+86</span>
          <input
            id="phone"
            type="tel"
            inputMode="numeric"
            autoComplete="tel-national"
            maxLength={13}
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="请输入手机号"
            className="flex-1 h-11 px-3 rounded-r-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary"
          />
        </div>
      </div>

      <div>
        <label htmlFor="code" className="block text-sm font-medium text-slate-700 mb-1.5">验证码</label>
        <div className="flex gap-2">
          <input
            id="code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={8}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
            placeholder="6 位数字"
            className="flex-1 h-11 px-3 rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary"
          />
          <button
            type="button"
            onClick={sendCode}
            disabled={sending || countdown > 0}
            className="w-32 h-11 rounded-lg border border-primary text-primary text-sm font-medium hover:bg-primary/5 disabled:border-slate-300 disabled:text-slate-400 disabled:hover:bg-transparent"
          >
            {sending ? <Loader2 className="w-4 h-4 animate-spin mx-auto" /> : countdown > 0 ? `${countdown} 秒后重发` : codeSent ? '重新获取' : '获取验证码'}
          </button>
        </div>
        {codeSent && <p className="mt-1.5 text-xs text-slate-500">验证码已发送，5 分钟内有效</p>}
      </div>

      <label className="flex items-start gap-2 text-xs text-slate-500">
        <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-0.5" />
        <span>
          我已阅读并同意：手机号仅用于登录；会议数据保存在本服务的服务器上（中国大陆），只有本人可见；录音和转写会发送给阿里云和 DeepSeek 的模型服务处理。
        </span>
      </label>

      {error && <p className="text-sm text-red-600" role="alert">{error}</p>}

      <button
        type="submit"
        disabled={submitting}
        className="w-full h-11 bg-primary text-white font-medium rounded-lg hover:bg-primary/90 disabled:opacity-60 flex items-center justify-center"
      >
        {submitting ? <Loader2 className="w-5 h-5 animate-spin" /> : '登录 / 注册'}
      </button>
      <p className="text-center text-xs text-slate-400">未注册的手机号验证后将自动创建账号，目前仅支持中国大陆手机号</p>
    </form>
  )
}

export default function LoginPage() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-50 to-slate-100 px-4">
      <div className="w-full max-w-md">
        <div className="bg-white rounded-2xl shadow-lg p-8 space-y-6 border border-slate-200">
          <div className="text-center space-y-2">
            <div className="mx-auto w-14 h-14 bg-primary rounded-xl flex items-center justify-center mb-4">
              <Video className="w-7 h-7 text-white" />
            </div>
            <h1 className="text-2xl font-bold text-slate-900">视频会议助手</h1>
            <p className="text-slate-500 text-sm">使用手机号登录</p>
          </div>
          <Suspense>
            <LoginForm />
          </Suspense>
        </div>
      </div>
    </div>
  )
}
