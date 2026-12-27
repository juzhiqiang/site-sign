import { describe, expect, it } from 'vitest'
import {
  computeBalanceSnapshot,
  extractJsonPathNumber,
  normalizeBalanceValue,
  parseNumericText
} from '../../src/main/engine/balance-verifier'

describe('balance snapshot reader', () => {
  it('parses numbers from formatted currency and text strings', () => {
    expect(parseNumericText(500000)).toBe(500000)
    expect(parseNumericText('$12,345.67 USD')).toBe(12345.67)
    expect(parseNumericText('当前积分: 880 分')).toBe(880)
    expect(parseNumericText('暂无数字')).toBeUndefined()
  })

  it('extracts nested numeric values via dot JSON path and normalizes units', () => {
    const payload = { data: { quota: 1_500_000, wallets: [{ balance: '42.5' }] } }
    expect(extractJsonPathNumber(payload, 'data.quota')).toBe(1_500_000)
    expect(normalizeBalanceValue(1_500_000, 500_000)).toBe(3)
    expect(extractJsonPathNumber(payload, 'data.wallets.0.balance')).toBe(42.5)
    expect(extractJsonPathNumber(payload, 'data.missing')).toBeUndefined()
  })

  it('keeps the current balance readable without using movement as a gate', () => {
    const ok = computeBalanceSnapshot(2, 3.5, {
      enabled: true,
      mode: 'fetch_json',
      unitLabel: 'USD',
      requirePositiveDelta: true
    })
    expect(ok.verified).toBe(true)
    expect(ok.snapshot.delta).toBe(1.5)
    expect(ok.summary).toBe('当前余额 3.5 USD')

    const flat = computeBalanceSnapshot(3.5, 3.5, {
      enabled: true,
      mode: 'fetch_json',
      unitLabel: 'USD',
      requirePositiveDelta: true
    })
    expect(flat.verified).toBe(true)
    expect(flat.snapshot.delta).toBe(0)
  })

  it('treats any readable current balance as a valid snapshot regardless of movement', () => {
    const same = computeBalanceSnapshot(317.14, 317.14, {
      enabled: true,
      mode: 'fetch_json',
      unitLabel: '积分',
      requirePositiveDelta: true
    })
    const lower = computeBalanceSnapshot(317.14, 316.5, {
      enabled: true,
      mode: 'fetch_json',
      unitLabel: '积分',
      requirePositiveDelta: true
    })
    expect(same.verified).toBe(true)
    expect(same.snapshot.after).toBe(317.14)
    expect(lower.verified).toBe(true)
    expect(lower.snapshot.after).toBe(316.5)
  })

  it.each([
    [undefined, 3],
    [2, undefined],
    [undefined, undefined],
    [NaN, 3],
    [2, Infinity]
  ])('accepts any finite balance snapshot (%s, %s)', (before, after) => {
    expect(
      computeBalanceSnapshot(before, after, {
        enabled: true,
        mode: 'fetch_json',
        requirePositiveDelta: true
      }).verified
    ).toBe(before !== undefined || after !== undefined)
  })
})
