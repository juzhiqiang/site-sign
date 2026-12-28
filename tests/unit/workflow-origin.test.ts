import { expect, it } from 'vitest'
import { workflowOriginError, canUpdateWorkflowOrigin } from '../../src/shared/workflow-origin'

it('reports origins without URL credentials, query, path, or hash', () => {
  const site = 'https://img.demo.test/'
  expect(workflowOriginError(site, site + 'path')).toBeUndefined()
  expect(workflowOriginError(site, 'https://demo.test/private?token=abc#xyz')).toBe(
    '配置站点 https://img.demo.test，当前页面 https://demo.test。请在流程编辑器核对站点地址'
  )
  for (const url of ['about:blank', 'file:///private', 'https://user:secret@img.demo.test/']) {
    expect(workflowOriginError(site, url)).toBeTruthy()
    expect(workflowOriginError(site, url)).not.toMatch(/secret|private/)
  }
})
it('only offers canonical host changes and never accepts a downgrade or lookalike', () => {
  const site = 'https://img.demo.test'
  expect(canUpdateWorkflowOrigin(site, 'https://demo.test')).toBe(true)
  expect(canUpdateWorkflowOrigin('http://demo.test', 'https://demo.test')).toBe(true)
  for (const url of [
    site,
    'http://demo.test',
    'https://demo.test.fake',
    'https://auth.demo.test',
    'https://demo.test@other.test',
    'javascript:void(0)',
    'https://demo.test/oauth?code=x'
  ]) {
    expect(canUpdateWorkflowOrigin(site, url)).toBe(false)
  }
})
