import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { AppRepository } from '../../src/main/storage/repository'
const dirs: string[] = []
const create = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sitesign-recovery-'))
  dirs.push(dir)
  return {
    dir,
    repo: new AppRepository(dir, { encrypt: (p) => 'enc:' + p, decrypt: (p) => p.slice(4) })
  }
}
afterEach(() => {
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
  it('restores a checkpoint including secrets without exposing them in backup output', () => {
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
    expect(repo.decryptSitePassword(created.id)).toBe('keep-secret')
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
})
