import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppRepository } from '../../src/main/storage/repository'
import { formatLocalDate } from '../../src/shared/date'

const entries: Array<{ dir: string; repo: AppRepository }> = []
function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sitesign-flush-regression-'))
  const repo = new AppRepository(dir, { encrypt: (p) => p, decrypt: (p) => p })
  entries.push({ dir, repo })
  return { dir, repo }
}
afterEach(async () => {
  vi.restoreAllMocks()
  for (const { dir, repo } of entries.splice(0)) {
    await repo.flushAsync()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
const status = (message: string) => ({
  siteId: 's',
  date: formatLocalDate(),
  status: 'failed' as const,
  message,
  updatedAt: new Date().toISOString()
})
describe('repository flush state', () => {
  it('keeps dirty state after failed sync writes so a later flush retries it', async () => {
    const { dir, repo } = setup()
    repo.setSiteDailyStatusPatch(status('latest'), undefined, { deferFlush: true })
    const rename = fs.renameSync.bind(fs)
    const fail = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(to) === path.join(dir, 'daily-status.json')) throw new Error('disk full')
      rename(from, to)
    })
    expect(() => repo.flushSync()).toThrow('disk full')
    fail.mockRestore()
    await repo.flushAsync()
    expect(
      JSON.parse(fs.readFileSync(path.join(dir, 'daily-status.json'), 'utf8')).byDate[
        formatLocalDate()
      ].s.message
    ).toBe('latest')
  })
  it('drains a new daily mutation made while an older flush is in flight', async () => {
    const { dir, repo } = setup()
    repo.setSiteDailyStatusPatch(status('old'), undefined, { deferFlush: true })
    let release!: () => void
    let entered!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const started = new Promise<void>((resolve) => {
      entered = resolve
    })
    const write = fsp.writeFile.bind(fsp)
    let first = true
    vi.spyOn(fsp, 'writeFile').mockImplementation(async (file, data, options) => {
      if (first && String(file).includes('daily-status.json')) {
        first = false
        entered()
        await gate
      }
      await write(file, data, options)
    })
    const flushing = repo.flushAsync()
    await started
    repo.setSiteDailyStatusPatch(status('new'), undefined, { deferFlush: true })
    release()
    await flushing
    expect(
      JSON.parse(fs.readFileSync(path.join(dir, 'daily-status.json'), 'utf8')).byDate[
        formatLocalDate()
      ].s.message
    ).toBe('new')
  })
  it('does not discard in-memory history when clearing logs cannot be saved', async () => {
    const { dir, repo } = setup()
    repo.addRun({
      id: 'run',
      trigger: 'manual_all',
      date: formatLocalDate(),
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      results: []
    })
    await repo.flushAsync()
    const rename = fs.renameSync.bind(fs)
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(to) === path.join(dir, 'runs.json')) throw new Error('disk full')
      rename(from, to)
    })
    expect(() => repo.clearLogs()).toThrow('disk full')
    expect(repo.getRuns()).toHaveLength(1)
  })

  it('persists bulk site imports in a single atomic sites.json write', () => {
    const { dir, repo } = setup()
    const sitesPath = path.join(dir, 'sites.json')
    const rename = vi.spyOn(fs, 'renameSync')
    const batch = Array.from({ length: 10 }, (_, idx) => ({
      name: `批量站点 ${idx + 1}`,
      siteUrl: `https://bulk-${idx + 1}.example.com`,
      authType: 'password' as const,
      enabled: true,
      loginRule: {},
      checkinRule: { mode: 'click' as const, successKeywords: ['成功'], alreadySignedKeywords: [] }
    }))
    const res = repo.importSitesWithSummary(JSON.stringify({ version: 1, sites: batch }))
    expect(res).toEqual({ imported: 10, updated: 0 })
    const siteWrites = rename.mock.calls.filter(([, target]) => String(target) === sitesPath)
    expect(siteWrites).toHaveLength(1)
    expect(repo.getSitesReadonly()).toHaveLength(10)
  })

  it('reads evidence images asynchronously and flushes daily + recovery state asynchronously', async () => {
    const { repo } = setup()
    fs.mkdirSync(repo.getEvidenceDir(), { recursive: true })
    fs.writeFileSync(path.join(repo.getEvidenceDir(), 'sample.png'), Buffer.from([137, 80, 78, 71]))
    expect(await repo.readEvidenceImageDataUrlAsync('sample.png')).toMatch(/^data:image\/png;base64,/)
    expect(await repo.readEvidenceImageDataUrlAsync('../secret.png')).toBeNull()

    repo.setSiteDailyStatusPatch(status('async-ok'), undefined, { deferFlush: true })
    await repo.flushDailyOnlyAsync()
    await repo.setRecoveryStateAsync({
      runId: 'run-async',
      trigger: 'manual_all',
      date: formatLocalDate(),
      startedAt: new Date().toISOString(),
      targets: [{ siteId: 's', phase: 'pending' }],
      completedKeys: [],
      manualQueue: []
    })
    await repo.updateRecoveryStateAsync('run-async', (cur) => ({
      ...cur,
      completedKeys: ['s']
    }))
    expect(repo.getRecoveryState()?.completedKeys).toEqual(['s'])
  })
})
