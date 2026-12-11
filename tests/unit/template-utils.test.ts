import { describe, expect, it } from 'vitest'
import { createTemplateSource, mergeTemplateUpdate } from '../../src/shared/template-utils'
import type { SitePreset, SiteUpsertInput } from '../../src/shared/types'

function preset(version?: number): SitePreset {
  return {
    id: 'test',
    name: '模板',
    summary: '',
    authType: 'password',
    version,
    template: {
      name: '默认名称',
      siteUrl: 'https://template.example',
      authType: 'password',
      enabled: true,
      loginRule: {
        username: 'template-user',
        password: 'template-password',
        loggedInSelector: '#user'
      },
      checkinRule: {
        mode: 'fetch',
        fetchUrl: '/old',
        fetchHeaders: { Authorization: 'secret' },
        fetchBody: '{"password":"secret"}',
        successKeywords: ['旧成功'],
        alreadySignedKeywords: []
      },
      rules: { directHttpEnabled: true }
    }
  }
}

describe('template-utils', () => {
  it('upgrades an untouched safe recipe and preserves sensitive recipe drafts', () => {
    const old = preset()
    old.template.steps = [
      { type: 'click', text: '旧按钮' },
      { type: 'wait', ms: 100 }
    ]
    const current = { ...old.template, template: createTemplateSource(old) }
    const next = preset(2)
    next.template.steps = [{ type: 'click', text: '新按钮' }]
    expect(mergeTemplateUpdate(current, next).merged.steps).toEqual(next.template.steps)
    const sensitive = {
      ...current,
      steps: [{ type: 'fill' as const, selector: '#password', value: 'draft-password' }]
    }
    expect(mergeTemplateUpdate(sensitive, next).merged.steps).toEqual(sensitive.steps)
    next.template.steps = [
      { type: 'fetch', url: '/check', headers: { Authorization: 'private' }, body: 'private' }
    ]
    const result = mergeTemplateUpdate(current, next)
    expect(result.merged.steps).toEqual(current.steps)
    expect(JSON.stringify(result.merged.template)).not.toContain('private')
    expect(JSON.stringify(result.changes)).not.toContain('private')
  })
  it('updates defaulted form fields that the user never changed', () => {
    const old = preset()
    const current = {
      ...old.template,
      template: createTemplateSource(old),
      checkinRule: { ...old.template.checkinRule, failureKeywords: [] }
    }
    const next = preset(2)
    next.template.checkinRule.failureKeywords = ['失败']
    expect(mergeTemplateUpdate(current, next).merged.checkinRule.failureKeywords).toEqual(['失败'])
  })
  it('records default version 1 with only non-sensitive rule fields', () => {
    const source = createTemplateSource(preset())
    expect(source.presetId).toBe('test')
    expect(source.version).toBe(1)
    expect(source.baseline).toMatchObject({
      loginRule: { loggedInSelector: '#user' },
      checkinRule: { fetchUrl: '/old' }
    })
    const json = JSON.stringify(source)
    for (const excluded of [
      'password',
      'secret',
      'username',
      'siteUrl',
      'Authorization',
      'fetchBody'
    ]) {
      expect(json).not.toContain(excluded)
    }
  })

  it('three-way merges untouched fields, additions and deletions while preserving user changes and identity', () => {
    const old = preset()
    const source = createTemplateSource(old)
    const current: SiteUpsertInput = {
      ...old.template,
      template: source,
      name: '用户站点',
      siteUrl: 'https://user.example',
      loginUrl: 'https://user.example/login',
      partition: 'persist:user',
      loginRule: { ...old.template.loginRule, username: 'user', password: 'draft' },
      accounts: [
        {
          id: 'a',
          label: '账号',
          authType: 'password',
          enabled: true,
          username: 'a',
          password: 'account-draft'
        }
      ],
      checkinRule: { ...old.template.checkinRule, successKeywords: ['用户成功'] }
    }
    const next = preset(2)
    next.template.loginRule = { loggedInSelector: '#new-user' }
    next.template.checkinRule = {
      ...next.template.checkinRule,
      fetchUrl: '/new',
      successKeywords: ['新成功'],
      responseAssertion: { jsonPath: 'success', equals: true }
    }
    next.template.rules = undefined
    const result = mergeTemplateUpdate(current, next)
    expect(result.merged.checkinRule.fetchUrl).toBe('/new')
    expect(result.merged.checkinRule.successKeywords).toEqual(['用户成功'])
    expect(result.merged.checkinRule.responseAssertion).toEqual({
      jsonPath: 'success',
      equals: true
    })
    expect(result.merged.rules?.directHttpEnabled).toBeUndefined()
    expect(result.merged).toMatchObject({
      name: current.name,
      siteUrl: current.siteUrl,
      loginUrl: current.loginUrl,
      partition: current.partition,
      loginRule: { username: 'user', password: 'draft' },
      accounts: current.accounts
    })
    expect(result.merged.checkinRule.fetchHeaders).toEqual({ Authorization: 'secret' })
    expect(result.changes.find((c) => c.path === 'checkinRule.successKeywords')?.applied).toBe(
      false
    )
    expect(result.changes.find((c) => c.path === 'checkinRule.fetchUrl')?.applied).toBe(true)
    expect(result.merged.template?.version).toBe(2)
    expect(current.template).toEqual(source)
    expect(current.checkinRule.fetchUrl).toBe('/old')
  })

  it('returns no differences for the same template version even when the user customized rules', () => {
    const p = preset()
    const current = {
      ...p.template,
      template: createTemplateSource(p),
      checkinRule: { ...p.template.checkinRule, fetchUrl: '/custom' }
    }
    expect(mergeTemplateUpdate(current, p).changes).toEqual([])
  })

  it('keeps user-deleted fields and rejects a mismatched template source', () => {
    const old = preset()
    const next = preset(2)
    next.template.loginRule.loggedInSelector = '#new'
    const current = { ...old.template, template: createTemplateSource(old), loginRule: {} }
    expect(mergeTemplateUpdate(current, next).merged.loginRule.loggedInSelector).toBeUndefined()
    expect(() => mergeTemplateUpdate(current, { ...next, id: 'other' })).toThrow()
  })
})
