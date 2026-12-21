'use client'

import { useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, BarChart3, LogOut, User } from 'lucide-react'
import StatisticsPanel from '@/components/StatisticsPanel'
import { useSession } from '@/components/AppShell'

export default function SettingsPage() {
  const [activeTab, setActiveTab] = useState<'statistics' | 'account'>('statistics')
  const session = useSession()

  const tabClass = (tab: typeof activeTab) =>
    `w-full flex items-center gap-3 px-4 py-3 text-left transition-colors ${
      activeTab === tab
        ? 'bg-primary/10 text-primary border-l-4 border-primary'
        : 'text-slate-600 hover:bg-slate-50 border-l-4 border-transparent'
    }`

  return (
    <div className="min-h-screen bg-slate-50">
      <nav className="bg-white border-b border-slate-200 sticky top-0 z-40">
        <div className="max-w-7xl mx-auto px-6 py-4 flex items-center gap-4">
          <Link href="/" aria-label="返回首页" className="p-2 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-lg transition-colors">
            <ArrowLeft className="w-5 h-5" />
          </Link>
          <h1 className="text-xl font-bold text-slate-900">设置</h1>
        </div>
      </nav>

      <div className="max-w-7xl mx-auto px-6 py-8">
        <div className="flex flex-col gap-8 md:flex-row">
          <div className="md:w-64 flex-shrink-0">
            <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
              <button onClick={() => setActiveTab('statistics')} className={tabClass('statistics')}>
                <BarChart3 className="w-5 h-5" />
                <span className="font-medium">会议统计</span>
              </button>
              <button onClick={() => setActiveTab('account')} className={tabClass('account')}>
                <User className="w-5 h-5" />
                <span className="font-medium">账号</span>
              </button>
            </div>
          </div>

          <div className="flex-1">
            {activeTab === 'statistics' && <StatisticsPanel />}
            {activeTab === 'account' && (
              <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-6">
                <div>
                  <h2 className="text-xl font-bold text-slate-900">账号</h2>
                  <p className="text-sm text-slate-500 mt-1">会议、议程、材料和纪要保存在服务器上，只有本账号可见。</p>
                </div>
                <div className="flex items-center justify-between border-t border-slate-100 pt-6">
                  <div>
                    <p className="text-sm text-slate-500">登录手机号</p>
                    <p className="text-lg font-medium text-slate-900">+86 {session?.phone}</p>
                  </div>
                  <button
                    onClick={() => session?.logout()}
                    className="flex items-center gap-2 px-4 py-2 border border-slate-300 rounded-lg text-slate-700 hover:bg-slate-50"
                  >
                    <LogOut className="w-4 h-4" />
                    退出登录
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
