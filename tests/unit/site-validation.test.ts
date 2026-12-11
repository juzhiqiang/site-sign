import { describe, expect, it } from 'vitest'
import { validateSiteInput } from '../../src/shared/validation-utils'

describe('deep runtime site validation', () => {
  const site = {
    name: '站点',
    siteUrl: 'https://example.test',
    authType: 'password',
    enabled: true,
    loginRule: {},
    checkinRule: {
      mode: 'fetch',
      fetchUrl: '/checkin',
      successKeywords: [],
      alreadySignedKeywords: []
    }
  }
  it.each([
    { id: 42 },
    { sessionScope: 'unrestricted' },
    { checkinRule: { ...site.checkinRule, fetchMethod: 'DELETE' } },
    { checkinRule: { ...site.checkinRule, fetchHeaders: { Authorization: 42 } } },
    { checkinRule: { ...site.checkinRule, settleDelayMs: -1 } },
    { rules: { directHttpEnabled: 'yes' } },
    { verify: { enabled: true, mode: 'eval' } },
    { challenge: { hardTimeoutSeconds: Infinity } },
    { template: { presetId: 'preset', version: -1, baseline: {} } },
    { steps: [{ type: 'goto', url: 42 }] },
    { steps: [{ type: 'fetch', url: '/checkin', method: 'PUT' }] },
    { loginRule: { preLoginSteps: [{ type: 'login' }] } },
    { loginRule: { preLoginSteps: [{ type: 'goto', url: 'javascript:alert(1)' }] } },
    { loginRule: { preLoginSteps: [{ type: 'wait', ms: -5 }] } },
    {
      accounts: [
        { id: 'same', label: 'A', authType: 'password', enabled: true },
        { id: 'same', label: 'B', authType: 'password', enabled: true }
      ]
    }
  ])('rejects malformed nested fields %#', (patch) => {
    expect(() => validateSiteInput({ ...site, ...patch })).toThrow()
  })

  it('accepts valid loginRule.preLoginSteps', () => {
    expect(() =>
      validateSiteInput({
        ...site,
        loginRule: {
          preLoginSteps: [
            { type: 'click', text: '展开登录', optional: true },
            { type: 'wait', ms: 300 },
            { type: 'goto', url: '/auth/custom', waitCf: true }
          ]
        }
      })
    ).not.toThrow()
  })
})
