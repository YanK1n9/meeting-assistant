// Pure phone-number rules, shared by the API and the login page. Registration is limited to
// mainland China mobile numbers (+86, 11 digits starting 13–19).

const MAINLAND_MOBILE = /^1[3-9]\d{9}$/

/** Strip spaces, dashes and a +86 / 86 / 0086 prefix; returns null if not a mainland mobile number. */
export function normalizeMainlandPhone(input: unknown): string | null {
  if (typeof input !== 'string') return null
  let s = input.replace(/[\s-]/g, '')
  s = s.replace(/^(\+86|0086|86)(?=1\d{10}$)/, '')
  return MAINLAND_MOBILE.test(s) ? s : null
}

export function maskPhone(phone: string): string {
  return phone.length === 11 ? `${phone.slice(0, 3)}****${phone.slice(7)}` : phone
}
