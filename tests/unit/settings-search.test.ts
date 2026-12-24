import { describe, expect, it } from 'vitest'
import {
  countCategoryMatches,
  matchesSettingsQuery,
  SETTINGS_CATEGORIES
} from '../../src/renderer/components/settings/settings-search'

describe('settings-search cross-category matching', () => {
  it('matches case-insensitively across multiple space-separated tokens', () => {
    expect(matchesSettingsQuery('', '任何关键字')).toBe(true)
    expect(matchesSettingsQuery('cloudflare hard', '人工确认硬超时 hard 超时 秒 cloudflare')).toBe(
      true
    )
    expect(
      matchesSettingsQuery('cookie 危险', '清除登录态 cookies 缓存 退出 登录态 危险 clear')
    ).toBe(true)
    expect(
      matchesSettingsQuery('cookie 定时', '清除登录态 cookies 缓存 退出 登录态 危险 clear')
    ).toBe(false)
  })

  it('aggregates match counts cleanly across all five categories', () => {
    expect(SETTINGS_CATEGORIES.map((c) => c.id)).toEqual([
      'schedule',
      'engine',
      'tray',
      'data',
      'update'
    ])

    const cfCounts = countCategoryMatches('cloudflare')
    expect(cfCounts.engine).toBeGreaterThanOrEqual(4)
    expect(cfCounts.tray).toBe(1)
    expect(cfCounts.update).toBe(0)

    const cookieCounts = countCategoryMatches('cookies')
    expect(cookieCounts.data).toBe(1)
    expect(cookieCounts.schedule).toBe(0)

    const retentionCounts = countCategoryMatches('保留天数')
    expect(retentionCounts.data).toBe(1)
    expect(retentionCounts.tray).toBe(0)
  })
})

it.each(['身份恢复后自动补跑', '仅异常时通知'])('finds %s in desktop settings', (query) => {
  expect(countCategoryMatches(query).tray).toBe(1)
})
