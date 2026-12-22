import type { AppSettings, PromptUpsertInput, SiteUpsertInput } from './types'
import {
  isRecord,
  validatePromptInput,
  validateSettingsPatch,
  validateSiteInput
} from './validation-utils'

const secretKey =
  /^(password|pwd|encryptedPassword|hasPassword|authorization|cookie|set-cookie|x-api-key|api[_-]?key|token|access[_-]?token|refresh[_-]?token|session(?:[_-]?(?:id|token))?|cf_clearance)$/i
const portableHeaders = new Set(['accept', 'accept-language', 'content-type', 'new-api-user'])
function redactUrl(value: string): string {
  try {
    const absolute = /^[a-z][a-z\d+.-]*:/i.test(value)
    const url = new URL(value, 'https://backup.invalid')
    let changed = false
    if (url.username || url.password) {
      url.username = ''
      url.password = ''
      changed = true
    }
    for (const key of [...url.searchParams.keys()])
      if (secretKey.test(key)) {
        url.searchParams.delete(key)
        changed = true
      }
    const fragment = new URLSearchParams(url.hash.slice(1))
    for (const key of [...fragment.keys()])
      if (secretKey.test(key)) {
        fragment.delete(key)
        url.hash = fragment.toString()
        changed = true
      }
    if (!changed) return value
    return absolute ? url.toString() : url.pathname + url.search + url.hash
  } catch {
    return value
  }
}
export function redactSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSecrets)
  if (!isRecord(value)) return value
  const result: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    if (secretKey.test(key)) continue
    if (key === 'fetchBody' || (key === 'body' && value.type === 'fetch')) continue
    if ((key === 'fetchHeaders' || key === 'headers') && isRecord(item)) {
      result[key] = Object.fromEntries(
        Object.entries(item).filter(([name]) => portableHeaders.has(name.toLowerCase()))
      )
      continue
    }
    if (
      ['url', 'fetchUrl', 'siteUrl', 'loginUrl', 'checkinUrl', 'logoutUrl'].includes(key) &&
      typeof item === 'string'
    ) {
      result[key] = redactUrl(item)
      continue
    }
    if (
      key === 'value' &&
      value.type === 'fill' &&
      !(typeof item === 'string' && /^\{\{\s*[a-zA-Z_][\w.]*\s*\}\}$/.test(item))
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
  prompts?: PromptUpsertInput[]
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
  let prompts: PromptUpsertInput[] | undefined
  if (source.prompts !== undefined) {
    if (!Array.isArray(source.prompts) || source.prompts.length > 2000) {
      throw new Error('备份中的 prompts 字段必须为数组')
    }
    prompts = source.prompts.map((entry, index) => {
      if (!isRecord(entry)) throw new Error('第 ' + (index + 1) + ' 条提示词配置无效')
      const candidate: Record<string, unknown> = {
        id: typeof entry.id === 'string' ? entry.id : undefined,
        title: entry.title,
        content: entry.content,
        tags: entry.tags,
        pinned: entry.pinned,
        siteId: typeof entry.siteId === 'string' ? entry.siteId : undefined
      }
      validatePromptInput(candidate)
      return candidate
    })
  }
  return {
    version,
    sites,
    prompts,
    settings: source.settings as Partial<AppSettings> | undefined
  }
}
