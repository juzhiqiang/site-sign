import { describe, it, expect } from 'vitest'
import { guidedSite, lessonUrl } from '../../src/shared/guided'
import { getPartitionForSite } from '../../src/shared/session-utils'
describe('guided registration', () => {
  it('starts with a private session outside unattended runs and strips query credentials', () => {
    const draft = guidedSite('example.test/claim?token=x#/daily?code=y', '')
    expect(draft).toMatchObject({
      siteUrl: 'https://example.test/claim#/daily',
      authType: 'session',
      name: 'example.test',
      autoCheckin: false,
      sessionScope: 'isolated'
    })
    expect(getPartitionForSite({ ...draft, id: 's' })).toBe('persist:sitesign-site-s')
    expect(lessonUrl('https://other.test', draft.siteUrl)).toBeUndefined()
  })
  it.each([
    'file:///bad',
    'javascript:alert(1)',
    'http://me:token@bad.test',
    'data:text/html,a',
    ''
  ])('rejects unsafe addresses %s', (input) => {
    expect(() => guidedSite(input, 'test')).toThrow()
  })
})
