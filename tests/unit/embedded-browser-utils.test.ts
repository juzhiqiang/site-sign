import { describe, expect, it } from 'vitest'
import {
  appendRecordedStep,
  buildEmbeddedTabId,
  clampZoomFactor,
  formatPartitionBadgeLabel,
  isLikelyOAuthPopupUrl,
  selectLruEvictTabId,
  stepZoomFactor
} from '../../src/shared/embedded-browser-utils'
import {
  GITHUB_BROWSER_PARTITION,
  LINUXDO_BROWSER_PARTITION,
  SHARED_BROWSER_PARTITION
} from '../../src/shared/session-utils'

describe('embedded-browser-utils pure helpers', () => {
  it('detects OAuth popups vs regular web links and rejects non-HTTP schemes', () => {
    expect(isLikelyOAuthPopupUrl('https://connect.linux.do/oauth2/authorize?client_id=abc')).toBe(
      true
    )
    expect(isLikelyOAuthPopupUrl('https://github.com/login/oauth/authorize?client_id=123')).toBe(
      true
    )
    expect(isLikelyOAuthPopupUrl('https://accounts.google.com/o/oauth2/v2/auth')).toBe(true)
    expect(
      isLikelyOAuthPopupUrl(
        'https://demo.site/auth/popup?provider=github',
        'https://demo.site/login'
      )
    ).toBe(true)
    expect(
      isLikelyOAuthPopupUrl(
        'https://demo.site/popup',
        'https://demo.site/',
        'width=520,height=640',
        'new-window'
      )
    ).toBe(true)

    expect(isLikelyOAuthPopupUrl('https://github.com/juzhiqiang/site-sign')).toBe(false)
    expect(isLikelyOAuthPopupUrl('https://example.com/docs/help', 'https://demo.site/')).toBe(false)
    expect(isLikelyOAuthPopupUrl('javascript:alert(1)')).toBe(false)
    expect(isLikelyOAuthPopupUrl('file:///C:/Windows/calc.exe')).toBe(false)
  })

  it('steps and clamps zoom factors accurately', () => {
    expect(stepZoomFactor(1, 'in')).toBe(1.1)
    expect(stepZoomFactor(1.1, 'in')).toBe(1.25)
    expect(stepZoomFactor(1, 'out')).toBe(0.9)
    expect(stepZoomFactor(1.5, 'reset')).toBe(1)
    expect(stepZoomFactor(2, 'in')).toBe(2)
    expect(stepZoomFactor(0.5, 'out')).toBe(0.5)
    expect(clampZoomFactor(Number.NaN)).toBe(1)
    expect(clampZoomFactor(5)).toBe(2)
    expect(clampZoomFactor(0.1)).toBe(0.5)
  })

  it('evicts the least-recently-used non-active, non-manual tab when at capacity', () => {
    const tabs = [
      { tabId: 'site-1', isManualCheckin: true },
      { tabId: 'site-2', isManualCheckin: false },
      { tabId: 'site-3', isManualCheckin: false },
      { tabId: 'site-4', isManualCheckin: false },
      { tabId: 'site-5', isManualCheckin: false }
    ]
    const used = new Map<string, number>([
      ['site-1', 1],
      ['site-2', 5],
      ['site-3', 2],
      ['site-4', 4],
      ['site-5', 3]
    ])
    // Even though site-1 is oldest, it is an active manual-checkin tab, so site-3 (oldest non-manual) is evicted
    expect(selectLruEvictTabId(tabs, used, 'site-2', 5)).toBe('site-3')
    // Below capacity -> no eviction
    expect(selectLruEvictTabId(tabs.slice(0, 4), used, 'site-2', 5)).toBeNull()
  })

  it('coalesces consecutive fill steps on the same selector while preserving distinct interactions', () => {
    let steps = appendRecordedStep([], { type: 'click', selector: '#open-btn', text: '签到' })
    steps = appendRecordedStep(steps, { type: 'fill', selector: '#code', value: 'A' })
    steps = appendRecordedStep(steps, { type: 'fill', selector: '#code', value: 'ABC123' })
    steps = appendRecordedStep(steps, { type: 'click', selector: '#confirm', text: '确认' })

    expect(steps).toEqual([
      { type: 'click', selector: '#open-btn', text: '签到' },
      { type: 'fill', selector: '#code', value: 'ABC123' },
      { type: 'click', selector: '#confirm', text: '确认' }
    ])
  })

  it('formats partition labels and tab IDs cleanly', () => {
    expect(buildEmbeddedTabId('site-1')).toBe('site-1')
    expect(buildEmbeddedTabId('site-1', 'acct-a')).toBe('site-1::acct-a')
    expect(formatPartitionBadgeLabel(LINUXDO_BROWSER_PARTITION)).toBe('Linux.do 会话')
    expect(formatPartitionBadgeLabel(GITHUB_BROWSER_PARTITION)).toBe('GitHub 会话')
    expect(formatPartitionBadgeLabel(SHARED_BROWSER_PARTITION)).toBe('共享会话')
    expect(formatPartitionBadgeLabel('persist:sitesign-site-abc')).toBe('独立会话')
    expect(formatPartitionBadgeLabel('persist:sitesign-acct-1', '工作号')).toBe('账号: 工作号')
  })
})
