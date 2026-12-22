import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CheckinOrchestrator } from '../../src/main/engine/checkin-orchestrator'
import { AppRepository } from '../../src/main/storage/repository'
import { appendRunWalEntry, replayRunWal } from '../../src/main/storage/run-wal'
import { formatLocalDate } from '../../src/shared/date'

const dirs: string[] = []
afterEach(() => {
  while (dirs.length > 0) {
    fs.rmSync(dirs.pop()!, { recursive: true, force: true })
  }
})

describe('Batch append-only WAL persistence & crash replay', () => {
  it('replays phase, baseline, and completion entries after a crash while ignoring torn trailing lines', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sitesign-wal-'))
    dirs.push(dir)
    const repo = new AppRepository(dir, { encrypt: (p) => p, decrypt: (p) => p })
    const siteA = repo.upsertSite({
      name: 'Site A',
      siteUrl: 'https://a.example.com',
      authType: 'password',
      enabled: true,
      loginRule: {},
      checkinRule: { mode: 'click', successKeywords: ['ok'], alreadySignedKeywords: [] }
    })
    const siteB = repo.upsertSite({
      name: 'Site B',
      siteUrl: 'https://b.example.com',
      authType: 'password',
      enabled: true,
      loginRule: {},
      checkinRule: { mode: 'click', successKeywords: ['ok'], alreadySignedKeywords: [] }
    })

    const today = formatLocalDate()
    repo.setRecoveryState({
      runId: 'run-wal-1',
      trigger: 'manual_all',
      date: today,
      startedAt: new Date().toISOString(),
      targets: [
        { siteId: siteA.id, phase: 'pending' },
        { siteId: siteB.id, phase: 'pending' }
      ],
      completedKeys: [],
      manualQueue: []
    })

    const walPath = path.join(dir, 'run-journal.wal')
    await appendRunWalEntry(walPath, {
      op: 'phase',
      runId: 'run-wal-1',
      key: siteA.id,
      phase: 'started'
    })
    await appendRunWalEntry(walPath, {
      op: 'complete',
      runId: 'run-wal-1',
      key: siteA.id,
      date: today,
      dailyPatch: {
        [siteA.id]: {
          siteId: siteA.id,
          date: today,
          status: 'success',
          message: 'wal-ok',
          updatedAt: new Date().toISOString()
        }
      }
    })
    await appendRunWalEntry(walPath, {
      op: 'phase',
      runId: 'run-wal-1',
      key: siteB.id,
      phase: 'started'
    })
    await appendRunWalEntry(walPath, {
      op: 'baseline',
      runId: 'run-wal-1',
      key: siteB.id,
      balanceBefore: 12.5
    })
    // Simulate a torn partial write from power loss
    fs.appendFileSync(walPath, '{"op":"complete","runId":"run-wal-1",TRUNCATED', 'utf-8')

    // Cold restart reloads and replays WAL automatically
    const reloaded = new AppRepository(dir, { encrypt: (p) => p, decrypt: (p) => p })
    expect(reloaded.getDailyStatus(today)[siteA.id]?.message).toBe('wal-ok')
    const rec = reloaded.getRecoveryState()
    expect(rec?.completedKeys).toEqual([siteA.id])
    expect(rec?.targets.find((t) => t.siteId === siteB.id)).toMatchObject({
      phase: 'started',
      balanceBefore: 12.5
    })
    // WAL is compacted and cleaned on restart
    expect(fs.existsSync(walPath)).toBe(false)
  })

  it('eliminates mid-batch daily-status.json & recovery.json full rewrites during a 10-site batch', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sitesign-wal-batch-'))
    dirs.push(dir)
    const repo = new AppRepository(dir, { encrypt: (p) => p, decrypt: (p) => p })
    for (let i = 0; i < 10; i += 1) {
      repo.upsertSite({
        name: `S${i}`,
        siteUrl: `https://s${i}.example.com`,
        authType: 'password',
        enabled: true,
        loginRule: {},
        checkinRule: { mode: 'click', successKeywords: ['ok'], alreadySignedKeywords: [] }
      })
    }

    const dailyPath = path.join(dir, 'daily-status.json')
    const recoveryPath = path.join(dir, 'recovery.json')
    const rename = vi.spyOn(fs, 'renameSync')

    const orchestrator = new CheckinOrchestrator({
      repo,
      identity: {
        checkProvider: async (p) => ({ provider: p, status: 'authenticated' }),
        getStates: () => ({
          linuxdo: { provider: 'linuxdo', status: 'authenticated' },
          github: { provider: 'github', status: 'authenticated' }
        }),
        markUnauthenticated: (p) => ({ provider: p, status: 'unauthenticated' })
      },
      runner: {
        executeAutoSite: async (ctx) => {
          const now = new Date().toISOString()
          return {
            siteId: ctx.site.id,
            siteName: ctx.site.name,
            authType: ctx.site.authType,
            status: 'success',
            message: 'ok',
            startedAt: now,
            finishedAt: now,
            durationMs: 1,
            logs: []
          }
        }
      },
      emit: () => {}
    })

    await orchestrator.runAll()

    const dailyRenames = rename.mock.calls.filter(([, target]) => String(target) === dailyPath)
    const recoveryRenames = rename.mock.calls.filter(([, target]) => String(target) === recoveryPath)
    // Before WAL: 10+ daily renames and 22+ recovery renames. With WAL: 1 daily rename & 2 recovery renames (start + finish)!
    expect(dailyRenames.length).toBeLessThanOrEqual(2)
    expect(recoveryRenames.length).toBeLessThanOrEqual(2)
    expect(fs.existsSync(path.join(dir, 'run-journal.wal'))).toBe(false)
    rename.mockRestore()
  })

  it('replayRunWal returns no-op flags when WAL file does not exist', () => {
    const res = replayRunWal(path.join(os.tmpdir(), 'non-existent-sitesign.wal'), { byDate: {} })
    expect(res).toEqual({ replayedDaily: false, replayedRecovery: false })
  })
})
