import { describe, expect, it } from 'vitest'
import { matchPostClickKeyword } from '../../src/main/engine/site-executor'

describe('matchPostClickKeyword', () => {
  const staticRulePage = '每日签到规则：每天可签到一次，不可重复签到，每次签到固定获得 10 积分。'

  it('ignores static rule keywords that already existed before clicking', () => {
    const matchedAlready = matchPostClickKeyword(['已签到', '重复签到'], {
      preClickBody: staticRulePage,
      preClickUrl: 'https://new.orbitix.site/profile',
      afterBody: staticRulePage,
      afterUrl: 'https://new.orbitix.site/profile',
      observedTexts: []
    })
    expect(matchedAlready).toBeUndefined()

    const matchedSuccess = matchPostClickKeyword(['签到成功', '获得'], {
      preClickBody: staticRulePage,
      preClickUrl: 'https://new.orbitix.site/profile',
      afterBody: staticRulePage,
      afterUrl: 'https://new.orbitix.site/profile',
      observedTexts: []
    })
    expect(matchedSuccess).toBeUndefined()
  })

  it('matches keywords that appear in newly observed toasts even if also in static rules', () => {
    const matched = matchPostClickKeyword(['已签到', '重复签到'], {
      preClickBody: staticRulePage,
      preClickUrl: 'https://new.orbitix.site/profile',
      afterBody: `${staticRulePage}\n请勿重复签到`,
      afterUrl: 'https://new.orbitix.site/profile',
      observedTexts: ['请勿重复签到']
    })
    expect(matched).toBe('重复签到')
  })

  it('matches newly added body text and post-navigation result pages', () => {
    const newBody = matchPostClickKeyword(['签到成功', '获得'], {
      preClickBody: staticRulePage,
      preClickUrl: 'https://new.orbitix.site/profile',
      afterBody: `${staticRulePage}\n签到成功`,
      afterUrl: 'https://new.orbitix.site/profile',
      observedTexts: []
    })
    expect(newBody).toBe('签到成功')

    const navigated = matchPostClickKeyword(['已签到'], {
      preClickBody: '已签到',
      preClickUrl: 'https://example.com/checkin',
      afterBody: '今日已签到',
      afterUrl: 'https://example.com/checkin/done',
      observedTexts: []
    })
    expect(navigated).toBe('已签到')
  })
})
