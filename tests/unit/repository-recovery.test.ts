import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppRepository } from '../../src/main/storage/repository'
import { flushPendingJsonWrites } from '../../src/main/storage/json-store'
import { formatLocalDate } from '../../src/shared/date'
import { DEFAULT_SETTINGS } from '../../src/shared/types'
const dirs: string[] = []
const create = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sitesign-recovery-'))
  dirs.push(dir)
  return {
    dir,
    repo: new AppRepository(dir, { encrypt: (p) => 'enc:' + p, decrypt: (p) => p.slice(4) })
  }
}
afterEach(async () => {
  vi.restoreAllMocks()
  await flushPendingJsonWrites().catch(() => {})
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
describe('repository recovery and transactional backup', () => {
  const site = {
    name: '迁移站点',
    siteUrl: 'https://migration.test',
    authType: 'password' as const,
    enabled: true,
    loginRule: {},
    checkinRule: { mode: 'click' as const, successKeywords: ['成功'], alreadySignedKeywords: [] }
  }
  it('previews without writes and rejects a later malformed site without partial imports', () => {
    const { dir, repo } = create()
    expect(
      repo.previewBackup(JSON.stringify({ version: 1, sites: [site] })).entries[0].action
    ).toBe('add')
    expect(fs.existsSync(path.join(dir, 'sites.json'))).toBe(false)
    expect(() =>
      repo.importBackup(
        JSON.stringify({ sites: [site, { ...site, siteUrl: 'javascript:bad' }] }),
        'update'
      )
    ).toThrow()
    expect(repo.getSitesForRenderer()).toEqual([])
  })
  it('restores a checkpoint including secrets without exposing them in backup output', async () => {
    const { repo } = create()
    const created = repo.upsertSite({ ...site, loginRule: { password: 'keep-secret' } })
    repo.importBackup(
      JSON.stringify({
        version: 2,
        sites: [{ ...site, name: '新站' }],
        settings: { batchConcurrency: 3 }
      }),
      'update'
    )
    expect(repo.getSettings().batchConcurrency).toBe(3)
    expect(repo.exportBackupJson()).not.toContain('keep-secret')
    repo.restoreBackupCheckpoint()
    expect(repo.getSitesForRenderer()).toHaveLength(1)
    expect(await repo.decryptSitePasswordAsync(created.id)).toBe('keep-secret')
    expect(repo.getSettings().batchConcurrency).toBe(2)
  })
  it('persists unfinished targets and the manual queue across restart', () => {
    const { dir, repo } = create()
    repo.setRecoveryState({
      runId: 'r',
      date: '2026-12-11',
      startedAt: '2026-12-11T00:00:00Z',
      trigger: 'scheduled',
      targets: [{ siteId: 's', accountId: 'a' }],
      completedKeys: [],
      manualQueue: [
        {
          siteId: 's',
          accountId: 'a',
          siteName: '站点',
          partition: 'persist:a',
          url: 'https://migration.test',
          reason: '需要确认',
          queuedAt: '2026-12-11T00:00:00Z'
        }
      ]
    })
    const loaded = new AppRepository(dir, { encrypt: (p) => p, decrypt: (p) => p })
    expect(loaded.getRecoveryState()?.targets).toEqual([{ siteId: 's', accountId: 'a' }])
    expect(loaded.getRecoveryState()?.manualQueue).toHaveLength(1)
  })

  it('keeps template provenance in portable backups while redacting its baseline', () => {
    const { repo } = create()
    repo.upsertSite({
      ...site,
      template: {
        presetId: 'custom',
        version: 1,
        baseline: { checkinRule: { mode: 'click' }, loginRule: { password: 'baseline-secret' } }
      }
    })
    const backup = repo.exportBackupJson()
    expect(JSON.parse(backup).sites[0].template).toEqual({
      presetId: 'custom',
      version: 1,
      baseline: { checkinRule: { mode: 'click' }, loginRule: {} }
    })
    expect(backup).not.toContain('baseline-secret')
  })

  const seedHistory = async (dir: string, repo: AppRepository) => {
    const created = repo.upsertSite(site)
    const old = new Date(Date.now() - 2 * 86_400_000)
    const date = formatLocalDate(old)
    const timestamp = old.toISOString()
    fs.mkdirSync(repo.getEvidenceDir(), { recursive: true })
    const image = path.join(repo.getEvidenceDir(), 'retained.png')
    fs.writeFileSync(image, Buffer.from([137, 80, 78, 71]))
    repo.setSiteDailyStatus({
      siteId: created.id,
      date,
      status: 'failed',
      message: 'retained',
      updatedAt: timestamp
    })
    repo.addRun({
      id: 'retained',
      trigger: 'manual_all',
      date,
      startedAt: timestamp,
      finishedAt: timestamp,
      results: [
        {
          siteId: created.id,
          siteName: created.name,
          authType: 'password',
          status: 'failed',
          message: 'retained',
          startedAt: timestamp,
          finishedAt: timestamp,
          durationMs: 1,
          logs: [],
          evidence: { capturedAt: timestamp, url: site.siteUrl, screenshotFile: 'retained.png' }
        }
      ]
    })
    await repo.flushAsync()
    return {
      date,
      image,
      runs: fs.readFileSync(path.join(dir, 'runs.json'), 'utf-8'),
      daily: fs.readFileSync(path.join(dir, 'daily-status.json'), 'utf-8')
    }
  }

  it('retains history and evidence when migration finalization fails after changing retention', async () => {
    const { dir, repo } = create()
    const before = await seedHistory(dir, repo)
    const checkpointPath = path.join(dir, 'migration-checkpoint.json')
    const rename = fs.renameSync.bind(fs)
    let failed = false
    vi.spyOn(fs, 'renameSync').mockImplementation((source, target) => {
      if (
        target === checkpointPath &&
        !failed &&
        JSON.parse(fs.readFileSync(source, 'utf-8')).pending === false
      ) {
        failed = true
        throw new Error('finalization failed')
      }
      rename(source, target)
    })
    expect(() =>
      repo.importBackup(
        JSON.stringify({
          version: 2,
          sites: [{ ...site, name: '新站' }],
          settings: { logRetentionDays: 1 }
        }),
        'update'
      )
    ).toThrow('finalization failed')
    expect(repo.getSettings().logRetentionDays).toBe(30)
    expect(repo.getSitesForRenderer()).toHaveLength(1)
    expect(repo.getRuns()).toHaveLength(1)
    expect(fs.readFileSync(path.join(dir, 'runs.json'), 'utf-8')).toBe(before.runs)
    expect(fs.readFileSync(path.join(dir, 'daily-status.json'), 'utf-8')).toBe(before.daily)
    expect(fs.existsSync(before.image)).toBe(true)
  })

  it('prunes retention only after migration commits and reports subsequent cleanup failures separately', async () => {
    const { dir, repo } = create()
    const before = await seedHistory(dir, repo)
    const checkpointPath = path.join(dir, 'migration-checkpoint.json')
    const rename = fs.renameSync.bind(fs)
    vi.spyOn(fs, 'renameSync').mockImplementation((source, target) => {
      if (target === path.join(dir, 'runs.json')) {
        expect(JSON.parse(fs.readFileSync(checkpointPath, 'utf-8')).pending).toBe(false)
        throw new Error('cleanup failed')
      }
      rename(source, target)
    })
    expect(
      repo.importBackup(
        JSON.stringify({
          version: 2,
          sites: [{ ...site, name: '新站' }],
          settings: { logRetentionDays: 1 }
        }),
        'update'
      )
    ).toEqual({ imported: 1, updated: 0 })
    expect(repo.getSitesForRenderer()).toHaveLength(2)
    expect(repo.getSettings().logRetentionDays).toBe(1)
    expect(JSON.parse(fs.readFileSync(checkpointPath, 'utf-8')).pending).toBe(false)
    expect(repo.getStorageWarnings().join(' ')).toContain('清理失败')
    expect(repo.getRuns()).toHaveLength(1)
    expect(repo.getDailyStatus(before.date)).not.toEqual({})
    expect(fs.existsSync(before.image)).toBe(true)
  })

  it('keeps daily status in memory when postcommit retention persistence fails', async () => {
    const { dir, repo } = create()
    const before = await seedHistory(dir, repo)
    const rename = fs.renameSync.bind(fs)
    vi.spyOn(fs, 'renameSync').mockImplementation((source, target) => {
      if (target === path.join(dir, 'daily-status.json')) throw new Error('daily cleanup failed')
      rename(source, target)
    })
    repo.importBackup(JSON.stringify({ sites: [], settings: { logRetentionDays: 1 } }), 'update')
    expect(repo.getDailyStatus(before.date)).not.toEqual({})
    expect(fs.readFileSync(path.join(dir, 'daily-status.json'), 'utf-8')).toBe(before.daily)
    expect(repo.getStorageWarnings().join(' ')).toContain('清理失败')
  })

  it('applies shorter retention after a successful migration', async () => {
    const { dir, repo } = create()
    const before = await seedHistory(dir, repo)
    repo.importBackup(
      JSON.stringify({ version: 2, sites: [], settings: { logRetentionDays: 1 } }),
      'update'
    )
    expect(repo.getRuns()).toEqual([])
    expect(repo.getDailyStatus(before.date)).toEqual({})
    expect(fs.existsSync(before.image)).toBe(false)
  })

  it.each(['sites.json', 'settings.json', 'migration-checkpoint.json'])(
    'recovers a partial checkpoint restore after failure writing %s',
    async (fileName) => {
      const { dir, repo } = create()
      repo.upsertSite({ ...site, loginRule: { password: 'retained-password' } })
      repo.importBackup(
        JSON.stringify({
          version: 2,
          sites: [{ ...site, name: '新站' }],
          settings: { batchConcurrency: 3 }
        }),
        'update'
      )
      const checkpointPath = path.join(dir, 'migration-checkpoint.json')
      const rename = fs.renameSync.bind(fs)
      vi.spyOn(fs, 'renameSync').mockImplementation((source, target) => {
        if (
          target === path.join(dir, fileName) &&
          (fileName !== 'migration-checkpoint.json' ||
            JSON.parse(fs.readFileSync(source, 'utf-8')).pending === false)
        )
          throw new Error('restore failed')
        rename(source, target)
      })
      expect(() => repo.restoreBackupCheckpoint()).toThrow('restore failed')
      expect(JSON.parse(fs.readFileSync(checkpointPath, 'utf-8')).pending).toBe(true)
      expect(repo.getSitesForRenderer()).toHaveLength(2)
      expect(repo.getSettings().batchConcurrency).toBe(3)
      vi.restoreAllMocks()
      const reloaded = new AppRepository(dir, {
        encrypt: (p) => 'enc:' + p,
        decrypt: (p) => p.slice(4)
      })
      expect(reloaded.getSitesForRenderer()).toHaveLength(1)
      expect(reloaded.getSettings().batchConcurrency).toBe(2)
      expect(await reloaded.decryptSitePasswordAsync(reloaded.getSitesForRenderer()[0].id)).toBe(
        'retained-password'
      )
      expect(JSON.parse(fs.readFileSync(checkpointPath, 'utf-8')).pending).toBe(false)
    }
  )

  it('sanitizes template baselines before persistence and renderer replies, including legacy raw sites', () => {
    const { dir, repo } = create()
    const template = {
      presetId: 'custom',
      version: 2,
      baseline: {
        loginRule: {
          password: 'plain-baseline',
          encryptedPassword: 'cipher-baseline',
          username: 'private-user',
          loggedInSelector: '#user'
        },
        checkinRule: {
          mode: 'fetch',
          fetchHeaders: { Authorization: 'private-token' },
          fetchBody: 'private-body'
        },
        accounts: [{ password: 'account-baseline' }],
        steps: [{ type: 'fill', selector: '#generic', value: 'step-baseline' }]
      }
    }
    const created = repo.upsertSite({ ...site, template })
    for (const text of [
      JSON.stringify(created),
      fs.readFileSync(path.join(dir, 'sites.json'), 'utf-8'),
      repo.exportBackupJson()
    ]) {
      for (const secret of [
        'plain-baseline',
        'cipher-baseline',
        'private-user',
        'private-token',
        'private-body',
        'account-baseline',
        'step-baseline'
      ])
        expect(text).not.toContain(secret)
    }
    const rawSites = repo.getSitesRaw()
    rawSites[0].template = template
    fs.writeFileSync(path.join(dir, 'sites.json'), JSON.stringify(rawSites))
    const loaded = new AppRepository(dir, { encrypt: (p) => p, decrypt: (p) => p })
    expect(loaded.getSitesForRenderer()[0].template?.baseline).toEqual({
      loginRule: { loggedInSelector: '#user' },
      checkinRule: { mode: 'fetch' }
    })
    const imported = create().repo
    imported.importBackup(repo.exportBackupJson(), 'update')
    expect(imported.getSitesForRenderer()[0].template).toEqual(created.template)
  })

  it.each([
    null,
    false,
    { presetId: 7, version: 1, baseline: {} },
    { presetId: '', version: 1, baseline: {} },
    { presetId: 'custom', version: '1', baseline: {} },
    { presetId: 'custom', version: 0, baseline: {} },
    { presetId: 'custom', version: 1, baseline: [] }
  ])('rejects invalid template source metadata %j before saving', (template) => {
    const { dir, repo } = create()
    expect(() =>
      repo.upsertSite({ ...site, template } as unknown as Parameters<
        AppRepository['upsertSite']
      >[0])
    ).toThrow()
    expect(fs.existsSync(path.join(dir, 'sites.json'))).toBe(false)
  })

  it.each([
    { loginRule: { loggedInSelector: { password: 'nested-secret' } } },
    {
      checkinRule: {
        responseAssertion: { jsonPath: 'ok', equals: { encryptedPassword: 'nested-secret' } }
      }
    },
    { steps: [{ type: 'click', selector: { password: 'nested-secret' } }] }
  ])(
    'rejects wrong-shaped allowlisted baseline fields %j before persistence or renderer reply',
    (baseline) => {
      const { dir, repo } = create()
      const input = { ...site, template: { presetId: 'custom', version: 1, baseline } }
      expect(() => repo.upsertSite(input)).toThrow('模板来源')
      expect(fs.existsSync(path.join(dir, 'sites.json'))).toBe(false)
      expect(repo.getSitesForRenderer()).toEqual([])
    }
  )

  it('validates all template metadata during preview and before writing a migration checkpoint', () => {
    const { dir, repo } = create()
    repo.upsertSite(site)
    repo.importBackup(JSON.stringify({ sites: [] }), 'update')
    const before = new Map(
      fs.readdirSync(dir).map((name) => [name, fs.readFileSync(path.join(dir, name), 'utf-8')])
    )
    const backup = JSON.stringify({
      sites: [site, { ...site, template: { presetId: 'custom', version: 'bad', baseline: {} } }]
    })
    expect(repo.previewBackup(backup).errors).toHaveLength(1)
    expect(() => repo.importBackup(backup, 'update')).toThrow('模板来源')
    expect(fs.readdirSync(dir).sort()).toEqual([...before.keys()].sort())
    for (const [name, content] of before)
      expect(fs.readFileSync(path.join(dir, name), 'utf-8')).toBe(content)
  })

  it.each<[string, unknown]>([
    ['sites.json', {}],
    ['sites.json', [{ id: 'bad', loginRule: null }]],
    ['settings.json', { scheduleTimes: {} }],
    ['daily-status.json', null],
    ['daily-status.json', { byDate: { today: [] } }],
    ['runs.json', {}],
    ['runs.json', [{ startedAt: new Date().toISOString(), results: {} }]],
    ['recovery.json', { targets: 'bad' }],
    ['migration-checkpoint.json', { pending: true, sites: null, settings: {} }]
  ])('recovers wrong-shaped %s from its valid backup (%j)', (fileName, invalid) => {
    const { dir, repo } = create()
    repo.upsertSite({ ...site, loginRule: { password: 'preserved-password' } })
    const valid: Record<string, unknown> = {
      'sites.json': repo.getSitesRaw(),
      'settings.json': repo.getSettings(),
      'daily-status.json': { byDate: {}, lastScheduledKeys: [] },
      'runs.json': [],
      'recovery.json': {
        runId: 'old',
        trigger: 'scheduled',
        date: formatLocalDate(),
        startedAt: new Date().toISOString(),
        targets: [],
        completedKeys: [],
        manualQueue: []
      },
      'migration-checkpoint.json': {
        sites: repo.getSitesRaw(),
        settings: repo.getSettings(),
        pending: false
      }
    }
    fs.writeFileSync(path.join(dir, fileName + '.bak'), JSON.stringify(valid[fileName]))
    fs.writeFileSync(path.join(dir, fileName), JSON.stringify(invalid))
    const loaded = new AppRepository(dir, {
      encrypt: (p) => 'enc:' + p,
      decrypt: (p) => p.slice(4)
    })
    expect(loaded.getSitesForRenderer()).toHaveLength(1)
    expect(loaded.getSettings().scheduleTimes).toEqual(DEFAULT_SETTINGS.scheduleTimes)
    expect(loaded.getRuns()).toEqual([])
    expect(
      fs.readdirSync(dir).filter((name) => name.startsWith(fileName + '.corrupt-'))
    ).toHaveLength(1)
    expect(JSON.parse(fs.readFileSync(path.join(dir, fileName), 'utf-8'))).toEqual(valid[fileName])
    expect(loaded.getStorageWarnings().join(' ')).toContain('恢复')
  })

  it('preserves valid legacy shapes and optional recovery target progress fields', () => {
    const { dir } = create()
    fs.writeFileSync(
      path.join(dir, 'settings.json'),
      JSON.stringify({ cfAutoWaitSeconds: 2.5, scheduleTimes: [' 09:00 '], legacyOption: true })
    )
    fs.writeFileSync(path.join(dir, 'daily-status.json'), '{}')
    const recovery = {
      runId: 'old',
      trigger: 'scheduled',
      date: formatLocalDate(),
      startedAt: new Date().toISOString(),
      targets: [
        { siteId: 'site', phase: 'started', balanceBefore: 0 },
        { siteId: 'other', phase: 'pending' }
      ],
      completedKeys: [],
      manualQueue: []
    }
    fs.writeFileSync(path.join(dir, 'recovery.json'), JSON.stringify(recovery))
    const loaded = new AppRepository(dir, { encrypt: (p) => p, decrypt: (p) => p })
    expect(loaded.getSettings().cfAutoWaitSeconds).toBe(2.5)
    expect(loaded.getSettings().scheduleTimes).toEqual([' 09:00 '])
    expect(loaded.getRecoveryState()).toEqual(recovery)
    expect(fs.readdirSync(dir).some((name) => name.includes('.corrupt-'))).toBe(false)
  })

  it('persists standalone & site-linked prompts, detaches siteId on site delete, and migrates prompts with backup & checkpoint rollback', () => {
    const { dir, repo } = create()
    const createdSite = repo.upsertSite(site)
    const globalPrompt = repo.upsertPrompt({
      title: '代码审查模板',
      content: '请指出边界问题与潜在性能瓶颈',
      tags: ['开发', 'CodeReview'],
      pinned: true
    })
    const linkedPrompt = repo.upsertPrompt({
      title: '站点专用润色',
      content: '将以下技术文档改为简洁中文',
      tags: ['写作'],
      siteId: createdSite.id
    })

    expect(repo.getPrompts().map((p) => p.id)).toEqual([globalPrompt.id, linkedPrompt.id])

    // Export backup includes prompts
    const backupText = repo.exportBackupJson()
    const parsedBackup = JSON.parse(backupText) as { prompts: Array<{ title: string }> }
    expect(parsedBackup.prompts.map((p) => p.title)).toEqual(['代码审查模板', '站点专用润色'])

    // Deleting a linked site keeps the prompt intact as a global prompt
    repo.deleteSite(createdSite.id)
    expect(repo.getPrompts().find((p) => p.id === linkedPrompt.id)?.siteId).toBeUndefined()
    expect(repo.getPrompts()).toHaveLength(2)

    // Preview & import backup into a fresh repository, then test checkpoint restore
    const target = create().repo
    target.upsertPrompt({ title: '代码审查模板', content: '旧内容' })
    const preview = target.previewBackup(backupText)
    expect(preview.promptEntries).toEqual([
      { title: '代码审查模板', action: 'update' },
      { title: '站点专用润色', action: 'add' }
    ])
    target.importBackup(backupText, 'update')
    expect(target.getPrompts()).toHaveLength(2)
    expect(target.getPrompts().find((p) => p.title === '代码审查模板')?.content).toContain('边界问题')

    target.restoreBackupCheckpoint()
    expect(target.getPrompts()).toHaveLength(1)
    expect(target.getPrompts()[0].content).toBe('旧内容')

    // Cold reload reads prompts.json cleanly
    const reloaded = new AppRepository(dir, { encrypt: (p) => p, decrypt: (p) => p })
    expect(reloaded.getPrompts()).toHaveLength(2)
  })
})
