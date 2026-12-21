import { isHttpOrHttpsUrl } from '../../shared/site-utils'
import type {
  SiteAccount,
  SiteAccountInput,
  SiteConfig,
  SiteRunResult,
  SiteRunStatus,
  SiteUpsertInput
} from '../../shared/types'
import type { AppRepository } from '../storage/repository'

export function makeImmediateDryRunResult(params: {
  siteId: string
  siteName: string
  startedAt: string
  status: SiteRunStatus
  message: string
  authType: SiteConfig['authType']
}): SiteRunResult {
  const nowIso = new Date().toISOString()
  return {
    siteId: params.siteId,
    siteName: params.siteName,
    authType: params.authType,
    status: params.status,
    message: params.message,
    startedAt: params.startedAt,
    finishedAt: nowIso,
    durationMs: 0,
    logs: [
      {
        timestamp: nowIso,
        level: params.status === 'failed' ? 'error' : 'warn',
        phase: params.status,
        message: params.message
      }
    ]
  }
}

export interface PreparedDryRunTarget {
  tempSite: SiteConfig
  activeAutoAccount?: SiteAccount
  activeAutoAccountInput?: SiteAccountInput
  effectiveAuthType: SiteConfig['authType']
  displayName: string
  rawInputPassword?: string
  clearPassword?: boolean
}

export function prepareDryRunTarget(
  input: SiteUpsertInput,
  startedAt: string
): { ok: true; target: PreparedDryRunTarget } | { ok: false; error: string } {
  const siteId = input.id?.trim() || 'dry-run-temp'
  const siteName = input.name?.trim() || '试运行站点'

  const trimmedSiteUrl = (input.siteUrl ?? '').trim()
  if (!isHttpOrHttpsUrl(trimmedSiteUrl)) {
    return { ok: false, error: '站点主地址必须为有效的 http:// 或 https:// URL' }
  }
  const trimmedLoginUrl = input.loginUrl?.trim() || undefined
  if (trimmedLoginUrl && !isHttpOrHttpsUrl(trimmedLoginUrl)) {
    return { ok: false, error: '登录页地址必须为有效的 http:// 或 https:// URL' }
  }
  const trimmedCheckinUrl = input.checkinUrl?.trim() || undefined
  if (trimmedCheckinUrl && !isHttpOrHttpsUrl(trimmedCheckinUrl)) {
    return { ok: false, error: '签到页地址必须为有效的 http:// 或 https:// URL' }
  }

  const normalizedAccounts: SiteAccount[] | undefined = input.accounts
    ? input.accounts
        .filter((a) => a && typeof a.label === 'string' && a.label.trim().length > 0)
        .map((a, idx) => ({
          id: a.id || `dry-run-acct-${idx + 1}`,
          label: a.label.trim(),
          authType: a.authType,
          partition: a.partition?.trim() || undefined,
          enabled: a.enabled ?? true,
          username: a.username?.trim() || undefined,
          oauthButtonSelector: a.oauthButtonSelector?.trim() || undefined,
          oauthButtonText: a.oauthButtonText?.trim() || undefined
        }))
    : undefined

  const activeAutoAccountInput = input.accounts?.find(
    (a) => a && a.label.trim().length > 0 && (a.enabled ?? true) && a.authType !== 'manual'
  )
  const activeAutoAccount = activeAutoAccountInput
    ? normalizedAccounts?.find(
        (a) =>
          (activeAutoAccountInput.id && a.id === activeAutoAccountInput.id) ||
          a.label === activeAutoAccountInput.label.trim()
      )
    : undefined

  const effectiveAuthType = activeAutoAccount?.authType ?? input.authType
  if (effectiveAuthType === 'manual') {
    return {
      ok: false,
      error: '纯手动打开站点无需自动试运行，请保存后直接通过内置浏览器打开'
    }
  }

  const { password: rawInputPassword, clearPassword, ...restLoginRule } = input.loginRule
  const sessionScope =
    input.authType === 'linuxdo' || input.authType === 'github'
      ? 'shared'
      : (input.sessionScope ?? 'shared')

  const tempSite: SiteConfig = {
    id: siteId,
    name: siteName,
    siteUrl: trimmedSiteUrl,
    loginUrl: trimmedLoginUrl,
    checkinUrl: trimmedCheckinUrl,
    authType: input.authType,
    enabled: input.enabled,
    sessionScope,
    partition: input.partition?.trim() || undefined,
    cfAutoWaitSeconds: input.cfAutoWaitSeconds,
    notes: input.notes?.trim() || undefined,
    loginRule: { ...restLoginRule },
    checkinRule: {
      ...input.checkinRule,
      successKeywords: (input.checkinRule.successKeywords ?? [])
        .map((k) => k.trim())
        .filter(Boolean),
      alreadySignedKeywords: (input.checkinRule.alreadySignedKeywords ?? [])
        .map((k) => k.trim())
        .filter(Boolean),
      failureKeywords: (input.checkinRule.failureKeywords ?? [])
        .map((k) => k.trim())
        .filter(Boolean)
    },
    accounts: normalizedAccounts && normalizedAccounts.length > 0 ? normalizedAccounts : undefined,
    rules: input.rules ? { ...input.rules } : undefined,
    verify: input.verify ? { ...input.verify } : undefined,
    challenge: input.challenge ? { ...input.challenge } : undefined,
    steps: input.steps && input.steps.length > 0 ? input.steps.map((st) => ({ ...st })) : undefined,
    createdAt: startedAt,
    updatedAt: startedAt
  }

  return {
    ok: true,
    target: {
      tempSite,
      activeAutoAccount,
      activeAutoAccountInput,
      effectiveAuthType,
      displayName: activeAutoAccount ? `${siteName} (${activeAutoAccount.label})` : siteName,
      rawInputPassword,
      clearPassword
    }
  }
}

export async function resolveDryRunPassword(
  repo: AppRepository,
  inputId: string | undefined,
  target: PreparedDryRunTarget
): Promise<string | undefined> {
  if (target.effectiveAuthType !== 'password') return undefined
  if (target.activeAutoAccountInput) {
    if (target.activeAutoAccountInput.clearPassword) return ''
    if (
      typeof target.activeAutoAccountInput.password === 'string' &&
      target.activeAutoAccountInput.password.length > 0
    ) {
      return target.activeAutoAccountInput.password
    }
    if (inputId && target.activeAutoAccountInput.id) {
      return await repo.decryptSitePasswordAsync(inputId, target.activeAutoAccountInput.id)
    }
    return undefined
  }
  if (target.clearPassword) return ''
  if (typeof target.rawInputPassword === 'string' && target.rawInputPassword.length > 0) {
    return target.rawInputPassword
  }
  if (inputId) {
    return await repo.decryptSitePasswordAsync(inputId)
  }
  return undefined
}
