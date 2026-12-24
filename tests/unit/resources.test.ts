import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AppRepository } from '../../src/main/storage/repository'
import {
  resourceRows,
  resourceTotals,
  validateResourceEdit,
  balanceQuery
} from '../../src/shared/resources'
import type { SiteConfig, RunRecord, SiteUpsertInput } from '../../src/shared/types'
const input: SiteUpsertInput = {
  name: 'Site',
  enabled: true,
  siteUrl: 'https://example.test',
  authType: 'password',
  loginRule: { password: 'private' },
  checkinRule: { mode: 'click', successKeywords: [], alreadySignedKeywords: [] },
  accounts: ['a', 'b'].map((id) => ({
    id,
    label: id,
    authType: 'password',
    enabled: true,
    password: 'private'
  }))
}
const dirList: string[] = []
afterEach(() => {
  for (const dir of dirList.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
describe('account resources', () => {
  it('stores account-only edits without affecting scheduling, credentials, siblings or retry evidence', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sitesign-resource-'))
    dirList.push(dir)
    const create = () =>
      new AppRepository(dir, { encrypt: (s) => 'cipher' + s, decrypt: (s) => s.slice(6) })
    const repo = create()
    const site = repo.upsertSite(input)
    expect(() => repo.editResource(site.id, undefined, { label: 'test' })).toThrow()
    expect(() => repo.editResource(site.id, 'missing', { label: 'test' })).toThrow()
    const changed = repo.editResource(site.id, 'a', {
      label: '绘图',
      unit: '张',
      amount: 0,
      low: 2,
      expiresOn: '2026-12-26'
    })
    expect(changed.updatedAt).toBe(site.updatedAt)
    expect(changed.accounts![0].resource).toMatchObject({
      label: '绘图',
      observation: { value: 0, source: 'manual' }
    })
    expect(changed.accounts![1].resource).toBeUndefined()
    expect(JSON.stringify(changed)).not.toContain('private')
    expect(repo.getRuns()).toEqual([])
    const reload = create()
    expect(reload.getSitesForRenderer()[0].accounts![0].resource).toEqual(
      changed.accounts![0].resource
    )
    expect(await reload.decryptSitePasswordAsync(site.id, 'a')).toBe('private')
    const saved = reload.upsertSite({ ...input, id: site.id, name: 'Renamed' })
    expect(saved.accounts![0].resource?.label).toBe('绘图')
    expect(
      reload.editResource(site.id, 'a', { unit: '张', label: '改名' }).accounts![0].resource
        ?.observation
    ).toEqual(changed.accounts![0].resource?.observation)
  })
  it.each([
    { amount: Infinity },
    { low: -2 },
    { expiresOn: '2026-02-30' },
    { unit: 42 },
    { observation: {} },
    { amount: 4, url: 'https://evil.test' }
  ])('rejects malformed edits %#', (edit) => expect(() => validateResourceEdit(edit)).toThrow())
  it('keeps amounts isolated, uses only confirmed positive deltas once and skips copied idempotent records', () => {
    const site = {
      ...input,
      id: 's',
      accounts: [
        { ...input.accounts![0], resource: { expiresOn: '2026-12-25', low: 5, unit: '元' } },
        input.accounts![1]
      ]
    } as SiteConfig
    const run = (
      day: string,
      accountId: string,
      after: number,
      delta: number,
      unit: string,
      message = 'ok'
    ) =>
      ({
        date: day,
        trigger: 'scheduled',
        results: [
          {
            siteId: 's',
            accountId,
            status: 'success',
            message,
            finishedAt: day + 'T08:00:00Z',
            verification: 'balance_verified',
            balance: { after, delta, unit }
          }
        ]
      }) as RunRecord
    const runs = [
      run('2026-12-24', 'a', 3, 2, '元'),
      run('2026-12-23', 'a', 1, 1, '元'),
      run('2026-12-24', 'b', 100, 4, '积分'),
      run('2026-12-24', 'a', 500, 50, '元', '幂等跳过')
    ]
    const rows = resourceRows([site], [...runs, ...runs], {}, '2026-12-24')
    const unknown = run('2026-12-22', 'a', 30, 30, '')
    expect(resourceRows([site], [...runs, unknown], {}, '2026-12-24')[0].week).toBe(3)
    expect(rows[0]).toMatchObject({ value: 3, today: 2, week: 3, low: true, expiry: 'soon' })
    expect(rows[1]).toMatchObject({ value: 100, today: 4, week: 4, low: false })
    expect(resourceTotals(rows)).toEqual([
      { unit: '元', today: 2, week: 3 },
      { unit: '积分', today: 4, week: 4 }
    ])
    expect(resourceRows([site], [], {}, '2026-12-26')[0]).toMatchObject({
      value: undefined,
      expiry: 'expired',
      low: false
    })
  })
  it('never fetches an unconfigured, POST, off-origin or check-in balance endpoint', () => {
    const site = {
      ...input,
      checkinRule: { ...input.checkinRule, mode: 'fetch', fetchUrl: '/submit', fetchMethod: 'GET' }
    } as SiteConfig
    expect(balanceQuery(site)).toBeUndefined()
    for (const url of ['/submit?x=1', 'https://evil.test/x'])
      expect(
        balanceQuery({ ...site, verify: { enabled: true, url, mode: 'fetch_json' } })
      ).toBeUndefined()
    expect(
      balanceQuery({
        ...site,
        verify: { enabled: true, url: '/coins', method: 'POST', mode: 'fetch_json' }
      })
    ).toBeUndefined()
    expect(
      balanceQuery({ ...site, verify: { enabled: true, url: '/coins', mode: 'fetch_json' } })?.url
    ).toBe('https://example.test/coins')
  })
})
