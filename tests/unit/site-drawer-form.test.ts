import { describe, expect, it } from 'vitest'
import {
  buildInitialFormState,
  defaultAccountPartition,
  validateAndBuildSitePayload
} from '../../src/renderer/components/site-drawer/form-model'

describe('site-drawer form-model', () => {
  it('assigns empty partition for OAuth sub-accounts and isolated partition for password sub-accounts', () => {
    expect(defaultAccountPartition('linuxdo', 0)).toBe('')
    expect(defaultAccountPartition('github', 1)).toBe('')
    expect(defaultAccountPartition('password', 0)).toBe('persist:sitesign-custom-1')
  })

  it('validates fetchHeaders JSON, URL protocol, and multi-account password rules', () => {
    const base = buildInitialFormState(null)
    base.name = '测试站'
    base.siteUrl = 'javascript:alert(1)'
    const badUrl = validateAndBuildSitePayload(base, null)
    expect(badUrl.ok).toBe(false)

    base.siteUrl = 'https://demo.example.com'
    base.mode = 'fetch'
    base.fetchHeadersJson = '["not-an-object"]'
    const badHeaders = validateAndBuildSitePayload(base, null)
    expect(badHeaders.ok).toBe(false)

    base.fetchHeadersJson = '{"X-Custom": "ok"}'
    base.authType = 'password'
    base.accountsList = [
      {
        label: '子号1',
        authType: 'password',
        enabled: true,
        username: 'sub@example.com',
        password: ''
      }
    ]
    const missingSubPwd = validateAndBuildSitePayload(base, null)
    expect(missingSubPwd.ok).toBe(false)

    base.accountsList[0].password = 'sub-pass'
    const valid = validateAndBuildSitePayload(base, null)
    expect(valid.ok).toBe(true)
    if (valid.ok) {
      expect(valid.payload.checkinRule.fetchHeaders).toEqual({ 'X-Custom': 'ok' })
      expect(valid.payload.accounts?.[0].username).toBe('sub@example.com')
      expect(valid.payload.accounts?.[0].password).toBe('sub-pass')
    }
  })
})
