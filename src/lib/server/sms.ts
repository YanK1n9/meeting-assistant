// SMS verification codes.
//
// SMS_MODE=aliyun  Alibaba Cloud 号码认证服务 · 短信认证 (Dypnsapi SendSmsVerifyCode /
//                  CheckSmsVerifyCode). Alibaba Cloud generates, sends and checks the code.
//                  Needs ALIYUN_ACCESS_KEY_ID, ALIYUN_ACCESS_KEY_SECRET, ALIYUN_SMS_SIGN_NAME,
//                  ALIYUN_SMS_TEMPLATE_CODE (the sign name and template the console offers).
// SMS_MODE=log     Development only: the code is generated here and printed to the server log.
//                  Refused when NODE_ENV=production unless SMS_ALLOW_LOG_IN_PRODUCTION=1.
import 'server-only'
import { createHash, createHmac, randomInt, randomUUID } from 'node:crypto'
import { getDb } from './db'

const CODE_TTL_MS = 5 * 60_000
export const RESEND_INTERVAL_MS = 60_000
const MAX_ATTEMPTS = 5
const PER_PHONE_PER_DAY = 10
const PER_IP_PER_HOUR = 20

export class SmsError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message)
  }
}

function mode(): 'aliyun' | 'log' {
  const m = process.env.SMS_MODE || (process.env.NODE_ENV === 'production' ? 'aliyun' : 'log')
  if (m === 'log' && process.env.NODE_ENV === 'production' && process.env.SMS_ALLOW_LOG_IN_PRODUCTION !== '1') {
    throw new SmsError('短信服务未配置', 500)
  }
  return m === 'log' ? 'log' : 'aliyun'
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex')

// ---------- Alibaba Cloud RPC call (signature version 1.0, HMAC-SHA1) ----------

const pct = (s: string) =>
  encodeURIComponent(s).replace(/\+/g, '%20').replace(/\*/g, '%2A').replace(/%7E/g, '~').replace(/[!'()]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())

/** Exported for tests: builds the signed query string for an RPC request. */
export function signRpc(params: Record<string, string>, secret: string, method = 'POST'): string {
  const sorted = Object.keys(params).sort().map((k) => `${pct(k)}=${pct(params[k])}`).join('&')
  const toSign = `${method}&${pct('/')}&${pct(sorted)}`
  const signature = createHmac('sha1', `${secret}&`).update(toSign).digest('base64')
  return `${sorted}&Signature=${pct(signature)}`
}

async function aliyun(action: string, extra: Record<string, string>): Promise<any> {
  const id = process.env.ALIYUN_ACCESS_KEY_ID
  const secret = process.env.ALIYUN_ACCESS_KEY_SECRET
  if (!id || !secret) throw new SmsError('短信服务未配置', 500)
  const params: Record<string, string> = {
    Action: action,
    Version: '2017-05-25',
    Format: 'JSON',
    AccessKeyId: id,
    SignatureMethod: 'HMAC-SHA1',
    SignatureVersion: '1.0',
    SignatureNonce: randomUUID(),
    Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    ...extra,
  }
  let res: Response
  try {
    res = await fetch('https://dypnsapi.aliyuncs.com/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: signRpc(params, secret),
      signal: AbortSignal.timeout(10_000),
    })
  } catch {
    throw new SmsError('短信服务暂时不可用，请稍后再试', 502)
  }
  const json = await res.json().catch(() => ({}))
  if (!res.ok || (json.Code && json.Code !== 'OK')) {
    console.error(`[sms] ${action} failed:`, json.Code, json.Message)
    if (json.Code === 'biz.FREQUENCY') throw new SmsError('发送太频繁，请稍后再试', 429)
    throw new SmsError('验证码发送失败，请稍后再试', 502)
  }
  return json
}

// ---------- public API ----------

/** Rate-limit, then send a code. Returns seconds until the next send is allowed. */
export async function sendCode(phone: string, ip: string): Promise<number> {
  const db = getDb()
  const now = Date.now()
  const last = db.prepare('SELECT sent_at FROM sms_codes WHERE phone = ?').get(phone) as { sent_at: number } | undefined
  if (last && now - last.sent_at < RESEND_INTERVAL_MS) {
    throw new SmsError(`请 ${Math.ceil((RESEND_INTERVAL_MS - (now - last.sent_at)) / 1000)} 秒后再试`, 429)
  }
  const perPhone = db.prepare('SELECT COUNT(*) AS n FROM sms_log WHERE phone = ? AND sent_at > ?').get(phone, now - 86_400_000) as { n: number }
  const perIp = db.prepare('SELECT COUNT(*) AS n FROM sms_log WHERE ip = ? AND sent_at > ?').get(ip, now - 3_600_000) as { n: number }
  if (perPhone.n >= PER_PHONE_PER_DAY || perIp.n >= PER_IP_PER_HOUR) throw new SmsError('今日发送次数过多，请明天再试', 429)

  let codeHash: string | null = null
  if (mode() === 'log') {
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
    codeHash = sha(`${phone}:${code}`)
    console.log(`[sms:log] verification code for ${phone}: ${code}`)
  } else {
    await aliyun('SendSmsVerifyCode', {
      PhoneNumber: phone,
      CountryCode: '86',
      SignName: process.env.ALIYUN_SMS_SIGN_NAME || '',
      TemplateCode: process.env.ALIYUN_SMS_TEMPLATE_CODE || '',
      TemplateParam: JSON.stringify({ code: '##code##', min: '5' }),
      CodeLength: '6',
      ValidTime: String(CODE_TTL_MS / 1000),
      Interval: String(RESEND_INTERVAL_MS / 1000),
      CodeType: '1',
    })
  }
  db.prepare('INSERT OR REPLACE INTO sms_codes (phone, code_hash, expires_at, attempts, sent_at) VALUES (?, ?, ?, 0, ?)').run(phone, codeHash, now + CODE_TTL_MS, now)
  db.prepare('INSERT INTO sms_log (phone, ip, sent_at) VALUES (?, ?, ?)').run(phone, ip, now)
  db.prepare('DELETE FROM sms_log WHERE sent_at < ?').run(now - 2 * 86_400_000)
  return RESEND_INTERVAL_MS / 1000
}

/** Check a code; throws SmsError when wrong. Consumes the code on success. */
export async function verifyCode(phone: string, code: string): Promise<void> {
  const db = getDb()
  const row = db.prepare('SELECT code_hash, expires_at, attempts FROM sms_codes WHERE phone = ?').get(phone) as
    | { code_hash: string | null; expires_at: number; attempts: number }
    | undefined
  if (!row || row.expires_at < Date.now()) throw new SmsError('验证码已过期，请重新获取')
  if (row.attempts >= MAX_ATTEMPTS) throw new SmsError('错误次数过多，请重新获取验证码')
  db.prepare('UPDATE sms_codes SET attempts = attempts + 1 WHERE phone = ?').run(phone)

  let ok: boolean
  if (row.code_hash) {
    ok = row.code_hash === sha(`${phone}:${code}`)
  } else {
    const json = await aliyun('CheckSmsVerifyCode', { PhoneNumber: phone, CountryCode: '86', VerifyCode: code })
    ok = json?.Model?.VerifyResult === 'PASS'
  }
  if (!ok) throw new SmsError('验证码错误')
  db.prepare('DELETE FROM sms_codes WHERE phone = ?').run(phone)
}
