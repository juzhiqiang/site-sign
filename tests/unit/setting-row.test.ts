import { describe, expect, it } from 'vitest'
import { parseSettingNumberDraft } from '../../src/renderer/components/settings/setting-number'

describe('parseSettingNumberDraft', () => {
  it('accepts integer drafts within bounds', () => {
    expect(parseSettingNumberDraft('15', 1, 365)).toBe(15)
    expect(parseSettingNumberDraft(' 0 ', 0, 720)).toBe(0)
    expect(parseSettingNumberDraft('365', 1, 365)).toBe(365)
  })

  it('rejects blank, fractional, negative outside range and non-numeric drafts', () => {
    for (const raw of ['', '   ', '1.5', '-1', '366', '0', '1e2', 'abc', '15天']) {
      expect(parseSettingNumberDraft(raw, 1, 365)).toBeUndefined()
    }
  })
})
