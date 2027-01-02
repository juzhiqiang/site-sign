import fs from 'fs'
import os from 'os'
import path from 'path'
import crypto from 'crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { AppRepository } from '../../src/main/storage/repository'
import { createElectronSecretCipher, type SecretCipher } from '../../src/main/storage/secrets'

const mockCipher: SecretCipher = {
  encrypt: (plain) => `enc:${Buffer.from(plain, 'utf-8').toString('base64')}`,
  decrypt: (encoded) => Buffer.from(encoded.replace(/^enc:/, ''), 'base64').toString('utf-8')
}

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sitesign-repo-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('AppRepository', () => {
  it('moves only old-origin addresses with the complete account workflows and resources', () => {
    const dir = makeTempDir()
    const repo = new AppRepository(dir, mockCipher)
    const old = 'https://img.demo.test'
    const site = repo.upsertSite({
      name: '旧站',
      siteUrl: old + '/',
      loginUrl: 'https://login.demo.test/sso',
      checkinUrl: old + '/daily?lang=zh#today',
      authType: 'manual',
      enabled: true,
      loginRule: { preLoginSteps: [{ type: 'goto', url: old + '/start' }] },
      checkinRule: {
        mode: 'manual',
        successKeywords: [],
        alreadySignedKeywords: [],
        statusQuery: { url: old + '/status', jsonPath: 'ok', equals: true }
      },
      verify: { enabled: true, mode: 'fetch_json', url: old + '/balance', jsonPath: 'amount' },
      steps: [
        { type: 'goto', url: old + '/panel' },
        { type: 'fetch', url: old + '/submit', method: 'POST' }
      ],
      accounts: ['a', 'b'].map((id) => ({
        id,
        label: id,
        enabled: true,
        authType: 'password',
        username: id,
        password: 'local-only'
      }))
    })
    for (const id of ['a', 'b']) {
      repo.saveWorkflows(site.id, id, {
        mode: 'custom',
        login: [],
        balance: [],
        checkin: [
          { id: 'go', name: id, action: 'goto', url: old + '/daily' },
          { id: 'relative', name: id, action: 'goto', url: '/relative' },
          { id: 'ok', name: id, action: 'signed', selector: '#done', text: '已签到' }
        ]
      })
    }
    repo.editResource(site.id, 'a', { amount: 12 })
    expect(() => repo.updateWorkflowOrigin(site.id, 'https://demo.test.fake')).toThrow()
    const updated = repo.updateWorkflowOrigin(site.id, 'https://demo.test')
    expect(updated.siteUrl).toBe('https://demo.test/')
    expect(updated.verify?.url).toBe('https://demo.test/balance')
    expect(updated.checkinRule.statusQuery?.url).toBe('https://demo.test/status')
    expect(updated.loginRule.preLoginSteps?.[0]).toMatchObject({ url: 'https://demo.test/start' })
    expect(updated.steps?.[1]).toMatchObject({ url: 'https://demo.test/submit' })
    expect(updated.loginUrl).toBe('https://login.demo.test/sso')
    expect(updated.checkinUrl).toBe('https://demo.test/daily?lang=zh#today')
    expect(JSON.stringify(updated)).not.toContain('encryptedPassword')
    const reloaded = new AppRepository(dir, mockCipher)
    const accounts = reloaded.getSitesForRenderer()[0].accounts!
    expect(accounts[0].resource?.observation?.value).toBe(12)
    for (const a of accounts) {
      expect(a.workflows?.checkin[0]).toMatchObject({ name: a.id, url: 'https://demo.test/daily' })
      expect(a.workflows?.checkin[1].url).toBe('/relative')
      expect(a.hasPassword).toBe(true)
    }
  })

  it('persists independent local workflows and includes custom manual accounts in scheduling', async () => {
    const { isSiteAutoCompletedToday, hasAutoCheckinTarget, formatLedgerKey } =
      await import('../../src/shared/site-utils')
    const dir = makeTempDir()
    const repo = new AppRepository(dir, mockCipher)
    const input = {
      name: '测试站',
      siteUrl: 'https://demo.test',
      authType: 'manual',
      enabled: true,
      loginRule: {},
      checkinRule: { mode: 'manual', successKeywords: [], alreadySignedKeywords: [] },
      accounts: ['a', 'b'].map((id) => ({
        id,
        label: id,
        authType: 'manual' as const,
        enabled: true
      }))
    } satisfies import('../../src/shared/types').SiteUpsertInput
    const site = repo.upsertSite(input)
    const set = {
      mode: 'custom',
      login: [],
      balance: [],
      checkin: [{ id: 'a', action: 'success', selector: '#ok', name: '确认结果', text: '成功' }]
    } satisfies import('../../src/shared/workflows').WorkflowSet
    expect(() => repo.saveWorkflows(site.id, undefined, set)).toThrow()
    const saved = repo.saveWorkflows(site.id, 'a', set)
    expect(hasAutoCheckinTarget(saved)).toBe(true)
    expect(isSiteAutoCompletedToday(saved, {})).toBe(false)
    expect(saved.accounts?.[1].workflows).toBeUndefined()
    repo.saveWorkflows(site.id, 'b', set)
    set.checkin[0].name = '新名称'
    repo.saveWorkflows(site.id, 'b', set)
    repo.upsertSite({ ...input, id: site.id, name: '改名' })
    const reloaded = new AppRepository(dir, mockCipher).getSitesForRenderer()[0]
    expect(reloaded.accounts?.map((a) => a.workflows?.checkin[0].name)).toEqual([
      '确认结果',
      '新名称'
    ])
    expect(
      isSiteAutoCompletedToday(reloaded, {
        [formatLedgerKey(site.id, 'b')]: {
          siteId: site.id,
          date: '2026-12-25',
          updatedAt: '',
          message: '',
          status: 'success'
        }
      })
    ).toBe(false)
    expect(repo.exportSitesJson()).not.toContain('workflows')
  })

  it('preserves workflows and resources when the site URL only differs by a trailing slash or letter case', () => {
    const dir = makeTempDir()
    const repo = new AppRepository(dir, mockCipher)
    const singleInput = {
      name: '单账号归一化站',
      siteUrl: 'https://single.test',
      authType: 'manual' as const,
      enabled: true,
      loginRule: {},
      checkinRule: { mode: 'manual' as const, successKeywords: [], alreadySignedKeywords: [] }
    }
    const single = repo.upsertSite(singleInput)
    repo.saveWorkflows(single.id, undefined, {
      mode: 'custom',
      login: [],
      balance: [],
      checkin: [{ id: 'ok', action: 'success', selector: '#ok', name: '确认结果', text: '成功' }]
    })
    repo.editResource(single.id, undefined, { amount: 7 })
    const singleUpdated = repo.upsertSite({
      ...singleInput,
      id: single.id,
      siteUrl: 'https://SINGLE.test/'
    })
    expect(singleUpdated.workflows?.checkin[0].name).toBe('确认结果')
    expect(singleUpdated.resource?.observation?.value).toBe(7)

    const accountInput = {
      name: '多账号归一化站',
      siteUrl: 'https://demo.test',
      authType: 'manual' as const,
      enabled: true,
      loginRule: {},
      checkinRule: { mode: 'manual' as const, successKeywords: [], alreadySignedKeywords: [] },
      accounts: [{ id: 'a', label: 'a', authType: 'manual' as const, enabled: true }]
    }
    const accountSite = repo.upsertSite(accountInput)
    repo.saveWorkflows(accountSite.id, 'a', {
      mode: 'custom',
      login: [],
      balance: [],
      checkin: [{ id: 'ok', action: 'success', selector: '#ok', name: '账号流程', text: '成功' }]
    })
    repo.editResource(accountSite.id, 'a', { amount: 12 })
    const accountUpdated = repo.upsertSite({
      ...accountInput,
      id: accountSite.id,
      siteUrl: 'https://DEMO.test/'
    })
    expect(accountUpdated.accounts?.[0].workflows?.checkin[0].name).toBe('账号流程')
    expect(accountUpdated.accounts?.[0].resource?.observation?.value).toBe(12)

    const reloaded = new AppRepository(dir, mockCipher).getSitesForRenderer()
    const reloadedAccount = reloaded.find((s) => s.id === accountSite.id)?.accounts?.[0]
    expect(reloadedAccount?.workflows?.checkin[0].name).toBe('账号流程')
    expect(reloadedAccount?.resource?.observation?.value).toBe(12)
  })

  it('encrypts password on disk, strips ciphertext for renderer, and preserves password when omitted on update', async () => {
    const dir = makeTempDir()
    const repo = new AppRepository(dir, mockCipher)

    const created = repo.upsertSite({
      name: '账密测试站',
      siteUrl: 'https://demo.example.com',
      authType: 'password',
      enabled: true,
      loginRule: {
        username: 'alice@example.com',
        password: 'super-secret-password'
      },
      checkinRule: {
        mode: 'click',
        buttonText: '签到',
        successKeywords: ['签到成功'],
        alreadySignedKeywords: ['已签到']
      }
    })

    expect(created.loginRule.hasPassword).toBe(true)
    expect(created.loginRule.encryptedPassword).toBeUndefined()
    expect(await repo.decryptSitePasswordAsync(created.id)).toBe('super-secret-password')

    // Ensure disk file never contains plaintext password
    const diskText = fs.readFileSync(path.join(dir, 'sites.json'), 'utf-8')
    expect(diskText).not.toContain('super-secret-password')

    // Update name without passing password -> existing encrypted password must remain intact
    const updated = repo.upsertSite({
      id: created.id,
      name: '账密测试站改名',
      siteUrl: 'https://demo.example.com',
      authType: 'password',
      enabled: true,
      loginRule: {
        username: 'alice@example.com'
      },
      checkinRule: {
        mode: 'click',
        buttonText: '签到',
        successKeywords: ['签到成功'],
        alreadySignedKeywords: ['已签到']
      }
    })

    expect(updated.name).toBe('账密测试站改名')
    expect(updated.loginRule.hasPassword).toBe(true)
    expect(await repo.decryptSitePasswordAsync(created.id)).toBe('super-secret-password')
  })

  it('exports safe site JSON without secrets and imports cleanly', () => {
    const dirA = makeTempDir()
    const repoA = new AppRepository(dirA, mockCipher)
    repoA.upsertSite({
      name: 'Linux.do 中转站',
      siteUrl: 'https://relay.example.com',
      authType: 'linuxdo',
      enabled: true,
      loginRule: { oauthButtonText: 'Linux' },
      checkinRule: {
        mode: 'click',
        buttonText: '签到',
        successKeywords: ['签到成功'],
        alreadySignedKeywords: ['已签到']
      }
    })

    const exported = repoA.exportSitesJson()
    expect(exported).not.toContain('encryptedPassword')

    const dirB = makeTempDir()
    const repoB = new AppRepository(dirB, mockCipher)
    const firstSummary = repoB.importSitesWithSummary(exported)
    expect(firstSummary).toEqual({ imported: 1, updated: 0 })
    expect(repoB.getSitesForRenderer()[0].name).toBe('Linux.do 中转站')

    // Re-importing same JSON deduplicates by updating existing site instead of duplicating
    const secondSummary = repoB.importSitesWithSummary(exported)
    expect(secondSummary).toEqual({ imported: 0, updated: 1 })
    expect(repoB.getSitesForRenderer()).toHaveLength(1)
  })

  it('rejects non-http(s) URLs on upsert and preserves multi-account failures in daily ledger summary', () => {
    const dir = makeTempDir()
    const repo = new AppRepository(dir, mockCipher)

    expect(() =>
      repo.upsertSite({
        name: '恶意链接',
        siteUrl: 'javascript:alert(1)',
        authType: 'manual',
        enabled: true,
        loginRule: {},
        checkinRule: { mode: 'click', successKeywords: [], alreadySignedKeywords: [] }
      })
    ).toThrow()

    const multi = repo.upsertSite({
      name: '双账号站',
      siteUrl: 'https://dual.example.com',
      authType: 'password',
      enabled: true,
      loginRule: {},
      checkinRule: { mode: 'click', successKeywords: ['成功'], alreadySignedKeywords: ['已签'] },
      accounts: [
        {
          id: 'acct-1',
          label: 'A1',
          authType: 'password',
          partition: 'persist:p1',
          enabled: true,
          username: 'u1',
          password: 'p1'
        },
        {
          id: 'acct-2',
          label: 'A2',
          authType: 'password',
          partition: 'persist:p2',
          enabled: true,
          username: 'u2',
          password: 'p2'
        }
      ]
    })

    expect(repo.getAllConfiguredPartitions()).toEqual(
      expect.arrayContaining(['persist:p1', 'persist:p2'])
    )

    repo.setSiteDailyStatus(
      {
        siteId: multi.id,
        accountId: 'acct-1',
        accountLabel: 'A1',
        date: '2026-12-08',
        status: 'failed',
        message: '登录超时',
        updatedAt: '2026-12-08T09:00:01.000Z'
      },
      `${multi.id}::acct-1`
    )
    const afterSecond = repo.setSiteDailyStatus(
      {
        siteId: multi.id,
        accountId: 'acct-2',
        accountLabel: 'A2',
        date: '2026-12-08',
        status: 'success',
        message: '签到成功',
        updatedAt: '2026-12-08T09:00:05.000Z'
      },
      `${multi.id}::acct-2`
    )

    expect(afterSecond[multi.id].status).toBe('failed')
    expect(afterSecond[`${multi.id}::acct-2`].status).toBe('success')
  })

  it('uses per-installation random local key when safeStorage is unavailable and remains backward compatible with legacy aes:', () => {
    const dir = makeTempDir()
    const cipherA = createElectronSecretCipher(dir)
    const encryptedV2 = cipherA.encrypt('top-secret-value')
    expect(encryptedV2.startsWith('aes2:')).toBe(true)
    expect(fs.existsSync(path.join(dir, '.local-key'))).toBe(true)

    const cipherReloaded = createElectronSecretCipher(dir)
    expect(cipherReloaded.decrypt(encryptedV2)).toBe('top-secret-value')

    // Legacy static-key aes: payload created without dataDir still decrypts cleanly
    const legacyKey = crypto.createHash('sha256').update('sitesign-local-cipher-v1').digest()
    const iv = crypto.randomBytes(12)
    const legacyCipher = crypto.createCipheriv('aes-256-gcm', legacyKey, iv)
    const body = Buffer.concat([legacyCipher.update('legacy-pass', 'utf-8'), legacyCipher.final()])
    const legacyEnc =
      'aes:' + Buffer.concat([iv, legacyCipher.getAuthTag(), body]).toString('base64')
    expect(legacyEnc.startsWith('aes:')).toBe(true)
    expect(cipherReloaded.decrypt(legacyEnc)).toBe('legacy-pass')
  })

  it('reads evidence screenshots safely (blocking path traversal) and prunes orphaned files on clearLogs', async () => {
    const dir = makeTempDir()
    const repo = new AppRepository(dir, mockCipher)
    const evidenceDir = repo.getEvidenceDir()
    fs.mkdirSync(evidenceDir, { recursive: true })
    const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
    fs.writeFileSync(path.join(evidenceDir, 'fail-123.png'), pngBytes)

    const dataUrl = await repo.readEvidenceImageDataUrlAsync('fail-123.png')
    expect(dataUrl).toBe(`data:image/png;base64,${pngBytes.toString('base64')}`)

    // Reject traversal or non-png filenames
    expect(await repo.readEvidenceImageDataUrlAsync('../sites.json')).toBeNull()
    expect(await repo.readEvidenceImageDataUrlAsync('..\\sites.json')).toBeNull()
    expect(await repo.readEvidenceImageDataUrlAsync('evil.txt')).toBeNull()

    repo.clearLogs()
    expect(fs.existsSync(path.join(evidenceDir, 'fail-123.png'))).toBe(false)
  })

  it('returns incremental patches, persists cached New-Api-User IDs in compact JSON, and clears cache', () => {
    const dir = makeTempDir()
    const repo = new AppRepository(dir, mockCipher)
    const site = repo.upsertSite({
      name: 'Patch Multi',
      siteUrl: 'https://patch.example.com/checkin',
      enabled: true,
      authType: 'linuxdo',
      loginRule: {},
      checkinRule: {
        mode: 'click',
        successKeywords: ['签到成功'],
        alreadySignedKeywords: ['已签到']
      },
      accounts: [
        { id: 'a1', label: '一号', enabled: true, authType: 'linuxdo', partition: 'persist:p-a1' },
        { id: 'a2', label: '二号', enabled: true, authType: 'github', partition: 'persist:p-a2' }
      ]
    })
    const other = repo.upsertSite({
      name: 'Other Site',
      siteUrl: 'https://other.example.com/checkin',
      enabled: true,
      authType: 'manual',
      loginRule: {},
      checkinRule: {
        mode: 'click',
        successKeywords: ['签到成功'],
        alreadySignedKeywords: ['已签到']
      }
    })

    const pOther = repo.setSiteDailyStatusPatch(
      {
        siteId: other.id,
        date: '2026-12-10',
        status: 'success',
        message: '签到成功',
        updatedAt: '2026-12-10T09:00:00.000Z'
      },
      other.id,
      { deferFlush: true }
    )
    expect(Object.keys(pOther)).toEqual([other.id])

    const pSub = repo.setSiteDailyStatusPatch(
      {
        siteId: site.id,
        accountId: 'a1',
        accountLabel: '一号',
        date: '2026-12-10',
        status: 'success',
        message: '签到成功',
        updatedAt: '2026-12-10T09:01:00.000Z'
      },
      `${site.id}::a1`,
      { deferFlush: true }
    )
    // Patch contains only the sub-account key and the parent aggregate key, not unrelated sites
    expect(Object.keys(pSub).sort()).toEqual([site.id, `${site.id}::a1`].sort())

    repo.setCachedNewApiUserId(other.id, ' 42819 ')
    expect(repo.getCachedNewApiUserId(other.id)).toBe('42819')
    repo.flushSync()

    const rawDaily = fs.readFileSync(path.join(dir, 'daily-status.json'), 'utf8')
    expect(rawDaily.includes('\n  ')).toBe(false)

    const reloaded = new AppRepository(dir, mockCipher)
    expect(reloaded.getCachedNewApiUserId(other.id)).toBe('42819')
    expect(reloaded.getDailyStatus('2026-12-10')[other.id].status).toBe('success')

    reloaded.clearNewApiUserIdCache()
    reloaded.flushSync()
    expect(reloaded.getCachedNewApiUserId(other.id)).toBeUndefined()
  })
})
