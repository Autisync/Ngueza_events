import { describe, expect, it } from 'vitest'
import { activityLabel, deviceLabel, formatSessionTime, maskIp, parseUserAgent } from '@/lib/session-labels'

/** Slice 40b — how a session is shown on /conta/sessoes. */

const UA = {
  chromeAndroid: 'Mozilla/5.0 (Linux; Android 14; SM-A145F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36',
  safariIphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  chromeIphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1',
  safariIpad: 'Mozilla/5.0 (iPad; CPU OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1',
  edgeWindows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.2903.70',
  chromeWindows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  firefoxMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14.7; rv:133.0) Gecko/20100101 Firefox/133.0',
  safariMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  operaAndroid: 'Mozilla/5.0 (Linux; Android 13; TECNO KI5q) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36 OPR/85.0.2254.74532',
  samsung: 'Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-A546B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36',
  firefoxLinux: 'Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
  chromebook: 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
}

describe('deviceLabel', () => {
  it('names the browser and the system people actually use', () => {
    expect(deviceLabel(UA.chromeAndroid)).toBe('Chrome em Android')
    expect(deviceLabel(UA.safariIphone)).toBe('Safari em iPhone')
    expect(deviceLabel(UA.safariIpad)).toBe('Safari em iPad')
    expect(deviceLabel(UA.chromeWindows)).toBe('Chrome em Windows')
    expect(deviceLabel(UA.firefoxMac)).toBe('Firefox em macOS')
    expect(deviceLabel(UA.safariMac)).toBe('Safari em macOS')
    expect(deviceLabel(UA.firefoxLinux)).toBe('Firefox em Linux')
    expect(deviceLabel(UA.chromebook)).toBe('Chrome em ChromeOS')
  })

  it('is not fooled by browsers that also say Chrome or Safari, nor iPhones that say Mac OS X', () => {
    expect(deviceLabel(UA.edgeWindows)).toBe('Edge em Windows')
    expect(deviceLabel(UA.operaAndroid)).toBe('Opera em Android')
    expect(deviceLabel(UA.samsung)).toBe('Samsung Internet em Android')
    expect(deviceLabel(UA.chromeIphone)).toBe('Chrome em iPhone')
    expect(parseUserAgent(UA.safariIphone).os).toBe('iPhone')
  })

  it('says it does not know rather than guessing', () => {
    expect(deviceLabel(null)).toBe('Dispositivo desconhecido')
    expect(deviceLabel('')).toBe('Dispositivo desconhecido')
    expect(deviceLabel('curl/8.7.1')).toBe('Dispositivo desconhecido')
    expect(deviceLabel('node')).toBe('Dispositivo desconhecido')
    // A library on a known system is not a browser on it.
    expect(deviceLabel('okhttp/4.12.0 (Linux; Android 14)')).toBe('Dispositivo Android')
  })
})

describe('maskIp', () => {
  it('keeps the first two bytes of an IPv4 address', () => {
    expect(maskIp('102.218.10.20')).toBe('102.218.x.x')
    expect(maskIp('41.63.0.1')).toBe('41.63.x.x')
    expect(maskIp('::ffff:197.149.90.4')).toBe('197.149.x.x')
    expect(maskIp('102.218.10.20/32')).toBe('102.218.x.x')
  })

  it('keeps the /48 of an IPv6 address, expanding shorthand', () => {
    expect(maskIp('2c0f:f888:a0:1234:5678:9abc:def0:1')).toBe('2c0f:f888:a0::/48')
    expect(maskIp('2001:db8::1')).toBe('2001:db8:0::/48')
    expect(maskIp('2001:0db8:0000:0042::8a2e:0370:7334')).toBe('2001:db8:0::/48')
    expect(maskIp('::1')).toBe('0:0:0::/48')
  })

  it('returns null for nothing, or for something that is not an address', () => {
    expect(maskIp(null)).toBeNull()
    expect(maskIp('')).toBeNull()
    expect(maskIp('999.1.1.1')).toBeNull()
    expect(maskIp('not-an-ip')).toBeNull()
    expect(maskIp('1:2:3')).toBeNull()
    expect(maskIp('1::2::3')).toBeNull()
  })
})

describe('activityLabel', () => {
  const now = new Date('2026-12-05T12:00:00Z')
  const ago = (s: number) => new Date(now.getTime() - s * 1000)

  it('counts minutes, hours and days, then gives the date', () => {
    expect(activityLabel(ago(30), now)).toBe('agora mesmo')
    expect(activityLabel(ago(5 * 60), now)).toBe('há 5 min')
    expect(activityLabel(ago(3 * 3600), now)).toBe('há 3 h')
    expect(activityLabel(ago(26 * 3600), now)).toBe('há 1 dia')
    expect(activityLabel(ago(3 * 86400), now)).toBe('há 3 dias')
    expect(activityLabel(ago(10 * 86400), now)).toBe(formatSessionTime(ago(10 * 86400)))
    // A clock a little ahead is not "in the future".
    expect(activityLabel(new Date(now.getTime() + 5000), now)).toBe('agora mesmo')
  })

  it('shows times in Luanda (UTC+1)', () => {
    expect(formatSessionTime(new Date('2026-12-05T23:30:00Z'))).toBe('6 de dez. de 2026, 00:30')
    expect(formatSessionTime(new Date('2026-03-01T13:05:00Z'))).toBe('1 de mar. de 2026, 14:05')
  })
})
