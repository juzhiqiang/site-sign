import type { ResourceRow } from '../../../shared/resources'

export function resourceName({ site, account }: ResourceRow): string {
  return account ? site.name + ' · ' + account.label : site.name
}

export function formatBalance({ value, unit }: ResourceRow): string {
  if (value === undefined) return '余额未记录'
  const amount = value.toLocaleString('zh-CN', { maximumFractionDigits: 6 })
  return unit ? amount + ' ' + unit : amount
}

export function resourceWarnings(row: ResourceRow): string[] {
  const warnings: string[] = []
  if (row.low) warnings.push('余额不足')
  if (row.expiry === 'expired') warnings.push('已过期')
  if (row.expiry === 'soon') warnings.push('7 天内到期')
  if (row.stale) warnings.push('余额超过 7 天未更新')
  return warnings
}
