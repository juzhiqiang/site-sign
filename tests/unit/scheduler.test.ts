import { describe, expect, it, vi } from 'vitest'
import { CheckinScheduler, evaluateScheduleTick } from '../../src/main/scheduler/scheduler'
import { DEFAULT_SETTINGS, type SiteConfig } from '../../src/shared/types'

const sampleSite: SiteConfig = {
  id: 'site-1',
  name: '示例站点',
  siteUrl: 'https://example.com',
  authType: 'password',
  enabled: true,
  loginRule: {},
  checkinRule: { mode: 'click', successKeywords: ['成功'], alreadySignedKeywords: ['已签'] },
  createdAt: '2026-12-07T00:00:00.000Z',
  updatedAt: '2026-12-07T00:00:00.000Z'
}

describe('evaluateScheduleTick', () => {
  it('catches up an occupied minute on a later regular tick and retries a rejected launch', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 11, 9, 0, 0))
    let busy = true
    const keys = new Set<string>()
    const trigger = vi.fn(async () => {})
    const scheduler = new CheckinScheduler({
      getContext: () => ({
        settings: DEFAULT_SETTINGS,
        sites: [sampleSite],
        dailyStatus: {},
        isRunning: busy
      }),
      hasTriggeredKey: (key) => keys.has(key),
      markTriggeredKey: (key) => {
        keys.add(key)
      },
      onTrigger: trigger
    })
    try {
      await scheduler.tick(false)
      vi.setSystemTime(new Date(2026, 11, 11, 9, 1, 0))
      busy = false
      trigger.mockRejectedValueOnce(new Error('launch rejected'))
      await expect(scheduler.tick(false)).rejects.toThrow('launch rejected')
      expect(keys.size).toBe(0)
      vi.setSystemTime(new Date(2026, 11, 11, 9, 2, 0))
      await scheduler.tick(false)
      expect(trigger).toHaveBeenCalledTimes(2)
      expect(keys.has('2026-12-11@09:00')).toBe(true)
      await scheduler.tick(false)
      expect(trigger).toHaveBeenCalledTimes(2)
    } finally {
      scheduler.stop()
      vi.useRealTimers()
    }
  })
  it('consumes every passed untriggered time slot in one catch-up run', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 11, 22, 0, 0))
    const keys = new Set<string>()
    const trigger = vi.fn(async () => {})
    const scheduler = new CheckinScheduler({
      getContext: () => ({
        settings: {
          ...DEFAULT_SETTINGS,
          scheduleTimes: ['09:00', '21:00'],
          catchUpMissedSchedule: true
        },
        sites: [sampleSite],
        dailyStatus: {},
        isRunning: false
      }),
      hasTriggeredKey: (key) => keys.has(key),
      markTriggeredKey: (key) => {
        keys.add(key)
      },
      onTrigger: trigger
    })
    try {
      const decision = evaluateScheduleTick({
        now: new Date(2026, 11, 11, 22, 0, 0),
        settings: {
          ...DEFAULT_SETTINGS,
          scheduleTimes: ['09:00', '21:00'],
          catchUpMissedSchedule: true
        },
        sites: [sampleSite],
        dailyStatus: {},
        hasTriggeredKey: (key) => keys.has(key),
        allowCatchUp: true
      })
      expect(decision.triggerType).toBe('catchup')
      expect(decision.consumedKeys).toEqual(['2026-12-11@09:00', '2026-12-11@21:00'])

      await scheduler.tick(true)
      expect(trigger).toHaveBeenCalledTimes(1)
      expect(keys.has('2026-12-11@09:00')).toBe(true)
      expect(keys.has('2026-12-11@21:00')).toBe(true)
      await scheduler.tick(true)
      expect(trigger).toHaveBeenCalledTimes(1)
    } finally {
      scheduler.stop()
      vi.useRealTimers()
    }
  })
  it('triggers on exact scheduled minute and prevents duplicate execution', () => {
    const triggered = new Set<string>()
    const now = new Date(2026, 11, 7, 9, 0, 12)

    const first = evaluateScheduleTick({
      now,
      settings: { ...DEFAULT_SETTINGS, scheduleEnabled: true, scheduleTimes: ['09:00'] },
      sites: [sampleSite],
      dailyStatus: {},
      hasTriggeredKey: (k) => triggered.has(k),
      allowCatchUp: false
    })

    expect(first.shouldTrigger).toBe(true)
    expect(first.triggerType).toBe('scheduled')
    expect(first.scheduleKey).toBe('2026-12-07@09:00')

    triggered.add(first.scheduleKey!)

    const second = evaluateScheduleTick({
      now,
      settings: { ...DEFAULT_SETTINGS, scheduleEnabled: true, scheduleTimes: ['09:00'] },
      sites: [sampleSite],
      dailyStatus: {},
      hasTriggeredKey: (k) => triggered.has(k),
      allowCatchUp: false
    })

    expect(second.shouldTrigger).toBe(false)
  })

  it('catches up missed schedule when enabled and pending sites remain, but skips if all signed', () => {
    const now = new Date(2026, 11, 7, 10, 30, 0)

    const catchup = evaluateScheduleTick({
      now,
      settings: {
        ...DEFAULT_SETTINGS,
        scheduleEnabled: true,
        scheduleTimes: ['09:00'],
        catchUpMissedSchedule: true
      },
      sites: [sampleSite],
      dailyStatus: {},
      hasTriggeredKey: () => false,
      allowCatchUp: true
    })

    expect(catchup.shouldTrigger).toBe(true)
    expect(catchup.triggerType).toBe('catchup')

    const alreadyDone = evaluateScheduleTick({
      now,
      settings: {
        ...DEFAULT_SETTINGS,
        scheduleEnabled: true,
        scheduleTimes: ['09:00'],
        catchUpMissedSchedule: true
      },
      sites: [sampleSite],
      dailyStatus: {
        'site-1': {
          siteId: 'site-1',
          date: '2026-12-07',
          status: 'success',
          message: 'ok',
          updatedAt: now.toISOString()
        }
      },
      hasTriggeredKey: () => false,
      allowCatchUp: true
    })

    expect(alreadyDone.shouldTrigger).toBe(false)
  })

  it('triggers catch-up for multi-account site when one account succeeded but another failed or is pending', () => {
    const now = new Date(2026, 11, 7, 10, 30, 0)
    const multiSite: SiteConfig = {
      ...sampleSite,
      id: 'multi-1',
      accounts: [
        { id: 'a1', label: '账号1', authType: 'password', enabled: true },
        { id: 'a2', label: '账号2', authType: 'password', enabled: true }
      ]
    }

    const partial = evaluateScheduleTick({
      now,
      settings: {
        ...DEFAULT_SETTINGS,
        scheduleEnabled: true,
        scheduleTimes: ['09:00'],
        catchUpMissedSchedule: true
      },
      sites: [multiSite],
      dailyStatus: {
        'multi-1::a1': {
          siteId: 'multi-1',
          accountId: 'a1',
          date: '2026-12-07',
          status: 'failed',
          message: 'err',
          updatedAt: now.toISOString()
        },
        'multi-1::a2': {
          siteId: 'multi-1',
          accountId: 'a2',
          date: '2026-12-07',
          status: 'success',
          message: 'ok',
          updatedAt: now.toISOString()
        }
      },
      hasTriggeredKey: () => false,
      allowCatchUp: true
    })

    expect(partial.shouldTrigger).toBe(true)
    expect(partial.triggerType).toBe('catchup')

    const allDone = evaluateScheduleTick({
      now,
      settings: {
        ...DEFAULT_SETTINGS,
        scheduleEnabled: true,
        scheduleTimes: ['09:00'],
        catchUpMissedSchedule: true
      },
      sites: [multiSite],
      dailyStatus: {
        'multi-1::a1': {
          siteId: 'multi-1',
          accountId: 'a1',
          date: '2026-12-07',
          status: 'success',
          message: 'ok',
          updatedAt: now.toISOString()
        },
        'multi-1::a2': {
          siteId: 'multi-1',
          accountId: 'a2',
          date: '2026-12-07',
          status: 'already_signed',
          message: 'ok',
          updatedAt: now.toISOString()
        }
      },
      hasTriggeredKey: () => false,
      allowCatchUp: true
    })

    expect(allDone.shouldTrigger).toBe(false)
  })
})
