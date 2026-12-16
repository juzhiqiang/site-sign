import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CheckinOrchestrator,
  type IdentityCheckerPort,
  type SiteRunnerPort
} from '../../src/main/engine/checkin-orchestrator'
import { validateIpcArguments } from '../../src/main/ipc/validation'
import { evaluateScheduleTick } from '../../src/main/scheduler/scheduler'
import { AppRepository } from '../../src/main/storage/repository'
import type { SecretCipher } from '../../src/main/storage/secrets'
import { IPC_CHANNELS } from '../../src/shared/ipc'
import {
  hasAutoCapableAccount,
  hasAutoCheckinTarget,
  isSiteAutoCheckinEnabled,
  matchesSiteSearch
} from '../../src/shared/site-utils'
import {
  DEFAULT_SETTINGS,
  type IdentityProvider,
  type IdentityState,
  type SiteConfig,
  type SiteRunResult
} from '../../src/shared/types'
import {
  buildInitialFormState,
  validateAndBuildSitePayload
} from '../../src/renderer/components/site-drawer/form-model'

const mockCipher: SecretCipher = {
  encrypt: (plain) => plain,
  decrypt: (encoded) => encoded
}

const tempDirs: string[] = []
function makeRepo(): AppRepository {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sitesign-auto-switch-'))
  tempDirs.push(dir)
  return new AppRepository(dir, mockCipher)
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Per-site autoCheckin switch (exclude from scheduled/catchup/runAll)', () => {
  it('evaluates hasAutoCheckinTarget vs hasAutoCapableAccount and matchesSiteSearch for autoCheckin=false', () => {
    const base: SiteConfig = {
      id: 's1',
      name: '示例站点',
      siteUrl: 'https://example.com',
      authType: 'password',
      enabled: true,
      autoCheckin: false,
      loginRule: {},
      checkinRule: { mode: 'click', successKeywords: ['成功'], alreadySignedKeywords: ['已签'] },
      createdAt: '2026-12-16T00:00:00.000Z',
      updatedAt: '2026-12-16T00:00:00.000Z'
    }

    expect(isSiteAutoCheckinEnabled(base)).toBe(false)
    expect(isSiteAutoCheckinEnabled({ autoCheckin: undefined })).toBe(true)
    expect(isSiteAutoCheckinEnabled({ autoCheckin: true })).toBe(true)
    expect(hasAutoCapableAccount(base)).toBe(true)
    expect(hasAutoCheckinTarget(base)).toBe(false)
    expect(hasAutoCheckinTarget({ ...base, autoCheckin: true })).toBe(true)
    expect(matchesSiteSearch(base, '不自动')).toBe(true)
  })

  it('skips scheduled and catch-up triggers when only autoCheckin=false sites are pending', () => {
    const excluded: SiteConfig = {
      id: 'excluded-1',
      name: '手动触发站',
      siteUrl: 'https://manual-trigger.example.com',
      authType: 'password',
      enabled: true,
      autoCheckin: false,
      loginRule: {},
      checkinRule: { mode: 'click', successKeywords: ['成功'], alreadySignedKeywords: ['已签'] },
      createdAt: '2026-12-16T00:00:00.000Z',
      updatedAt: '2026-12-16T00:00:00.000Z'
    }

    const exact = evaluateScheduleTick({
      now: new Date(2026, 11, 16, 9, 0, 5),
      settings: { ...DEFAULT_SETTINGS, scheduleEnabled: true, scheduleTimes: ['09:00'] },
      sites: [excluded],
      dailyStatus: {},
      hasTriggeredKey: () => false,
      allowCatchUp: true
    })
    expect(exact.shouldTrigger).toBe(false)

    const catchup = evaluateScheduleTick({
      now: new Date(2026, 11, 16, 10, 0, 0),
      settings: {
        ...DEFAULT_SETTINGS,
        scheduleEnabled: true,
        scheduleTimes: ['09:00'],
        catchUpMissedSchedule: true
      },
      sites: [excluded],
      dailyStatus: {},
      hasTriggeredKey: () => false,
      allowCatchUp: true
    })
    expect(catchup.shouldTrigger).toBe(false)
  })

  it('excludes autoCheckin=false sites from runAll (manual_all & scheduled) while allowing runSingle & runSelected', async () => {
    const repo = makeRepo()
    const autoSite = repo.upsertSite({
      name: '自动参与站',
      siteUrl: 'https://auto.example.com',
      authType: 'password',
      enabled: true,
      autoCheckin: true,
      loginRule: { username: 'u', password: 'p' },
      checkinRule: { mode: 'click', successKeywords: ['成功'], alreadySignedKeywords: ['已签'] }
    })
    const excludedSite = repo.upsertSite({
      name: '不参与自动站',
      siteUrl: 'https://noauto.example.com',
      authType: 'password',
      enabled: true,
      autoCheckin: false,
      loginRule: { username: 'u', password: 'p' },
      checkinRule: { mode: 'click', successKeywords: ['成功'], alreadySignedKeywords: ['已签'] }
    })

    const states: Record<IdentityProvider, IdentityState> = {
      linuxdo: { provider: 'linuxdo', status: 'authenticated' },
      github: { provider: 'github', status: 'authenticated' }
    }
    const identity: IdentityCheckerPort = {
      checkProvider: vi.fn(async (p: IdentityProvider) => ({ ...states[p] })),
      getStates: () => ({ linuxdo: { ...states.linuxdo }, github: { ...states.github } }),
      markUnauthenticated: (p, reason) => ({ provider: p, status: 'unauthenticated', error: reason })
    }

    const executedIds: string[] = []
    const runner: SiteRunnerPort = {
      executeAutoSite: vi.fn(async (ctx): Promise<SiteRunResult> => {
        executedIds.push(ctx.site.id)
        const now = new Date().toISOString()
        return {
          siteId: ctx.site.id,
          siteName: ctx.site.name,
          authType: ctx.site.authType,
          status: 'success',
          message: 'ok',
          startedAt: now,
          finishedAt: now,
          durationMs: 10,
          logs: []
        }
      })
    }

    const orch = new CheckinOrchestrator({
      repo,
      identity,
      runner,
      emit: vi.fn(),
      notifier: {
        onAuthExpired: vi.fn(),
        onCfManualRequired: vi.fn(),
        onManualQueueSummary: vi.fn(),
        onRunComplete: vi.fn()
      }
    })

    await orch.runAll('manual_all')
    expect(executedIds).toEqual([autoSite.id])

    executedIds.length = 0
    await orch.runAll('scheduled')
    expect(executedIds).toEqual([]) // autoSite already signed today (idempotent), excludedSite not included!

    // Selected-sites batch run MUST still run excludedSite
    executedIds.length = 0
    await orch.runSelected([excludedSite.id])
    expect(executedIds).toEqual([excludedSite.id])

    // Single-site manual trigger MUST still run excludedSite even after already signed
    executedIds.length = 0
    await orch.runSingle(excludedSite.id)
    expect(executedIds).toEqual([excludedSite.id])
  })

  it('persists toggleSiteAutoCheckin / toggleSitesAutoCheckin and preserves autoCheckin across backup export/import', () => {
    const repo = makeRepo()
    const s1 = repo.upsertSite({
      name: '站点 A',
      siteUrl: 'https://a.example.com',
      authType: 'linuxdo',
      enabled: true,
      loginRule: {},
      checkinRule: { mode: 'click', successKeywords: ['成功'], alreadySignedKeywords: ['已签'] }
    })
    const s2 = repo.upsertSite({
      name: '站点 B',
      siteUrl: 'https://b.example.com',
      authType: 'github',
      enabled: true,
      loginRule: {},
      checkinRule: { mode: 'click', successKeywords: ['成功'], alreadySignedKeywords: ['已签'] }
    })

    const updated1 = repo.toggleSiteAutoCheckin(s1.id, false)
    expect(updated1.autoCheckin).toBe(false)
    expect(updated1.enabled).toBe(true)

    const batchUpdated = repo.toggleSitesAutoCheckin([s1.id, s2.id], false)
    expect(batchUpdated.every((s) => s.autoCheckin === false)).toBe(true)

    const backupJson = repo.exportBackupJson()
    const repo2 = makeRepo()
    repo2.importBackup(backupJson, 'update')
    const imported = repo2.getSitesForRenderer()
    expect(imported.find((s) => s.name === '站点 A')?.autoCheckin).toBe(false)
    expect(imported.find((s) => s.name === '站点 B')?.autoCheckin).toBe(false)
  })

  it('validates TOGGLE_SITE_AUTO_CHECKIN and TOGGLE_SITES_AUTO_CHECKIN IPC payloads and SiteDrawer form state', () => {
    expect(() =>
      validateIpcArguments(IPC_CHANNELS.TOGGLE_SITE_AUTO_CHECKIN, ['site-1', false])
    ).not.toThrow()
    expect(() =>
      validateIpcArguments(IPC_CHANNELS.TOGGLE_SITE_AUTO_CHECKIN, ['site-1', 'yes'])
    ).toThrow()
    expect(() =>
      validateIpcArguments(IPC_CHANNELS.TOGGLE_SITES_AUTO_CHECKIN, [['site-1', 'site-2'], false])
    ).not.toThrow()
    expect(() =>
      validateIpcArguments(IPC_CHANNELS.TOGGLE_SITES_AUTO_CHECKIN, [[123], false])
    ).toThrow()

    const site: SiteConfig = {
      id: 'drawer-1',
      name: '抽屉测试站',
      siteUrl: 'https://drawer.example.com',
      authType: 'linuxdo',
      enabled: true,
      autoCheckin: false,
      loginRule: {},
      checkinRule: { mode: 'click', successKeywords: ['成功'], alreadySignedKeywords: ['已签'] },
      createdAt: '2026-12-16T00:00:00.000Z',
      updatedAt: '2026-12-16T00:00:00.000Z'
    }
    const form = buildInitialFormState(site)
    expect(form.autoCheckin).toBe(false)
    const built = validateAndBuildSitePayload(form, site)
    expect(built.ok).toBe(true)
    if (built.ok) {
      expect(built.payload.autoCheckin).toBe(false)
    }
  })
})
