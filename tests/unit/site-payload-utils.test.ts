import { describe, expect, it } from 'vitest'
import { applyPickedElementToSite } from '../../src/renderer/utils/site-payload-utils'
import type { PickedElementResult, SiteConfig } from '../../src/shared/types'

const picked: PickedElementResult = {
  selector: '#checkin',
  alternatives: [],
  tagName: 'button',
  text: '签到',
  isStable: true,
  suggestedStep: { type: 'click', selector: '#checkin', text: '签到' }
}

function site(mode: SiteConfig['checkinRule']['mode']): SiteConfig {
  return {
    id: 's',
    name: '站点',
    siteUrl: 'https://example.test',
    authType: 'password',
    enabled: true,
    loginRule: {},
    checkinRule: { mode, buttonText: '签到', successKeywords: [], alreadySignedKeywords: [] },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  }
}

describe('applyPickedElementToSite', () => {
  it('switches a non-click check-in mode to click so the picked button takes effect', () => {
    for (const mode of ['steps', 'fetch', 'visit', 'manual'] as const) {
      const payload = applyPickedElementToSite(site(mode), 'checkin_button', picked)
      expect(payload.checkinRule.mode).toBe('click')
      expect(payload.checkinRule.buttonSelector).toBe('#checkin')
      expect(payload.checkinRule.buttonText).toBe('签到')
    }
  })

  it('keeps the existing check-in mode for unrelated picker targets', () => {
    const oauth = applyPickedElementToSite(site('fetch'), 'oauth_button', picked)
    expect(oauth.checkinRule.mode).toBe('fetch')
    expect(oauth.loginRule.oauthButtonSelector).toBe('#checkin')
    const loggedIn = applyPickedElementToSite(site('steps'), 'logged_in_selector', picked)
    expect(loggedIn.checkinRule.mode).toBe('steps')
    expect(loggedIn.loginRule.loggedInSelector).toBe('#checkin')
  })
})
