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
  statusUrl: string
  statusPath: string
  statusEquals: string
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

type SiteFormSource = Omit<SiteUpsertInput, 'id'> | SiteConfig

function mapSiteSourceToForm(
  src: SiteFormSource,
  options: {
    presetId: string
    templateSource?: SiteTemplateSource
    blankIdentityFields?: boolean
    defaultOauthText?: boolean
    defaultButtonText?: string
    defaultRedirectPatterns?: string[]
    accountsList: AccountDraft[]
  }
): DrawerFormState {
  const {
    presetId,
    templateSource,
    blankIdentityFields = false,
    defaultOauthText = false,
    defaultButtonText = '',
    defaultRedirectPatterns,
    accountsList
  } = options

  return {
    presetId,
    templateSource,
    name: blankIdentityFields ? '' : src.name,
    siteUrl: blankIdentityFields ? '' : src.siteUrl,
    loginUrl: blankIdentityFields ? '' : (src.loginUrl ?? ''),
    checkinUrl: blankIdentityFields ? '' : (src.checkinUrl ?? ''),
    authType: src.authType,
    enabled: src.enabled,
    autoCheckin: src.autoCheckin !== false,
    sessionScope: src.sessionScope ?? 'shared',
    sitePartition: src.partition ?? '',
    cfAutoWaitSeconds: src.cfAutoWaitSeconds ? String(src.cfAutoWaitSeconds) : '',
    notes: src.notes ?? '',
    oauthButtonText:
      src.loginRule.oauthButtonText ??
      (defaultOauthText ? (src.authType === 'github' ? 'GitHub' : 'Linux') : ''),
    oauthButtonSelector: src.loginRule.oauthButtonSelector ?? '',
    autoApproveOAuth: src.loginRule.autoApproveOAuth ?? true,
    username: src.loginRule.username ?? '',
    password: '',
    usernameSelector: src.loginRule.usernameSelector ?? '',
    passwordSelector: src.loginRule.passwordSelector ?? '',
    submitSelector: src.loginRule.submitSelector ?? '',
    loggedInSelector: src.loginRule.loggedInSelector ?? '',
    loginRedirectPatterns: joinKeywords(
      src.loginRule.loginRedirectPatterns ?? defaultRedirectPatterns
    ),
    preLoginStepsJson:
      src.loginRule.preLoginSteps && src.loginRule.preLoginSteps.length > 0
        ? JSON.stringify(src.loginRule.preLoginSteps, null, 2)
        : '',
    mode: src.checkinRule.mode,
    buttonText: src.checkinRule.buttonText ?? defaultButtonText,
    buttonSelector: src.checkinRule.buttonSelector ?? '',
    fetchUrl: src.checkinRule.fetchUrl ?? '',
    fetchMethod: src.checkinRule.fetchMethod ?? 'POST',
    fetchHeadersJson:
      src.checkinRule.fetchHeaders && Object.keys(src.checkinRule.fetchHeaders).length > 0
        ? JSON.stringify(src.checkinRule.fetchHeaders, null, 2)
        : '',
    fetchBody: src.checkinRule.fetchBody ?? '',
    statusUrl: src.checkinRule.statusQuery?.url ?? '',
    statusPath: src.checkinRule.statusQuery?.jsonPath ?? '',
    statusEquals: JSON.stringify(src.checkinRule.statusQuery?.equals) ?? '',
    responseJsonPath: src.checkinRule.responseAssertion?.jsonPath ?? '',
    responseEqualsJson: src.checkinRule.responseAssertion
      ? JSON.stringify(src.checkinRule.responseAssertion.equals)
      : '',
    extractNewApiUserHeader: Boolean(src.checkinRule.extractNewApiUserHeader),
    successKeywords: joinKeywords(src.checkinRule.successKeywords),
    alreadySignedKeywords: joinKeywords(src.checkinRule.alreadySignedKeywords),
    failureKeywords: joinKeywords(src.checkinRule.failureKeywords),
    settleDelayMs:
      src.checkinRule.settleDelayMs !== undefined ? String(src.checkinRule.settleDelayMs) : '1000',
    requireFreshLogin: Boolean(src.rules?.requireFreshLogin),
    rewardOnLogin: Boolean(src.rules?.rewardOnLogin),
    logoutUrl: src.rules?.logoutUrl ?? '',
    logoutButtonSelector: src.rules?.logoutButtonSelector ?? '',
    logoutButtonText: src.rules?.logoutButtonText ?? '',
    clearSiteCookiesOnLogout: src.rules?.clearSiteCookiesOnLogout ?? true,
    directHttpEnabled: Boolean(src.rules?.directHttpEnabled),
    idempotentOverride:
      src.rules?.idempotentSkipToday === true
        ? 'skip'
        : src.rules?.idempotentSkipToday === false
          ? 'always_run'
          : 'default',
    verifyEnabled: Boolean(src.verify?.enabled),
    verifyMode: src.verify?.mode ?? 'fetch_json',
    verifyMethod: src.verify?.method ?? 'GET',
    verifyUrl: src.verify?.url ?? '/api/user/self',
    verifyJsonPath: src.verify?.jsonPath ?? 'data.quota',
    verifySelector: src.verify?.selector ?? '',
    verifyDivisor: src.verify?.unitDivisor ? String(src.verify.unitDivisor) : '',
    verifyUnitLabel: src.verify?.unitLabel ?? '',
    verifyRequirePositive: Boolean(src.verify?.requirePositiveDelta),
    challengeHardSec: src.challenge?.hardTimeoutSeconds
      ? String(src.challenge.hardTimeoutSeconds)
      : '',
    challengeIdleSec: src.challenge?.idleTimeoutSeconds
      ? String(src.challenge.idleTimeoutSeconds)
      : '',
    deferToManualQueue: Boolean(src.challenge?.deferToManualQueue),
    accountsList,
    stepsJson: src.steps && src.steps.length > 0 ? JSON.stringify(src.steps, null, 2) : ''
  }
}

export function buildFormFromTemplate(
  tpl: Omit<SiteUpsertInput, 'id'>,
  presetId: string,
  blankIdentityFields = false
): DrawerFormState {
  const preset = SITE_PRESETS.find((p) => p.id === presetId)
  return mapSiteSourceToForm(tpl, {
    presetId,
    templateSource: tpl.template
      ? sanitizeTemplateSource(tpl.template)
      : preset
        ? createTemplateSource(preset)
        : undefined,
    blankIdentityFields,
    defaultOauthText: true,
    defaultButtonText: '签到',
    defaultRedirectPatterns: ['/login', '/signin'],
    accountsList: tpl.accounts ? tpl.accounts.map((a) => ({ ...a })) : []
  })
}

export function buildInitialFormState(
  editingSite: SiteConfig | null,
  initialPreset?: SitePreset | null
): DrawerFormState {
  if (editingSite) {
    return mapSiteSourceToForm(editingSite, {
      presetId: editingSite.template?.presetId ?? '',
      templateSource: editingSite.template
        ? sanitizeTemplateSource(editingSite.template)
        : undefined,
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
        : []
    })
  }
  if (initialPreset) {
    return {
      ...buildFormFromTemplate(initialPreset.template, initialPreset.id, false),
      templateSource: createTemplateSource(initialPreset)
    }
  }
  return buildFormFromTemplate(SITE_PRESETS[0].template, SITE_PRESETS[0].id, true)
}

function validateBasicAndAccounts(
  form: DrawerFormState,
  editingSite: SiteConfig | null
): string | null {
  if (!form.name.trim()) return '请填写站点名称'
  if (!isHttpOrHttpsUrl(form.siteUrl.trim())) {
    return '请输入有效的站点地址（仅支持 http:// 或 https://）'
  }
  if (form.loginUrl.trim() && !isHttpOrHttpsUrl(form.loginUrl.trim())) {
    return '登录页地址必须是有效的 http:// 或 https:// 地址'
  }
  if (form.checkinUrl.trim() && !isHttpOrHttpsUrl(form.checkinUrl.trim())) {
    return '签到页地址必须是有效的 http:// 或 https:// 地址'
  }

  if (form.accountsList.length === 0) {
    if (form.authType === 'password' && !form.username.trim()) {
      return '账号密码模式下请填写登录账号'
    }
    if (form.authType === 'password' && !editingSite?.loginRule.hasPassword && !form.password) {
      return '首次配置账号密码站点时请填写登录密码'
    }
    return null
  }

  for (let i = 0; i < form.accountsList.length; i += 1) {
    const acct = form.accountsList[i]
    if (!acct.label.trim()) return `第 ${i + 1} 个子账号未填写名称`
    if (acct.enabled && acct.authType === 'password') {
      if (!acct.username?.trim()) return `子账号「${acct.label}」未填写登录账号`
      if (!acct.hasPassword && !acct.password) {
        return `子账号「${acct.label}」首次配置需填写登录密码`
      }
    }
  }
  return null
}

function parseFetchHeadersInput(
  rawText: string
): { ok: true; headers?: Record<string, string> } | { ok: false; error: string } {
  if (!rawText.trim()) return { ok: true }
  try {
    const rawHeaders = JSON.parse(rawText) as unknown
    if (!rawHeaders || typeof rawHeaders !== 'object' || Array.isArray(rawHeaders)) {
      return {
        ok: false,
        error: '自定义请求头 (fetchHeaders) 必须是 JSON 对象，例如 {"X-Token":"abc"}'
      }
    }
    const parsed: Record<string, string> = {}
    for (const [k, v] of Object.entries(rawHeaders as Record<string, unknown>)) {
      if (k.trim() && v !== undefined && v !== null) {
        parsed[k.trim()] = String(v)
      }
    }
    return { ok: true, headers: parsed }
  } catch {
    return { ok: false, error: '自定义请求头 (fetchHeaders) JSON 格式有误，请检查语法' }
  }
}

function parseResponseAssertionInput(
  jsonPath: string,
  equalsJson: string
): { ok: true; assertion?: JsonResponseAssertion } | { ok: false; error: string } {
  if (!jsonPath.trim() && !equalsJson.trim()) return { ok: true }
  if (!jsonPath.trim() || !equalsJson.trim()) {
    return {
      ok: false,
      error: '响应断言需同时填写 JSON 路径和 JSON 标量期望值；不使用时请清空两项'
    }
  }
  try {
    const equals: unknown = JSON.parse(equalsJson)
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
    return {
      ok: true,
      assertion: {
        jsonPath: jsonPath.trim(),
        equals: equals as JsonResponseAssertion['equals']
      }
    }
  } catch {
    return { ok: false, error: '响应断言期望值 JSON 格式有误；字符串请使用双引号' }
  }
}

export function validateAndBuildSitePayload(
  form: DrawerFormState,
  editingSite: SiteConfig | null
): { ok: true; payload: SiteUpsertInput } | { ok: false; error: string } {
  const basicErr = validateBasicAndAccounts(form, editingSite)
  if (basicErr) return { ok: false, error: basicErr }

  let parsedFetchHeaders: Record<string, string> | undefined
  if (form.mode === 'fetch') {
    const headersRes = parseFetchHeadersInput(form.fetchHeadersJson)
    if (!headersRes.ok) return headersRes
    parsedFetchHeaders = headersRes.headers
  }

  const assertionRes = parseResponseAssertionInput(form.responseJsonPath, form.responseEqualsJson)
  if (!assertionRes.ok) return assertionRes
  const query = parseResponseAssertionInput(form.statusPath, form.statusEquals)
  if (!query.ok) return query
  if (!!form.statusUrl.trim() !== !!query.assertion || query.assertion?.equals === null)
    return { ok: false, error: '请同时填写只读查询地址、字段和非空期望值' }

  let parsedPreLoginSteps: PreLoginStep[] | undefined
  if (form.authType !== 'manual' && form.preLoginStepsJson.trim()) {
    const preParsed = parsePreLoginStepsJson(form.preLoginStepsJson)
    if (!preParsed.ok) return { ok: false, error: preParsed.error }
    const preErr = validatePreLoginSteps(preParsed.steps)
    if (preErr) return { ok: false, error: preErr }
    if (preParsed.steps.length > 0) parsedPreLoginSteps = preParsed.steps
  }

  let parsedSteps: RecipeStep[] | undefined
  if (form.stepsJson.trim()) {
    const stepParsed = parseRecipeStepsJson(form.stepsJson)
    if (!stepParsed.ok) return { ok: false, error: stepParsed.error }
    const semanticErr = validateRecipeSteps(stepParsed.steps)
    if (semanticErr) return { ok: false, error: semanticErr }
    if (stepParsed.steps.length > 0) parsedSteps = stepParsed.steps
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
    name: form.name.trim(),
    siteUrl: form.siteUrl.trim(),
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
      statusQuery: query.assertion ? { url: form.statusUrl.trim(), ...query.assertion } : undefined,
      responseAssertion: assertionRes.assertion,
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
