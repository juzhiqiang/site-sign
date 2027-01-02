import { isStoredSites, isDailyStore } from '../../src/main/storage/storage-validators'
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
    {
      checkinRule: {
        ...site.checkinRule,
        fetchMethod: 'GET',
        statusQuery: { url: '/checkin?x=1', jsonPath: 'ok', equals: true }
      }
    },
    {
      checkinRule: {
        ...site.checkinRule,
        statusQuery: { url: 'https://a:b@example.test/status', jsonPath: 'ok', equals: true }
      }
    },
    {
      verify: {
        enabled: true,
        mode: 'fetch_json',
        url: 'https://different.test/account',
        extractNewApiUserHeader: true
      }
    },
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

  it('validates the optional durable trial, previous rule, status assertion and retry fields', () => {
    const stored = { ...site, createdAt: 'date', updatedAt: 'date', id: 's' }
    expect(isStoredSites([stored])).toBe(true)
    for (const patch of [
      { trial: { state: 'pending', steps: [{ type: 'fetch' }] } },
      { previousRule: { checkinRule: null } },
      { checkinRule: { ...site.checkinRule, statusQuery: { url: 42 } } }
    ])
      expect(isStoredSites([{ ...stored, ...patch }])).toBe(false)
    const record = {
      siteId: 's',
      date: 'date',
      status: 'failed',
      message: 'error',
      updatedAt: 'now'
    }
    expect(isDailyStore({ byDate: { date: { s: record } } })).toBe(true)
    for (const patch of [{ submitted: 'false' }, { nextRetryAt: 'invalid' }, { retryCount: -1 }])
      expect(isDailyStore({ byDate: { date: { s: { ...record, ...patch } } } })).toBe(false)
  })
  it('accepts valid recipe steps that call an account workflow and rejects an unknown flow', () => {
    expect(() =>
      validateSiteInput({
        ...site,
        steps: [
          { type: 'run_workflow', flow: 'checkin' },
          { type: 'assert_text', keywords: ['今日已签'] }
        ]
      })
    ).not.toThrow()
    for (const step of [
      { type: 'run_workflow' },
      { type: 'run_workflow', flow: 'unknown' },
      { type: 'run_workflow', flow: 1 }
    ]) {
      expect(() => validateSiteInput({ ...site, steps: [step] })).toThrow()
    }
    expect(() =>
      validateSiteInput({
        ...site,
        loginRule: { preLoginSteps: [{ type: 'run_workflow', flow: 'login' }] }
      })
    ).toThrow()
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
