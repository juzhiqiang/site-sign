import { describe, expect, it } from 'vitest'
import { evaluateScheduleTick } from '../../src/main/scheduler/scheduler'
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
