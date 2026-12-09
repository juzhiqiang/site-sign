import { describe, expect, it } from 'vitest'
import { SITE_PRESETS } from '../../src/shared/presets'
import {
  buildFormFromTemplate,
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

  it('produces valid payloads from every built-in preset template including real-world site patterns', () => {
    const presetIds = SITE_PRESETS.map((p) => p.id)
    expect(presetIds).toEqual(
      expect.arrayContaining([
        'new-api-turnstile-modal',
        'spa-modal-linuxdo',
        'collapsible-password-checkin',
        'phrase-modal-steps',
        'auto-login-manual-checkin'
      ])
    )

    for (const preset of SITE_PRESETS) {
      const form = buildFormFromTemplate(preset.template, preset.id, false)
      if (form.authType === 'password') {
        form.username = 'demo@example.com'
        form.password = 'demo-pass'
      }
      const res = validateAndBuildSitePayload(form, null)
      expect(res.ok, `Preset ${preset.id} should produce a valid payload`).toBe(true)
    }
  })

  it('rejects semantically invalid recipe steps and preserves valid steps in payload', () => {
    const form = buildInitialFormState(null)
    form.name = '动作链站'
    form.siteUrl = 'https://recipe.example.com'
    form.mode = 'steps'

    form.stepsJson = JSON.stringify([{ type: 'extract_text', selector: '' }])
    const missingSel = validateAndBuildSitePayload(form, null)
    expect(missingSel.ok).toBe(false)

    form.stepsJson = JSON.stringify([{ type: 'bogus_step' }])
    const bogusType = validateAndBuildSitePayload(form, null)
    expect(bogusType.ok).toBe(false)

    form.stepsJson = JSON.stringify([
      { type: 'click', text: '立即签到' },
      { type: 'extract_text', selector: '#code', saveAs: 'copied', copyToClipboard: true },
      { type: 'fill', selector: '#input', value: '{{copied}}' },
      { type: 'assert_text', keywords: ['签到成功'] }
    ])
    const ok = validateAndBuildSitePayload(form, null)
    expect(ok.ok).toBe(true)
    if (ok.ok) {
      expect(ok.payload.steps).toHaveLength(4)
    }
  })
})
