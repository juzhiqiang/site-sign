import { describe, expect, it } from 'vitest'
import { evaluateCheckinResponse, readJsonPath } from '../../src/shared/result-utils'

describe('business result confidence', () => {
  const rule = {
    successKeywords: ['签到成功'],
    alreadySignedKeywords: ['今日已签到'],
    failureKeywords: ['失败']
  }
  const evaluate = (bodyText: string, extra = {}) =>
    evaluateCheckinResponse({ ok: true, status: 200, bodyText }, { ...rule, ...extra })

  it.each(['{"success":false,"message":"签到成功 今日已签到"}', '{"message":"失败 签到成功"}'])(
    'prioritizes failure over success and already-signed (%s)',
    (body) => {
      expect(evaluate(body).status).toBe('failed')
    }
  )
  it('requires business confirmation and skips blank keywords', () => {
    expect(evaluate('{}').status).toBe('unverified')
    expect(
      evaluate('{}', { successKeywords: ['', '  '], alreadySignedKeywords: [''] }).verification
    ).toBe('passive_unverified')
    expect(evaluate('{"success":true}').status).toBe('success')
    expect(evaluate('今日已签到').status).toBe('already_signed')
    expect(
      evaluateCheckinResponse({ ok: false, status: 500, bodyText: '签到成功' }, rule).status
    ).toBe('failed')
    expect(
      evaluateCheckinResponse({ ok: false, status: 0, bodyText: '', error: 'timeout' }, rule).status
    ).toBe('unverified')
  })
  it('uses typed JSON assertions and requires the asserted field to exist', () => {
    const responseAssertion = { jsonPath: '$.data.items[0].done', equals: true }
    expect(evaluate('{"data":{"items":[{"done":true}]}}', { responseAssertion }).status).toBe(
      'success'
    )
    expect(evaluate('{"data":{"items":[{"done":"true"}]}}', { responseAssertion }).status).toBe(
      'failed'
    )
    expect(evaluate('{"success":true}', { responseAssertion }).status).toBe('unverified')
    expect(
      evaluate('{"success":false,"data":{"items":[{"done":true}]}}', { responseAssertion }).status
    ).toBe('failed')
  })
  it('reads only own JSON properties and rejects invalid paths', () => {
    expect(readJsonPath({ data: [{ done: null }] }, '$.data[0].done')).toBeNull()
    expect(readJsonPath({}, '__proto__.polluted')).toBeUndefined()
    expect(readJsonPath({ data: [] }, 'data[-1]')).toBeUndefined()
  })
})
