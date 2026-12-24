import { describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, WebContents } from 'electron'
import {
  getInteractableFrames,
  isExcludedSubframeUrl
} from '../../src/main/engine/frame-utils'
import {
  clickBySelectorOrText,
  extractTextFromSelector,
  fillSingleInput,
  inspectPage,
  isActionTargetMounted
} from '../../src/main/engine/dom-helpers'
import { readBalanceFromWindow } from '../../src/main/engine/balance-verifier'

interface MockFrameSpec {
  url: string
  name?: string
  frameTreeNodeId?: number
  exec: (code: string) => unknown
}

function makeMockWindow(main: MockFrameSpec, subframes: MockFrameSpec[] = []): BrowserWindow {
  const makeFrame = (spec: MockFrameSpec, index: number) => ({
    url: spec.url,
    name: spec.name ?? '',
    frameTreeNodeId: spec.frameTreeNodeId ?? index + 1,
    detached: false,
    isDestroyed: () => false,
    executeJavaScript: vi.fn(async (code: string) => spec.exec(code))
  })
  const mainFrame = makeFrame(main, 0)
  const childFrames = subframes.map((s, idx) => makeFrame(s, idx + 1))
  const allFrames = [mainFrame, ...childFrames]
  ;(mainFrame as unknown as { framesInSubtree: unknown[] }).framesInSubtree = allFrames

  const webContents = {
    id: 101,
    mainFrame,
    getTitle: () => 'Daily Checkin Host',
    getURL: () => main.url,
    executeJavaScript: mainFrame.executeJavaScript
  } as unknown as WebContents

  return {
    isDestroyed: () => false,
    isVisible: () => false,
    webContents
  } as unknown as BrowserWindow
}

describe('iframe support in frame-utils, dom-helpers, and balance-verifier', () => {
  it('excludes Cloudflare/CAPTCHA/tracker/error subframes while allowing normal & srcdoc iframes', () => {
    expect(isExcludedSubframeUrl('https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/g')).toBe(true)
    expect(isExcludedSubframeUrl('https://www.google.com/recaptcha/api2/anchor')).toBe(true)
    expect(isExcludedSubframeUrl('https://newassets.hcaptcha.com/captcha/v1')).toBe(true)
    expect(isExcludedSubframeUrl('chrome-error://chromewebdata/')).toBe(true)

    expect(isExcludedSubframeUrl('https://checkin.omniai.cc/daily')).toBe(false)
    expect(isExcludedSubframeUrl('https://sub.omniai.cc/embed/daily-checkin')).toBe(false)
    expect(isExcludedSubframeUrl('about:srcdoc')).toBe(false)
  })

  it('filters excluded subframes out of getInteractableFrames while keeping mainFrame first', () => {
    const win = makeMockWindow(
      { url: 'https://sub.omniai.cc/custom/daily-checkin', exec: () => null },
      [
        { url: 'https://challenges.cloudflare.com/turnstile', exec: () => null },
        { url: 'https://checkin.omniai.cc/widget', exec: () => null }
      ]
    )

    const frames = getInteractableFrames(win.webContents)
    expect(frames.map((f) => f.url)).toEqual([
      'https://sub.omniai.cc/custom/daily-checkin',
      'https://checkin.omniai.cc/widget'
    ])
    expect(frames[0].isMainFrame).toBe(true)
    expect(frames[1].isMainFrame).toBe(false)
  })

  it('merges text, observed toasts, and keyword matches from embedded subframes in inspectPage', async () => {
    const win = makeMockWindow(
      {
        url: 'https://sub.omniai.cc/custom/daily-checkin',
        exec: () => ({
          url: 'https://sub.omniai.cc/custom/daily-checkin',
          title: 'OmniAI 每日签到',
          bodyText: '顶部导航 每日签到',
          observedTexts: [],
          hasLoggedInSelector: false,
          hasPasswordInput: false,
          matchedAlready: undefined,
          matchedSuccess: undefined,
          matchedFailure: undefined
        })
      },
      [
        {
          url: 'https://checkin.omniai.cc/widget',
          exec: () => ({
            url: 'https://checkin.omniai.cc/widget',
            title: 'Checkin Widget',
            bodyText: '签到成功！今日获得 +10 额度',
            observedTexts: ['签到成功！今日获得 +10 额度'],
            hasLoggedInSelector: true,
            hasPasswordInput: false,
            matchedAlready: undefined,
            matchedSuccess: '签到成功',
            matchedFailure: undefined
          })
        }
      ]
    )

    const res = await inspectPage(win, {
      loggedInSelector: 'iframe[src*="checkin.omniai.cc"] >>> .user-card',
      successKeywords: ['签到成功'],
      alreadySignedKeywords: ['今日已签到']
    })

    expect(res.bodyText).toContain('签到成功')
    expect(res.observedTexts).toContain('签到成功！今日获得 +10 额度')
    expect(res.matchedSuccess).toBe('签到成功')
    expect(res.hasLoggedInSelector).toBe(true)
  })

  it('clicks a button inside an embedded iframe before falling back to an outer sidebar <a> link', async () => {
    const mainExec = vi.fn((code: string) => {
      // Main frame only has a sidebar <a> link (no <button>), so buttons-only search returns found:false
      if (code.includes('"mode":"buttons"')) return { found: false }
      return { found: true, clickedImmediately: true, matchedLabel: '每日签到（外层导航链接）' }
    })
    const iframeExec = vi.fn((code: string) => {
      if (code.includes('"mode":"buttons"')) {
        return { found: true, clickedImmediately: true, matchedLabel: '立即签到' }
      }
      return { found: false }
    })

    const win = makeMockWindow(
      { url: 'https://sub.omniai.cc/custom/daily-checkin', exec: mainExec },
      [{ url: 'https://checkin.omniai.cc/widget', exec: iframeExec }]
    )

    const clicked = await clickBySelectorOrText(win, undefined, '签到')
    expect(clicked.clicked).toBe(true)
    expect(clicked.matchedLabel).toBe('立即签到')
  })

  it('never treats the first of several possible balances as the account reading', async () => {
    const frame = { url: 'https://example.test/', exec: () => ({ count: 1, text: '$9.75' }) }
    const win = makeMockWindow(frame, [frame])
    expect(
      await readBalanceFromWindow(win, { enabled: true, mode: 'dom_selector', selector: '.card' })
    ).toBeUndefined()
  })

  it('scopes iframe >>> selectors strictly to matching subframes for click, fill, extractText, mounted, and balance', async () => {
    const mainExec = vi.fn(() => {
      throw new Error('mainFrame must NOT be queried for iframe-scoped selectors')
    })
    const iframeExec = vi.fn((code: string) => {
      if (code.includes('#iframe-btn')) {
        return { found: true, clickedImmediately: true, matchedLabel: '立即签到' }
      }
      if (code.includes('#iframe-input')) {
        return { filled: true }
      }
      if (code.includes('#iframe-phrase')) {
        return { found: true, text: 'DAILY-2026' }
      }
      if (code.includes('#iframe-balance')) {
        return {count:1,text:'128.50 USD'}
      }
      return true
    })

    const win = makeMockWindow(
      { url: 'https://sub.omniai.cc/custom/daily-checkin', exec: mainExec },
      [{ url: 'https://checkin.omniai.cc/widget', exec: iframeExec }]
    )

    const clicked = await clickBySelectorOrText(
      win,
      'iframe[src*="checkin.omniai.cc"] >>> #iframe-btn',
      '签到'
    )
    expect(clicked.clicked).toBe(true)
    expect(clicked.matchedLabel).toBe('立即签到')

    const filled = await fillSingleInput(
      win,
      'iframe[src*="checkin.omniai.cc"] >>> #iframe-input',
      'DAILY-2026'
    )
    expect(filled.filled).toBe(true)

    const extracted = await extractTextFromSelector(
      win,
      'iframe[src*="checkin.omniai.cc"] >>> #iframe-phrase'
    )
    expect(extracted).toEqual({ found: true, text: 'DAILY-2026' })

    const mounted = await isActionTargetMounted(win, {
      buttonSelector: 'iframe[src*="checkin.omniai.cc"] >>> #iframe-mounted'
    })
    expect(mounted).toBe(true)

    const balance = await readBalanceFromWindow(win, {
      enabled: true,
      mode: 'dom_selector',
      selector: 'iframe[src*="checkin.omniai.cc"] >>> #iframe-balance'
    })
    expect(balance).toBe(128.5)
    expect(mainExec).not.toHaveBeenCalled()
  })
})
