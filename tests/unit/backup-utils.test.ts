import { describe, expect, it } from 'vitest'
import { parseBackup, redactSecrets } from '../../src/shared/backup-utils'
describe('backup validation', () => {
  const site = {
    name: '站点',
    siteUrl: 'https://example.com',
    authType: 'password',
    enabled: true,
    loginRule: {},
    checkinRule: { mode: 'click', successKeywords: ['成功'], alreadySignedKeywords: [] }
  }
  it('accepts legacy and versioned backups but rejects all invalid inputs before import', () => {
    expect(parseBackup(JSON.stringify({ version: 1, sites: [site] })).sites).toHaveLength(1)
    expect(() => parseBackup(JSON.stringify({ version: 999, sites: [site] }))).toThrow()
    expect(() =>
      parseBackup(JSON.stringify({ sites: [site, { ...site, siteUrl: 'file:///x' }] }))
    ).toThrow()
    expect(() =>
      parseBackup(JSON.stringify({ sites: [site], settings: { scheduleTimes: ['25:00'] } }))
    ).toThrow()
  })
  it('redacts nested credentials, session values and sensitive request headers', () => {
    const safe = redactSecrets({
      password: 'secret',
      encryptedPassword: 'cipher',
      fetchHeaders: {
        Authorization: 'token',
        Cookie: 'session',
        'X-Api-Key': 'key',
        Accept: 'json'
      },
      steps: [{ type: 'fill', selector: 'input[type=password]', value: 'password-value' }]
    })
    const text = JSON.stringify(safe)
    for (const secret of ['secret', 'cipher', 'token', 'session', 'password-value'])
      expect(text).not.toContain(secret)
    expect(text).toContain('json')
  })
})
