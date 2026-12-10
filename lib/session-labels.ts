/**
 * How a session is shown to the person it belongs to (slice 40b): which
 * device, from roughly where, and when. Pure, so it is unit-tested and
 * runs on the server only by being imported from a server component.
 *
 * The user-agent parser is deliberately small. It names the browsers and
 * systems people in Angola actually use, in the order that matters (Edge
 * and Opera both say "Chrome"; every iPhone says "like Mac OS X"), and
 * says "Dispositivo desconhecido" for anything else rather than guessing.
 * A full UA database would be a dependency of hundreds of kilobytes to
 * tell someone "Chrome em Android".
 */

export interface ParsedAgent {
  browser: string | null
  os: string | null
}

const BROWSERS: [RegExp, string][] = [
  [/\bEdg(?:e|A|iOS)?\//, 'Edge'],
  [/\bOPR\/|\bOpera\b|\bOPT\//, 'Opera'],
  [/\bSamsungBrowser\//, 'Samsung Internet'],
  [/\bUCBrowser\//, 'UC Browser'],
  [/\bYaBrowser\//, 'Yandex'],
  [/\bFxiOS\/|\bFirefox\//, 'Firefox'],
  [/\bCriOS\/|\bChrome\/|\bChromium\//, 'Chrome'],
  [/\bVersion\/[\d.]+.*\bSafari\//, 'Safari'],
  [/\bMSIE \d|\bTrident\//, 'Internet Explorer'],
]

const SYSTEMS: [RegExp, string][] = [
  [/\biPhone\b/, 'iPhone'],
  [/\biPad\b/, 'iPad'],
  [/\bAndroid\b/, 'Android'],
  [/\bWindows (?:NT|Phone)\b/, 'Windows'],
  [/\bCrOS\b/, 'ChromeOS'],
  [/\bMacintosh\b|\bMac OS X\b/, 'macOS'],
  [/\bLinux\b/, 'Linux'],
]

const first = (ua: string, table: [RegExp, string][]) => table.find(([re]) => re.test(ua))?.[1] ?? null

export function parseUserAgent(ua: string | null | undefined): ParsedAgent {
  const s = (ua ?? '').slice(0, 512)
  if (!s.trim()) return { browser: null, os: null }
  // Only a browser has "Mozilla/"; a library ("node", "okhttp/4", "curl/8")
  // naming a system is not a browser on it.
  const browser = /\bMozilla\//.test(s) ? first(s, BROWSERS) : null
  return { browser, os: first(s, SYSTEMS) }
}

/** "Chrome em Android", "Safari em iPhone", "Dispositivo desconhecido". */
export function deviceLabel(ua: string | null | undefined): string {
  const { browser, os } = parseUserAgent(ua)
  if (browser && os) return `${browser} em ${os}`
  if (browser) return browser
  if (os) return `Dispositivo ${os}`
  return 'Dispositivo desconhecido'
}

/**
 * Enough of an address to recognise a network, not enough to locate a
 * household: the first two bytes of IPv4 ("102.218.x.x"), the /48 of IPv6
 * ("2c0f:f888:a0::/48"). Null when there is no usable address.
 */
export function maskIp(ip: string | null | undefined): string | null {
  const s = (ip ?? '').trim().replace(/\/\d+$/, '')
  if (!s) return null
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(s)
  const v4 = mapped ? mapped[1]! : s
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(v4)) {
    const parts = v4.split('.').map(Number)
    if (parts.some((n) => n > 255)) return null
    return `${parts[0]}.${parts[1]}.x.x`
  }
  const hextets = expandIpv6(s)
  if (!hextets) return null
  const prefix = hextets.slice(0, 3).map((h) => h.replace(/^0+(?=.)/, ''))
  return `${prefix.join(':')}::/48`
}

function expandIpv6(s: string): string[] | null {
  if (!/^[0-9a-f:]+$/i.test(s) || !s.includes(':')) return null
  const halves = s.toLowerCase().split('::')
  if (halves.length > 2) return null
  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  if ([...head, ...tail].some((h) => !/^[0-9a-f]{1,4}$/.test(h))) return null
  const missing = 8 - head.length - tail.length
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null
  return [...head, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...tail]
}

const LUANDA = 'Africa/Luanda'

// Built from parts: asked for a day, a short month and a year together,
// ICU's pt-AO pattern falls back to a numeric month ("5/12/2026").
const DAY_YEAR = new Intl.DateTimeFormat('pt-AO', { timeZone: LUANDA, day: 'numeric', year: 'numeric' })
const MONTH = new Intl.DateTimeFormat('pt-AO', { timeZone: LUANDA, month: 'short' })
const TIME = new Intl.DateTimeFormat('pt-AO', { timeZone: LUANDA, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

/** "3 de dez. de 2026, 14:05", in Luanda's time. */
export function formatSessionTime(at: Date): string {
  const parts = DAY_YEAR.formatToParts(at)
  const day = parts.find((p) => p.type === 'day')?.value
  const year = parts.find((p) => p.type === 'year')?.value
  return `${day} de ${MONTH.format(at)} de ${year}, ${TIME.format(at)}`
}

/** "agora mesmo", "há 5 min", "há 3 h", "há 2 dias", then the date. */
export function activityLabel(at: Date, now: Date): string {
  const seconds = Math.max(0, Math.floor((now.getTime() - at.getTime()) / 1000))
  if (seconds < 120) return 'agora mesmo'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `há ${minutes} min`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `há ${hours} h`
  const days = Math.floor(hours / 24)
  if (days < 7) return days === 1 ? 'há 1 dia' : `há ${days} dias`
  return formatSessionTime(at)
}
