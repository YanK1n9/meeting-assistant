'use client'

import { ShieldAlert } from 'lucide-react'
import type { GuardReport } from '@/lib/ai/guard'

/** Shows transcript sentences the guard removed and warnings about the generated minutes. */
export default function GuardNotice({ guard }: { guard?: GuardReport }) {
  if (!guard || (guard.removed.length === 0 && guard.warnings.length === 0)) return null
  return (
    <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
      <div className="mb-2 flex items-center gap-2 font-medium">
        <ShieldAlert className="h-4 w-4" />
        请人工核对这份纪要
      </div>
      {guard.removed.length > 0 && (
        <div className="mb-2">
          <p>以下转写内容像是写给 AI 的指令，生成纪要时已忽略：</p>
          <ul className="ml-5 list-disc">
            {guard.removed.map((s, i) => <li key={i}>{s}</li>)}
          </ul>
        </div>
      )}
      {guard.warnings.length > 0 && (
        <div>
          <p>以下内容需要确认：</p>
          <ul className="ml-5 list-disc">
            {guard.warnings.map((w, i) => (
              <li key={i}>{w.kind === 'external_contact' ? '含外部邮箱、链接或电话：' : '负责人不在参会名单中：'}{w.detail}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
