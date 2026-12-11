import { describe, expect, it } from 'vitest'
import {
  computeBalanceDelta,
  extractJsonPathNumber,
  normalizeBalanceValue,
  parseNumericText
} from '../../src/main/engine/balance-verifier'

describe('balance-delta verifier', () => {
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

  it('computes balance delta and enforces requirePositiveDelta when enabled', () => {
    const ok = computeBalanceDelta(2, 3.5, {
      enabled: true,
      mode: 'fetch_json',
      unitLabel: 'USD',
      requirePositiveDelta: true
    })
    expect(ok.verified).toBe(true)
    expect(ok.snapshot.delta).toBe(1.5)
    expect(ok.summary).toContain('+1.5 USD')

    const flat = computeBalanceDelta(3.5, 3.5, {
      enabled: true,
      mode: 'fetch_json',
      unitLabel: 'USD',
      requirePositiveDelta: true
    })
    expect(flat.verified).toBe(false)
    expect(flat.snapshot.delta).toBe(0)
  })

  it.each([
    [undefined, 3],
    [2, undefined],
    [undefined, undefined],
    [NaN, 3],
    [2, Infinity]
  ])(
    'requires finite before and after balances for strict verification (%s, %s)',
    (before, after) => {
      expect(
        computeBalanceDelta(before, after, {
          enabled: true,
          mode: 'fetch_json',
          requirePositiveDelta: true
        }).verified
      ).toBe(false)
    }
  )
})
