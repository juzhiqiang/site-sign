import { SITE_PRESETS } from '../../../shared/presets'
import {
  parsePreLoginStepsJson,
  parseRecipeStepsJson,
  validatePreLoginSteps,
  validateRecipeSteps
} from '../../../shared/recipe-utils'
import { isHttpOrHttpsUrl } from '../../../shared/site-utils'
import { createTemplateSource, sanitizeTemplateSource } from '../../../shared/template-utils'
import type {
  AuthType,
  BalanceVerifyRule,
  CheckinActionMode,
  JsonResponseAssertion,
  PreLoginStep,
  RecipeStep,
  SessionScope,
  SiteAccountInput,
  SiteConfig,
  SitePreset,
  SiteTemplateSource,
  SiteUpsertInput
} from '../../../shared/types'

export type AccountDraft = SiteAccountInput & {
  hasPassword?: boolean
}

export type IdempotentOverride = 'default' | 'skip' | 'always_run'

export interface DrawerFormState {
  presetId: string
  templateSource?: SiteTemplateSource
  name: string
  siteUrl: string
  loginUrl: string
  checkinUrl: string
  authType: AuthType
  enabled: boolean
  autoCheckin: boolean
  sessionScope: SessionScope
  sitePartition: string
  cfAutoWaitSeconds: string
  notes: string
  oauthButtonText: string
  oauthButtonSelector: string
  autoApproveOAuth: boolean
  username: string
  password: string
  usernameSelector: string
  passwordSelector: string
  submitSelector: string
  loggedInSelector: string
  loginRedirectPatterns: string
  preLoginStepsJson: string
  mode: CheckinActionMode
  buttonText: string
  buttonSelector: string
  fetchUrl: string
  fetchMethod: 'GET' | 'POST'
  fetchHeadersJson: string
  fetchBody: string
  responseJsonPath: string
  responseEqualsJson: string
  extractNewApiUserHeader: boolean
  successKeywords: string
  alreadySignedKeywords: string
  failureKeywords: string
  settleDelayMs: string
  requireFreshLogin: boolean
  rewardOnLogin: boolean
  logoutUrl: string
  logoutButtonSelector: string
  logoutButtonText: string
  clearSiteCookiesOnLogout: boolean
  directHttpEnabled: boolean
  idempotentOverride: IdempotentOverride
  verifyEnabled: boolean
  verifyMode: BalanceVerifyRule['mode']
  verifyMethod: 'GET' | 'POST'
  verifyUrl: string
  verifyJsonPath: string
  verifySelector: string
  verifyDivisor: string
  verifyUnitLabel: string
  verifyRequirePositive: boolean
  challengeHardSec: string
  challengeIdleSec: string
  deferToManualQueue: boolean
  accountsList: AccountDraft[]
  stepsJson: string
}

export function splitKeywords(text: string): string[] {
  return text
    .split(/[,，\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
}

export function joinKeywords(list?: string[]): string {
  return (list ?? []).join(', ')
}

export function defaultAccountPartition(authType: AuthType, index: number): string {
  if (authType === 'linuxdo' || authType === 'github') return ''
  return `persist:sitesign-custom-${index + 1}`
}

export function buildFormFromTemplate(
  tpl: Omit<SiteUpsertInput, 'id'>,
  presetId: string,
  blankIdentityFields = false
): DrawerFormState {
  const preset = SITE_PRESETS.find((p) => p.id === presetId)
  return {
    presetId,
    templateSource: tpl.template
      ? sanitizeTemplateSource(tpl.template)
      : preset
        ? createTemplateSource(preset)
        : undefined,
    name: blankIdentityFields ? '' : tpl.name,
    siteUrl: blankIdentityFields ? '' : tpl.siteUrl,
    loginUrl: blankIdentityFields ? '' : (tpl.loginUrl ?? ''),
    checkinUrl: blankIdentityFields ? '' : (tpl.checkinUrl ?? ''),
    authType: tpl.authType,
    enabled: tpl.enabled,
    autoCheckin: tpl.autoCheckin !== false,
    sessionScope: tpl.sessionScope ?? 'shared',
    sitePartition: tpl.partition ?? '',
    cfAutoWaitSeconds: tpl.cfAutoWaitSeconds ? String(tpl.cfAutoWaitSeconds) : '',
    notes: tpl.notes ?? '',
    oauthButtonText:
      tpl.loginRule.oauthButtonText ?? (tpl.authType === 'github' ? 'GitHub' : 'Linux'),
    oauthButtonSelector: tpl.loginRule.oauthButtonSelector ?? '',
    autoApproveOAuth: tpl.loginRule.autoApproveOAuth ?? true,
    username: tpl.loginRule.username ?? '',
    password: '',
    usernameSelector: tpl.loginRule.usernameSelector ?? '',
    passwordSelector: tpl.loginRule.passwordSelector ?? '',
    submitSelector: tpl.loginRule.submitSelector ?? '',
    loggedInSelector: tpl.loginRule.loggedInSelector ?? '',
    loginRedirectPatterns: joinKeywords(
      tpl.loginRule.loginRedirectPatterns ?? ['/login', '/signin']
    ),
    preLoginStepsJson:
      tpl.loginRule.preLoginSteps && tpl.loginRule.preLoginSteps.length > 0
        ? JSON.stringify(tpl.loginRule.preLoginSteps, null, 2)
        : '',
    mode: tpl.checkinRule.mode,
    buttonText: tpl.checkinRule.buttonText ?? '签到',
    buttonSelector: tpl.checkinRule.buttonSelector ?? '',
    fetchUrl: tpl.checkinRule.fetchUrl ?? '',
    fetchMethod: tpl.checkinRule.fetchMethod ?? 'POST',
    fetchHeadersJson:
      tpl.checkinRule.fetchHeaders && Object.keys(tpl.checkinRule.fetchHeaders).length > 0
        ? JSON.stringify(tpl.checkinRule.fetchHeaders, null, 2)
        : '',
    fetchBody: tpl.checkinRule.fetchBody ?? '',
    responseJsonPath: tpl.checkinRule.responseAssertion?.jsonPath ?? '',
    responseEqualsJson: tpl.checkinRule.responseAssertion
      ? JSON.stringify(tpl.checkinRule.responseAssertion.equals)
      : '',
    extractNewApiUserHeader: Boolean(tpl.checkinRule.extractNewApiUserHeader),
    successKeywords: joinKeywords(tpl.checkinRule.successKeywords),
    alreadySignedKeywords: joinKeywords(tpl.checkinRule.alreadySignedKeywords),
    failureKeywords: joinKeywords(tpl.checkinRule.failureKeywords),
    settleDelayMs:
      tpl.checkinRule.settleDelayMs !== undefined ? String(tpl.checkinRule.settleDelayMs) : '1000',
    requireFreshLogin: Boolean(tpl.rules?.requireFreshLogin),
    rewardOnLogin: Boolean(tpl.rules?.rewardOnLogin),
    logoutUrl: tpl.rules?.logoutUrl ?? '',
    logoutButtonSelector: tpl.rules?.logoutButtonSelector ?? '',
    logoutButtonText: tpl.rules?.logoutButtonText ?? '',
    clearSiteCookiesOnLogout: tpl.rules?.clearSiteCookiesOnLogout ?? true,
    directHttpEnabled: Boolean(tpl.rules?.directHttpEnabled),
    idempotentOverride:
      tpl.rules?.idempotentSkipToday === true
        ? 'skip'
        : tpl.rules?.idempotentSkipToday === false
          ? 'always_run'
          : 'default',
    verifyEnabled: Boolean(tpl.verify?.enabled),
    verifyMode: tpl.verify?.mode ?? 'fetch_json',
    verifyMethod: tpl.verify?.method ?? 'GET',
    verifyUrl: tpl.verify?.url ?? '/api/user/self',
    verifyJsonPath: tpl.verify?.jsonPath ?? 'data.quota',
    verifySelector: tpl.verify?.selector ?? '',
    verifyDivisor: tpl.verify?.unitDivisor ? String(tpl.verify.unitDivisor) : '',
    verifyUnitLabel: tpl.verify?.unitLabel ?? '',
    verifyRequirePositive: Boolean(tpl.verify?.requirePositiveDelta),
    challengeHardSec: tpl.challenge?.hardTimeoutSeconds
      ? String(tpl.challenge.hardTimeoutSeconds)
      : '',
    challengeIdleSec: tpl.challenge?.idleTimeoutSeconds
      ? String(tpl.challenge.idleTimeoutSeconds)
      : '',
    deferToManualQueue: Boolean(tpl.challenge?.deferToManualQueue),
    accountsList: tpl.accounts ? tpl.accounts.map((a) => ({ ...a })) : [],
    stepsJson: tpl.steps && tpl.steps.length > 0 ? JSON.stringify(tpl.steps, null, 2) : ''
  }
}

export function buildInitialFormState(
  editingSite: SiteConfig | null,
  initialPreset?: SitePreset | null
): DrawerFormState {
  if (editingSite) {
    return {
      presetId: editingSite.template?.presetId ?? '',
      templateSource: editingSite.template
        ? sanitizeTemplateSource(editingSite.template)
        : undefined,
      name: editingSite.name,
      siteUrl: editingSite.siteUrl,
      loginUrl: editingSite.loginUrl ?? '',
      checkinUrl: editingSite.checkinUrl ?? '',
      authType: editingSite.authType,
      enabled: editingSite.enabled,
      autoCheckin: editingSite.autoCheckin !== false,
      sessionScope: editingSite.sessionScope ?? 'shared',
      sitePartition: editingSite.partition ?? '',
      cfAutoWaitSeconds: editingSite.cfAutoWaitSeconds ? String(editingSite.cfAutoWaitSeconds) : '',
      notes: editingSite.notes ?? '',
      oauthButtonText: editingSite.loginRule.oauthButtonText ?? '',
      oauthButtonSelector: editingSite.loginRule.oauthButtonSelector ?? '',
      autoApproveOAuth: editingSite.loginRule.autoApproveOAuth ?? true,
      username: editingSite.loginRule.username ?? '',
      password: '',
      usernameSelector: editingSite.loginRule.usernameSelector ?? '',
      passwordSelector: editingSite.loginRule.passwordSelector ?? '',
      submitSelector: editingSite.loginRule.submitSelector ?? '',
      loggedInSelector: editingSite.loginRule.loggedInSelector ?? '',
      loginRedirectPatterns: joinKeywords(editingSite.loginRule.loginRedirectPatterns),
      preLoginStepsJson:
        editingSite.loginRule.preLoginSteps && editingSite.loginRule.preLoginSteps.length > 0
          ? JSON.stringify(editingSite.loginRule.preLoginSteps, null, 2)
          : '',
      mode: editingSite.checkinRule.mode,
      buttonText: editingSite.checkinRule.buttonText ?? '',
      buttonSelector: editingSite.checkinRule.buttonSelector ?? '',
      fetchUrl: editingSite.checkinRule.fetchUrl ?? '',
      fetchMethod: editingSite.checkinRule.fetchMethod ?? 'POST',
      fetchHeadersJson:
        editingSite.checkinRule.fetchHeaders &&
        Object.keys(editingSite.checkinRule.fetchHeaders).length > 0
          ? JSON.stringify(editingSite.checkinRule.fetchHeaders, null, 2)
          : '',
      fetchBody: editingSite.checkinRule.fetchBody ?? '',
      responseJsonPath: editingSite.checkinRule.responseAssertion?.jsonPath ?? '',
      responseEqualsJson: editingSite.checkinRule.responseAssertion
        ? JSON.stringify(editingSite.checkinRule.responseAssertion.equals)
        : '',
      extractNewApiUserHeader: Boolean(editingSite.checkinRule.extractNewApiUserHeader),
      successKeywords: joinKeywords(editingSite.checkinRule.successKeywords),
      alreadySignedKeywords: joinKeywords(editingSite.checkinRule.alreadySignedKeywords),
      failureKeywords: joinKeywords(editingSite.checkinRule.failureKeywords),
      settleDelayMs:
        editingSite.checkinRule.settleDelayMs !== undefined
          ? String(editingSite.checkinRule.settleDelayMs)
          : '1000',
      requireFreshLogin: Boolean(editingSite.rules?.requireFreshLogin),
      rewardOnLogin: Boolean(editingSite.rules?.rewardOnLogin),
      logoutUrl: editingSite.rules?.logoutUrl ?? '',
      logoutButtonSelector: editingSite.rules?.logoutButtonSelector ?? '',
      logoutButtonText: editingSite.rules?.logoutButtonText ?? '',
      clearSiteCookiesOnLogout: editingSite.rules?.clearSiteCookiesOnLogout ?? true,
      directHttpEnabled: Boolean(editingSite.rules?.directHttpEnabled),
      idempotentOverride:
        editingSite.rules?.idempotentSkipToday === true
          ? 'skip'
          : editingSite.rules?.idempotentSkipToday === false
            ? 'always_run'
            : 'default',
      verifyEnabled: Boolean(editingSite.verify?.enabled),
      verifyMode: editingSite.verify?.mode ?? 'fetch_json',
      verifyMethod: editingSite.verify?.method ?? 'GET',
      verifyUrl: editingSite.verify?.url ?? '/api/user/self',
      verifyJsonPath: editingSite.verify?.jsonPath ?? 'data.quota',
      verifySelector: editingSite.verify?.selector ?? '',
      verifyDivisor: editingSite.verify?.unitDivisor ? String(editingSite.verify.unitDivisor) : '',
      verifyUnitLabel: editingSite.verify?.unitLabel ?? '',
      verifyRequirePositive: Boolean(editingSite.verify?.requirePositiveDelta),
      challengeHardSec: editingSite.challenge?.hardTimeoutSeconds
        ? String(editingSite.challenge.hardTimeoutSeconds)
        : '',
      challengeIdleSec: editingSite.challenge?.idleTimeoutSeconds
        ? String(editingSite.challenge.idleTimeoutSeconds)
        : '',
      deferToManualQueue: Boolean(editingSite.challenge?.deferToManualQueue),
      accountsList: editingSite.accounts
        ? editingSite.accounts.map((a) => ({
            id: a.id,
            label: a.label,
            authType: a.authType,
            partition: a.partition,
            enabled: a.enabled,
            username: a.username,
            hasPassword: a.hasPassword,
            oauthButtonSelector: a.oauthButtonSelector,
            oauthButtonText: a.oauthButtonText
          }))
        : [],
      stepsJson:
        editingSite.steps && editingSite.steps.length > 0
          ? JSON.stringify(editingSite.steps, null, 2)
          : ''
    }
  }
  if (initialPreset) {
    return {
      ...buildFormFromTemplate(initialPreset.template, initialPreset.id, false),
      templateSource: createTemplateSource(initialPreset)
    }
  }
  return buildFormFromTemplate(SITE_PRESETS[0].template, SITE_PRESETS[0].id, true)
}

export function validateAndBuildSitePayload(
  form: DrawerFormState,
  editingSite: SiteConfig | null
): { ok: true; payload: SiteUpsertInput } | { ok: false; error: string } {
  const trimmedName = form.name.trim()
  const trimmedSiteUrl = form.siteUrl.trim()
  if (!trimmedName) {
    return { ok: false, error: '请填写站点名称' }
  }
  if (!isHttpOrHttpsUrl(trimmedSiteUrl)) {
    return { ok: false, error: '请输入有效的站点地址（仅支持 http:// 或 https://）' }
  }
  if (form.loginUrl.trim() && !isHttpOrHttpsUrl(form.loginUrl.trim())) {
    return { ok: false, error: '登录页地址必须是有效的 http:// 或 https:// 地址' }
  }
  if (form.checkinUrl.trim() && !isHttpOrHttpsUrl(form.checkinUrl.trim())) {
    return { ok: false, error: '签到页地址必须是有效的 http:// 或 https:// 地址' }
  }

  const hasSubAccounts = form.accountsList.length > 0
  if (!hasSubAccounts) {
    if (form.authType === 'password' && !form.username.trim()) {
      return { ok: false, error: '账号密码模式下请填写登录账号' }
    }
    if (form.authType === 'password' && !editingSite?.loginRule.hasPassword && !form.password) {
      return { ok: false, error: '首次配置账号密码站点时请填写登录密码' }
    }
  } else {
    for (let i = 0; i < form.accountsList.length; i += 1) {
      const acct = form.accountsList[i]
      if (!acct.label.trim()) {
        return { ok: false, error: `第 ${i + 1} 个子账号未填写名称` }
      }
      if (acct.enabled && acct.authType === 'password') {
        if (!acct.username?.trim()) {
          return { ok: false, error: `子账号「${acct.label}」未填写登录账号` }
        }
        if (!acct.hasPassword && !acct.password) {
          return { ok: false, error: `子账号「${acct.label}」首次配置需填写登录密码` }
        }
      }
    }
  }

  let parsedFetchHeaders: Record<string, string> | undefined
  if (form.mode === 'fetch' && form.fetchHeadersJson.trim()) {
    try {
      const rawHeaders = JSON.parse(form.fetchHeadersJson) as unknown
      if (!rawHeaders || typeof rawHeaders !== 'object' || Array.isArray(rawHeaders)) {
        return {
          ok: false,
          error: '自定义请求头 (fetchHeaders) 必须是 JSON 对象，例如 {"X-Token":"abc"}'
        }
      }
      parsedFetchHeaders = {}
      for (const [k, v] of Object.entries(rawHeaders as Record<string, unknown>)) {
        if (k.trim() && v !== undefined && v !== null) {
          parsedFetchHeaders[k.trim()] = String(v)
        }
      }
    } catch {
      return { ok: false, error: '自定义请求头 (fetchHeaders) JSON 格式有误，请检查语法' }
    }
  }

  let responseAssertion: JsonResponseAssertion | undefined
  if (form.responseJsonPath.trim() || form.responseEqualsJson.trim()) {
    if (!form.responseJsonPath.trim() || !form.responseEqualsJson.trim()) {
      return {
        ok: false,
        error: '响应断言需同时填写 JSON 路径和 JSON 标量期望值；不使用时请清空两项'
      }
    }
    try {
      const equals: unknown = JSON.parse(form.responseEqualsJson)
      if (
        equals !== null &&
        typeof equals !== 'string' &&
        typeof equals !== 'boolean' &&
        !(typeof equals === 'number' && Number.isFinite(equals))
      ) {
        return {
          ok: false,
          error: '响应断言期望值必须是 JSON 标量（字符串、有限数字、布尔值或 null）'
        }
      }
      responseAssertion = {
        jsonPath: form.responseJsonPath.trim(),
        equals: equals as JsonResponseAssertion['equals']
      }
    } catch {
      return { ok: false, error: '响应断言期望值 JSON 格式有误；字符串请使用双引号' }
    }
  }

  let parsedPreLoginSteps: PreLoginStep[] | undefined
  if (form.authType !== 'manual' && form.preLoginStepsJson.trim()) {
    const preParsed = parsePreLoginStepsJson(form.preLoginStepsJson)
    if (!preParsed.ok) {
      return { ok: false, error: preParsed.error }
    }
    const preErr = validatePreLoginSteps(preParsed.steps)
    if (preErr) {
      return { ok: false, error: preErr }
    }
    if (preParsed.steps.length > 0) {
      parsedPreLoginSteps = preParsed.steps
    }
  }

  let parsedSteps: RecipeStep[] | undefined
  if (form.stepsJson.trim()) {
    const stepParsed = parseRecipeStepsJson(form.stepsJson)
    if (!stepParsed.ok) {
      return { ok: false, error: stepParsed.error }
    }
    const semanticErr = validateRecipeSteps(stepParsed.steps)
    if (semanticErr) {
      return { ok: false, error: semanticErr }
    }
    if (stepParsed.steps.length > 0) {
      parsedSteps = stepParsed.steps
    }
  }

  const parsedCfWait = form.cfAutoWaitSeconds.trim() ? Number(form.cfAutoWaitSeconds) : undefined
  const parsedDelay = form.settleDelayMs.trim() ? Number(form.settleDelayMs) : undefined
  const parsedHardSec = form.challengeHardSec.trim() ? Number(form.challengeHardSec) : undefined
  const parsedIdleSec = form.challengeIdleSec.trim() ? Number(form.challengeIdleSec) : undefined
  const parsedDivisor = form.verifyDivisor.trim() ? Number(form.verifyDivisor) : undefined

  const idempotentSkipToday =
    form.idempotentOverride === 'skip'
      ? true
      : form.idempotentOverride === 'always_run'
        ? false
        : undefined

  const hasRules =
    form.requireFreshLogin ||
    form.rewardOnLogin ||
    form.directHttpEnabled ||
    Boolean(form.logoutUrl.trim()) ||
    Boolean(form.logoutButtonSelector.trim()) ||
    Boolean(form.logoutButtonText.trim()) ||
    idempotentSkipToday !== undefined

  const cleanAccounts: SiteAccountInput[] | undefined =
    form.accountsList.length > 0
      ? form.accountsList.map(({ hasPassword: _ignored, ...rest }) => ({
          ...rest,
          label: rest.label.trim(),
          partition: rest.partition?.trim() || undefined,
          username: rest.authType === 'password' ? rest.username?.trim() || undefined : undefined,
          password: rest.authType === 'password' && rest.password ? rest.password : undefined,
          oauthButtonText:
            rest.authType === 'linuxdo' || rest.authType === 'github'
              ? rest.oauthButtonText?.trim() || undefined
              : undefined,
          oauthButtonSelector:
            rest.authType === 'linuxdo' || rest.authType === 'github'
              ? rest.oauthButtonSelector?.trim() || undefined
              : undefined
        }))
      : undefined

  const payload: SiteUpsertInput = {
    id: editingSite?.id,
    name: trimmedName,
    siteUrl: trimmedSiteUrl,
    loginUrl: form.loginUrl.trim() || undefined,
    checkinUrl: form.checkinUrl.trim() || undefined,
    authType: form.authType,
    enabled: form.enabled,
    autoCheckin: form.authType === 'manual' ? undefined : form.autoCheckin,
    sessionScope:
      form.authType === 'linuxdo' || form.authType === 'github' ? 'shared' : form.sessionScope,
    partition: form.sitePartition.trim() || undefined,
    cfAutoWaitSeconds: parsedCfWait && parsedCfWait > 0 ? parsedCfWait : undefined,
    notes: form.notes.trim() || undefined,
    template: form.templateSource ? sanitizeTemplateSource(form.templateSource) : undefined,
    loginRule: {
      oauthButtonText:
        form.authType === 'linuxdo' || form.authType === 'github'
          ? form.oauthButtonText.trim() || undefined
          : undefined,
      oauthButtonSelector:
        form.authType === 'linuxdo' || form.authType === 'github'
          ? form.oauthButtonSelector.trim() || undefined
          : undefined,
      autoApproveOAuth:
        form.authType === 'linuxdo' || form.authType === 'github'
          ? form.autoApproveOAuth
          : undefined,
      username: form.authType === 'password' ? form.username.trim() || undefined : undefined,
      password: form.authType === 'password' && form.password ? form.password : undefined,
      usernameSelector:
        form.authType === 'password' ? form.usernameSelector.trim() || undefined : undefined,
      passwordSelector:
        form.authType === 'password' ? form.passwordSelector.trim() || undefined : undefined,
      submitSelector:
        form.authType === 'password' ? form.submitSelector.trim() || undefined : undefined,
      loggedInSelector: form.loggedInSelector.trim() || undefined,
      loginRedirectPatterns: splitKeywords(form.loginRedirectPatterns),
      preLoginSteps: form.authType !== 'manual' ? parsedPreLoginSteps : undefined
    },
    checkinRule: {
      responseAssertion,
      mode: form.authType === 'manual' ? 'click' : form.mode,
      buttonText: form.mode === 'click' ? form.buttonText.trim() || undefined : undefined,
      buttonSelector: form.mode === 'click' ? form.buttonSelector.trim() || undefined : undefined,
      fetchUrl: form.mode === 'fetch' ? form.fetchUrl.trim() || undefined : undefined,
      fetchMethod: form.mode === 'fetch' ? form.fetchMethod : undefined,
      fetchHeaders: form.mode === 'fetch' ? parsedFetchHeaders : undefined,
      fetchBody: form.mode === 'fetch' ? form.fetchBody.trim() || undefined : undefined,
      extractNewApiUserHeader: form.mode === 'fetch' ? form.extractNewApiUserHeader : undefined,
      successKeywords: splitKeywords(form.successKeywords),
      alreadySignedKeywords: splitKeywords(form.alreadySignedKeywords),
      failureKeywords: splitKeywords(form.failureKeywords),
      settleDelayMs: parsedDelay && parsedDelay >= 0 ? parsedDelay : undefined
    },
    rules: hasRules
      ? {
          requireFreshLogin: form.requireFreshLogin,
          rewardOnLogin: form.rewardOnLogin,
          logoutUrl: form.logoutUrl.trim() || undefined,
          logoutButtonSelector: form.logoutButtonSelector.trim() || undefined,
          logoutButtonText: form.logoutButtonText.trim() || undefined,
          clearSiteCookiesOnLogout: form.clearSiteCookiesOnLogout,
          directHttpEnabled: form.directHttpEnabled,
          idempotentSkipToday
        }
      : undefined,
    verify: form.verifyEnabled
      ? {
          enabled: true,
          mode: form.verifyMode,
          method: form.verifyMode === 'fetch_json' ? form.verifyMethod : undefined,
          url: form.verifyMode === 'fetch_json' ? form.verifyUrl.trim() || undefined : undefined,
          jsonPath:
            form.verifyMode === 'fetch_json' ? form.verifyJsonPath.trim() || undefined : undefined,
          selector:
            form.verifyMode === 'dom_selector'
              ? form.verifySelector.trim() || undefined
              : undefined,
          unitDivisor: parsedDivisor && parsedDivisor > 0 ? parsedDivisor : undefined,
          unitLabel: form.verifyUnitLabel.trim() || undefined,
          extractNewApiUserHeader: form.extractNewApiUserHeader,
          requirePositiveDelta: form.verifyRequirePositive
        }
      : undefined,
    challenge:
      parsedCfWait || parsedHardSec || parsedIdleSec || form.deferToManualQueue
        ? {
            softTimeoutSeconds: parsedCfWait && parsedCfWait > 0 ? parsedCfWait : undefined,
            hardTimeoutSeconds: parsedHardSec && parsedHardSec > 0 ? parsedHardSec : undefined,
            idleTimeoutSeconds: parsedIdleSec && parsedIdleSec > 0 ? parsedIdleSec : undefined,
            deferToManualQueue: form.deferToManualQueue
          }
        : undefined,
    accounts: cleanAccounts,
    steps: parsedSteps
  }

  return { ok: true, payload }
}
