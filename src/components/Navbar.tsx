'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { LogOut, Video, Search, LayoutDashboard, Settings, Plus } from 'lucide-react'
import { useSession } from '@/components/AppShell'

const LINKS = [
  { href: '/search', label: '搜索纪要', icon: Search },
  { href: '/meetings', label: '全部会议', icon: LayoutDashboard },
  { href: '/settings', label: '设置', icon: Settings },
]

export default function Navbar({ onCreate }: { onCreate?: () => void }) {
  const session = useSession()
  const pathname = usePathname()

  return (
    <nav className="bg-white/80 backdrop-blur-lg border-b border-slate-200 sticky top-0 z-40">
      <div className="max-w-7xl mx-auto px-6 py-3 flex flex-wrap items-center justify-between gap-2">
        <Link href="/" className="flex items-center gap-2">
          <div className="w-8 h-8 bg-primary rounded-lg flex items-center justify-center">
            <Video className="w-5 h-5 text-white" />
          </div>
          <span className="text-lg font-bold text-slate-900">视频会议助手</span>
        </Link>

        <div className="flex flex-wrap items-center gap-1">
          {LINKS.map(({ href, label, icon: Icon }) => (
            <Link
              key={href}
              href={href}
              aria-current={pathname === href ? 'page' : undefined}
              className={`flex items-center gap-2 px-3 py-2 text-sm rounded-lg transition-colors ${
                pathname === href ? 'text-primary bg-primary/5' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
              }`}
            >
              <Icon className="w-4 h-4" />
              {label}
            </Link>
          ))}
          {onCreate && (
            <button
              onClick={onCreate}
              className="flex items-center gap-1.5 px-3 py-2 bg-primary text-white text-sm rounded-lg hover:bg-primary/90 transition-colors"
            >
              <Plus className="w-4 h-4" />
              创建会议
            </button>
          )}
          {session && (
            <div className="flex items-center gap-2 pl-3 ml-1 border-l border-slate-200">
              <span className="text-sm text-slate-500">{session.phone}</span>
              <button
                onClick={() => session.logout()}
                title="退出登录"
                aria-label="退出登录"
                className="p-2 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>
      </div>
    </nav>
  )
}
