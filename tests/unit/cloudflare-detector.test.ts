import { describe, expect, it } from 'vitest'
import {
  classifyCloudflareSignals,
  isFullPageCfTitle,
  shouldEscalateToManual,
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
})
