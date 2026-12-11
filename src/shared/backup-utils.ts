import type { AppSettings, SiteUpsertInput } from './types'
import { isRecord, validateSettingsPatch, validateSiteInput } from './validation-utils'

const secretKey =
  /^(password|encryptedPassword|hasPassword|authorization|cookie|set-cookie|x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token)$/i
export function redactSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSecrets)
  if (!isRecord(value)) return value
  const result: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    if (secretKey.test(key)) continue
    if (
      key === 'value' &&
      value.type === 'fill' &&
      /pass(word)?|secret/i.test(String(value.selector ?? ''))
    ) {
      result[key] = ''
      continue
    }
    result[key] = redactSecrets(item)
  }
  return result
}
export function parseBackup(jsonText: string): {
  version: number
  sites: SiteUpsertInput[]
  settings?: Partial<AppSettings>
} {
  if (typeof jsonText !== 'string' || jsonText.length > 10_000_000)
    throw new Error('备份文件过大或格式无效')
  const parsed: unknown = JSON.parse(jsonText)
  const source = Array.isArray(parsed) ? { version: 1, sites: parsed } : parsed
  if (!isRecord(source) || !Array.isArray(source.sites) || source.sites.length > 2000)
    throw new Error('导入文件必须包含 sites 数组')
  const version = source.version ?? 1
  if (version !== 1 && version !== 2) throw new Error('不支持的备份版本')
  if (source.settings !== undefined) validateSettingsPatch(source.settings)
  const sites = source.sites.map((entry, index) => {
    if (!isRecord(entry)) throw new Error('第 ' + (index + 1) + ' 个站点配置无效')
    const safe = redactSecrets(entry) as Record<string, unknown>
    const candidate = {
      ...safe,
      enabled: safe.enabled ?? true,
      loginRule: safe.loginRule ?? {},
      checkinRule: safe.checkinRule ?? {
        mode: 'click',
        successKeywords: ['签到成功'],
        alreadySignedKeywords: ['已签到']
      }
    }
    validateSiteInput(candidate)
    return candidate
  })
  return { version, sites, settings: source.settings as Partial<AppSettings> | undefined }
}
