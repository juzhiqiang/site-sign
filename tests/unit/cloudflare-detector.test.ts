import { describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import {
  classifyCloudflareSignals,
  isFullPageCfTitle,
  isRegionBlockedPage,
  shouldEscalateToManual,
  waitForPageReadyAndClearCF,
  type CfDomProbe
} from '../../src/main/engine/cloudflare'

const baseProbe: CfDomProbe = {
  title: 'Example Dashboard',
  url: 'https://demo.example.com/console',
  readyState: 'complete',
  hasChallengeDom: false,
  hasTurnstileWidget: false,
  turnstileVisible: false,
  turnstileSolved: false,
  bodySnippet: 'Welcome back, click check in.'
}

describe('Cloudflare detector & escalation', () => {
  it('returns none for clean normal page', () => {
    const res = classifyCloudflareSignals(baseProbe)
    expect(res.kind).toBe('none')
  })

  it('detects full-page JS challenge by title or challenge DOM', () => {
    const byTitle = classifyCloudflareSignals({ ...baseProbe, title: 'Just a moment...' })
    expect(byTitle.kind).toBe('js_challenge')

    const byDom = classifyCloudflareSignals({ ...baseProbe, hasChallengeDom: true })
    expect(byDom.kind).toBe('js_challenge')
  })

  it('detects server cf-mitigated header signal when fresh', () => {
    const now = 1_000_000
    const res = classifyCloudflareSignals(
      baseProbe,
      { statusCode: 403, cfMitigated: true, updatedAt: now - 2000 },
      now
    )
    expect(res.kind).toBe('js_challenge')

    const stale = classifyCloudflareSignals(
      baseProbe,
      { statusCode: 403, cfMitigated: true, updatedAt: now - 25_000 },
      now
    )
    expect(stale.kind).toBe('none')
  })

  it('detects visible unsolved Turnstile widget and clears once solved', () => {
    const unsolved = classifyCloudflareSignals({
      ...baseProbe,
      hasTurnstileWidget: true,
      turnstileVisible: true,
      turnstileSolved: false
    })
    expect(unsolved.kind).toBe('turnstile_interactive')

    const solved = classifyCloudflareSignals({
      ...baseProbe,
      hasTurnstileWidget: true,
      turnstileVisible: true,
      turnstileSolved: true
    })
    expect(solved.kind).toBe('none')
  })

  it('detects Turnstile rendered inside closed Shadow DOM via main-process subframe signal', () => {
    const unsolvedShadow = classifyCloudflareSignals({
      ...baseProbe,
      hasTurnstileWidget: false,
      turnstileVisible: false,
      hasTurnstileSubframe: true,
      turnstileSolved: false
    })
    expect(unsolvedShadow.kind).toBe('turnstile_interactive')

    const solvedShadow = classifyCloudflareSignals({
      ...baseProbe,
      hasTurnstileWidget: false,
      turnstileVisible: false,
      hasTurnstileSubframe: true,
      turnstileSolved: true
    })
    expect(solvedShadow.kind).toBe('none')
  })

  it('escalates Turnstile after grace period and JS challenge after autoWaitSeconds', () => {
    expect(
      shouldEscalateToManual({ kind: 'turnstile_interactive', elapsedMs: 2000, autoWaitSeconds: 12 })
    ).toBe(false)
    expect(
      shouldEscalateToManual({ kind: 'turnstile_interactive', elapsedMs: 3600, autoWaitSeconds: 12 })
    ).toBe(true)

    expect(
      shouldEscalateToManual({ kind: 'js_challenge', elapsedMs: 11_000, autoWaitSeconds: 12 })
    ).toBe(false)
    expect(
      shouldEscalateToManual({ kind: 'js_challenge', elapsedMs: 12_500, autoWaitSeconds: 12 })
    ).toBe(true)

    // Idle timeout escalates early when challenge makes no progress even if soft timeout is larger
    expect(
      shouldEscalateToManual({
        kind: 'js_challenge',
        elapsedMs: 21_000,
        autoWaitSeconds: 45,
        idleElapsedMs: 20_500,
        idleTimeoutSeconds: 20
      })
    ).toBe(true)
  })

  it('recognizes English and Chinese full-page Cloudflare interstitial titles', () => {
    expect(isFullPageCfTitle('Just a moment...')).toBe(true)
    expect(isFullPageCfTitle('请稍候…')).toBe(true)
    expect(isFullPageCfTitle('验证您是真人')).toBe(true)
    expect(isFullPageCfTitle('Attention Required! | Cloudflare')).toBe(true)
    expect(isFullPageCfTitle('LINUX DO - 新的理想型社区')).toBe(false)
  })

  it('classifies origin IP geolocation region-block pages as region_blocked instead of Cloudflare 403 challenge', () => {
    const now = 1_000_000
    const omniProbe: CfDomProbe = {
      ...baseProbe,
      title: 'Service Unavailable in Your Region',
      url: 'https://sub.omniai.cc/login',
      bodySnippet:
        'OmniAI Service Unavailable in Your Region Our services are currently unavailable in your region. IP Geolocation by DB-IP'
    }

    const res = classifyCloudflareSignals(
      omniProbe,
      { statusCode: 403, cfMitigated: true, updatedAt: now - 1000 },
      now
    )
    expect(res.kind).toBe('region_blocked')
    expect(res.reason).toContain('地区')
    expect(
      shouldEscalateToManual({
        kind: 'region_blocked',
        elapsedMs: 60_000,
        autoWaitSeconds: 5
      })
    ).toBe(false)

    // Chinese region block copy
    expect(isRegionBlockedPage('访问受限', '很抱歉，您所在的地区暂不可用')).toBe(true)
    // Normal long documentation page mentioning region is not misclassified
    expect(
      isRegionBlockedPage(
        'Documentation',
        `${'a'.repeat(1900)} Our services are currently unavailable in your region.`
      )
    ).toBe(false)
  })

  it('fails fast in waitForPageReadyAndClearCF on region_blocked pages without popping up manual CF window', async () => {
    const show = vi.fn()
    const onManualRequired = vi.fn()
    const onWaiting = vi.fn()
    const fakeWin = {
      isDestroyed: () => false,
      isMinimized: () => false,
      show,
      focus: vi.fn(),
      hide: vi.fn(),
      setTitle: vi.fn(),
      setAlwaysOnTop: vi.fn(),
      once: vi.fn(),
      removeListener: vi.fn(),
      webContents: {
        id: 9999,
        getTitle: () => 'Service Unavailable in Your Region',
        getURL: () => 'https://sub.omniai.cc/login',
        session: { webRequest: { onHeadersReceived: vi.fn() } },
        mainFrame: { framesInSubtree: [] },
        executeJavaScript: vi.fn(async () => ({
          title: 'Service Unavailable in Your Region',
          url: 'https://sub.omniai.cc/login',
          readyState: 'complete',
          hasChallengeDom: false,
          hasTurnstileWidget: false,
          turnstileVisible: false,
          turnstileSolved: false,
          bodySnippet:
            'OmniAI Service Unavailable in Your Region Our services are currently unavailable in your region. IP Geolocation by DB-IP'
        }))
      }
    } as unknown as BrowserWindow

    await expect(
      waitForPageReadyAndClearCF(fakeWin, {
        siteName: 'omniai',
        autoWaitSeconds: 12,
        manualTimeoutSeconds: 180,
        autoHideAfterCf: true,
        alwaysShowWindow: false,
        onWaiting,
        onManualRequired
      })
    ).rejects.toThrow(/地区受限|切换代理节点/)

    expect(onWaiting).not.toHaveBeenCalled()
    expect(onManualRequired).not.toHaveBeenCalled()
    expect(show).not.toHaveBeenCalled()
  })
})
