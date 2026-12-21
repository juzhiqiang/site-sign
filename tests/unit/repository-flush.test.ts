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

  it('deduplicates addRun() + flushAsync() into a single runs.json write and skips no-op recovery updates', async () => {
    const { dir, repo } = setup()
    const runsPath = path.join(dir, 'runs.json')
    const recoveryPath = path.join(dir, 'recovery.json')
    const rename = vi.spyOn(fs, 'renameSync')

    repo.addRun({
      id: 'single-write-run',
      trigger: 'manual_all',
      date: formatLocalDate(),
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      results: []
    })
    await repo.flushAsync()

    const runsRenames = rename.mock.calls.filter(([, target]) => String(target) === runsPath)
    expect(runsRenames).toHaveLength(1)

    await repo.setRecoveryStateAsync({
      runId: 'rec-1',
      trigger: 'manual_all',
      date: formatLocalDate(),
      startedAt: new Date().toISOString(),
      targets: [{ siteId: 's1', phase: 'started' }],
      completedKeys: [],
      manualQueue: []
    })
    rename.mockClear()
    await repo.updateRecoveryStateAsync('rec-1', (cur) => cur)
    const recoveryRenames = rename.mock.calls.filter(([, target]) => String(target) === recoveryPath)
    expect(recoveryRenames).toHaveLength(0)
  })

  it('bounds excessive per-site logs on addRun and omits logs for older runs in getRunsForSnapshot', async () => {
    const { repo } = setup()
    const now = new Date().toISOString()
    const longMsg = 'x'.repeat(800)
    const bigLogs = Array.from({ length: 120 }, (_, i) => ({
      timestamp: now,
      level: 'info' as const,
      phase: 'checking_in' as const,
      message: i === 0 ? longMsg : `step-${i}`
    }))

    for (let i = 0; i < 25; i += 1) {
      repo.addRun({
        id: `run-${i}`,
        trigger: 'manual_all',
        date: formatLocalDate(),
        startedAt: now,
        finishedAt: now,
        results: [
          {
            siteId: 's1',
            siteName: 'Site 1',
            authType: 'password',
            status: 'success',
            message: 'ok',
            startedAt: now,
            finishedAt: now,
            durationMs: 10,
            logs: i === 0 ? bigLogs : [{ timestamp: now, level: 'info', phase: 'success', message: `log-${i}` }]
          }
        ]
      })
    }
    await repo.flushAsync()

    const oldestStored = repo.getRunById('run-0')!
    expect(oldestStored.results[0].logs).toHaveLength(80)
    expect(oldestStored.results[0].logs[0].message.length).toBeLessThanOrEqual(501)

    const snapshotRuns = repo.getRunsForSnapshot(20)
    expect(snapshotRuns).toHaveLength(25)
    // Newest 20 keep full logs
    expect(snapshotRuns[0].logsOmitted).toBeUndefined()
    expect(snapshotRuns[0].results[0].logs).toHaveLength(1)
    // Older runs omit logs for lean snapshot IPC while full record stays available by ID
    expect(snapshotRuns[24].id).toBe('run-0')
    expect(snapshotRuns[24].logsOmitted).toBe(true)
    expect(snapshotRuns[24].results[0].logs).toEqual([])
    expect(repo.getRunById('run-0')?.results[0].logs).toHaveLength(80)
  })
})
