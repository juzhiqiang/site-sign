import { describe, expect, it } from 'vitest'
import { SITE_PRESETS } from '../../src/shared/presets'
import {
  buildFormFromTemplate,
  buildInitialFormState,
  defaultAccountPartition,
  validateAndBuildSitePayload
} from '../../src/renderer/components/site-drawer/form-model'

describe('site-drawer form-model', () => {
  it('preserves an explicit preset version and sanitizes an existing source baseline on save', () => {
    const p = { ...SITE_PRESETS[0], version: 3 }
    const form = buildInitialFormState(null, p)
    let result = validateAndBuildSitePayload(form, null)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.payload.template?.version).toBe(3)
    form.templateSource = {
      presetId: p.id,
      version: 2,
      baseline: {
        name: '旧模板',
        loginRule: {
          username: 'secret-user',
          password: 'secret-password',
          loggedInSelector: '#ok'
        },
        checkinRule: { fetchHeaders: { Authorization: 'secret-token' } }
      }
    }
    result = validateAndBuildSitePayload(form, null)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.payload.template?.version).toBe(2)
      expect(result.payload.template?.baseline).toEqual({ loginRule: { loggedInSelector: '#ok' } })
    }
  })
  it.each(['true', 'false', '0', '1.5', 'null', '"成功"', '""'])(
    'parses JSON scalar assertion %s and round trips it',
    (json) => {
      const form = buildFormFromTemplate(SITE_PRESETS[0].template, SITE_PRESETS[0].id)
      form.responseJsonPath = 'data.success'
      form.responseEqualsJson = json
      const result = validateAndBuildSitePayload(form, null)
      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.payload.checkinRule.responseAssertion).toEqual({
          jsonPath: 'data.success',
          equals: JSON.parse(json)
        })
        const restored = buildFormFromTemplate(result.payload, form.presetId)
        expect(restored.responseEqualsJson).toBe(json)
        expect(restored.responseJsonPath).toBe('data.success')
      }
    }
  )

  it.each(['{}', '[]', 'undefined', 'plain text', '1e999'])(
    'rejects non-scalar or invalid assertion %s',
    (json) => {
      const form = buildFormFromTemplate(SITE_PRESETS[0].template, SITE_PRESETS[0].id)
      form.responseJsonPath = 'success'
      form.responseEqualsJson = json
      expect(validateAndBuildSitePayload(form, null).ok).toBe(false)
    }
  )

  it('omits a blank assertion, requires both assertion fields, and records template provenance', () => {
    const p = SITE_PRESETS[0]
    const form = buildFormFromTemplate(p.template, p.id)
    const blank = validateAndBuildSitePayload(form, null)
    expect(blank.ok).toBe(true)
    if (blank.ok) {
      expect(blank.payload.checkinRule.responseAssertion).toBeUndefined()
      expect(blank.payload.template).toMatchObject({ presetId: p.id, version: 1 })
    }
    form.responseJsonPath = 'success'
    expect(validateAndBuildSitePayload(form, null).ok).toBe(false)
    form.responseJsonPath = ''
    form.responseEqualsJson = 'true'
    expect(validateAndBuildSitePayload(form, null).ok).toBe(false)
  })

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

  it('retains batch exclusion on manual sites that can run custom workflows', () => {
    const form = buildInitialFormState(null)
    Object.assign(form, {
      name: '自定义',
      siteUrl: 'https://demo.test',
      authType: 'manual',
      autoCheckin: false
    })
    const res = validateAndBuildSitePayload(form, null)
    expect(res.ok && res.payload.autoCheckin).toBe(false)
    expect(res.ok).toBe(true)
  })
  it('validates and round-trips loginRule.preLoginSteps across OAuth and password forms', () => {
    const form = buildInitialFormState(null)
    form.name = '折叠登录站'
    form.siteUrl = 'https://fold.example.com'
    form.authType = 'linuxdo'

    // Reject disallowed step type inside preLoginStepsJson
    form.preLoginStepsJson = JSON.stringify([{ type: 'login' }])
    expect(validateAndBuildSitePayload(form, null).ok).toBe(false)

    // Accept valid click + wait pre-login steps
    form.preLoginStepsJson = JSON.stringify([
      { type: 'click', text: '切换登录方式', optional: true },
      { type: 'wait', ms: 300 }
    ])
    const saved = validateAndBuildSitePayload(form, null)
    expect(saved.ok).toBe(true)
    if (saved.ok) {
      expect(saved.payload.loginRule.preLoginSteps).toHaveLength(2)
      const restored = buildFormFromTemplate(saved.payload, form.presetId)
      expect(JSON.parse(restored.preLoginStepsJson)).toEqual(saved.payload.loginRule.preLoginSteps)
    }

    // Manual auth omits preLoginSteps cleanly
    form.authType = 'manual'
    const manualRes = validateAndBuildSitePayload(form, null)
    expect(manualRes.ok).toBe(true)
    if (manualRes.ok) {
      expect(manualRes.payload.loginRule.preLoginSteps).toBeUndefined()
    }
  })
})
