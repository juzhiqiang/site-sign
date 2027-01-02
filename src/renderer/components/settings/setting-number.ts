/**
 * Parse an integer setting draft. Empty, fractional, non-numeric or out-of-range
 * input is invalid so a half-typed value never reaches persisted settings.
 */
export function parseSettingNumberDraft(raw: string, min: number, max: number): number | undefined {
  const trimmed = raw.trim()
  if (!/^-?\d+$/.test(trimmed)) return undefined
  const parsed = Number(trimmed)
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) return undefined
  return parsed
}
