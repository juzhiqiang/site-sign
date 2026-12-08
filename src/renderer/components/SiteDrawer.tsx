import { useEffect, useRef, useState, type FormEvent } from 'react'
import { X } from 'lucide-react'
import { SITE_PRESETS } from '../../shared/presets'
import { isHttpOrHttpsUrl } from '../../shared/site-utils'
import type {
  AuthType,
  BalanceVerifyRule,
  CheckinActionMode,
  RecipeStep,
  SessionScope,
  SiteAccountInput,
  SiteConfig,
  SitePreset,
  SiteUpsertInput
} from '../../shared/types'

interface SiteDrawerProps {
  open: boolean
  editingSite: SiteConfig | null
  initialPreset?: SitePreset | null
  onClose: () => void
  onSave: (input: SiteUpsertInput) => Promise<void>
}

type AccountDraft = SiteAccountInput & {
  hasPassword?: boolean
}

type IdempotentOverride = 'default' | 'skip' | 'always_run'

function splitKeywords(text: string): string[] {
  return text
    .split(/[,，\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
}

function joinKeywords(list?: string[]): string {
  return (list ?? []).join(', ')
}

function defaultAccountPartition(authType: AuthType, index: number): string {
  if (authType === 'linuxdo' || authType === 'github') return ''
  return `persist:sitesign-custom-${index + 1}`
}

export function SiteDrawer({
  open,
  editingSite,
  initialPreset,
  onClose,
  onSave
}: SiteDrawerProps) {
  const [presetId, setPresetId] = useState('')
  const [name, setName] = useState('')
  const [siteUrl, setSiteUrl] = useState('')
  const [loginUrl, setLoginUrl] = useState('')
  const [checkinUrl, setCheckinUrl] = useState('')
  const [authType, setAuthType] = useState<AuthType>('linuxdo')
  const [enabled, setEnabled] = useState(true)
  const [sessionScope, setSessionScope] = useState<SessionScope>('shared')
  const [sitePartition, setSitePartition] = useState('')
  const [cfAutoWaitSeconds, setCfAutoWaitSeconds] = useState<string>('')
  const [notes, setNotes] = useState('')

  // Login rule fields
  const [oauthButtonText, setOauthButtonText] = useState('Linux')
  const [oauthButtonSelector, setOauthButtonSelector] = useState('')
  const [autoApproveOAuth, setAutoApproveOAuth] = useState(true)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [usernameSelector, setUsernameSelector] = useState('')
  const [passwordSelector, setPasswordSelector] = useState('')
  const [submitSelector, setSubmitSelector] = useState('')
  const [loggedInSelector, setLoggedInSelector] = useState('')
  const [loginRedirectPatterns, setLoginRedirectPatterns] = useState('/login, /signin, /sign-in')

  // Check-in rule fields
  const [mode, setMode] = useState<CheckinActionMode>('click')
  const [buttonText, setButtonText] = useState('签到')
  const [buttonSelector, setButtonSelector] = useState('')
  const [fetchUrl, setFetchUrl] = useState('')
  const [fetchMethod, setFetchMethod] = useState<'GET' | 'POST'>('POST')
  const [fetchHeadersJson, setFetchHeadersJson] = useState('')
  const [fetchBody, setFetchBody] = useState('')
  const [extractNewApiUserHeader, setExtractNewApiUserHeader] = useState(false)
  const [successKeywords, setSuccessKeywords] = useState('签到成功, 获得, 已领取, success')
  const [alreadySignedKeywords, setAlreadySignedKeywords] = useState('已签到, 今日已签, already checked in')
  const [failureKeywords, setFailureKeywords] = useState('')
  const [settleDelayMs, setSettleDelayMs] = useState('1000')

  // L5 Advanced closed-loop rules
  const [requireFreshLogin, setRequireFreshLogin] = useState(false)
  const [rewardOnLogin, setRewardOnLogin] = useState(false)
  const [logoutUrl, setLogoutUrl] = useState('')
  const [logoutButtonSelector, setLogoutButtonSelector] = useState('')
  const [logoutButtonText, setLogoutButtonText] = useState('')
  const [clearSiteCookiesOnLogout, setClearSiteCookiesOnLogout] = useState(true)
  const [directHttpEnabled, setDirectHttpEnabled] = useState(false)
  const [idempotentOverride, setIdempotentOverride] = useState<IdempotentOverride>('default')

  // Balance-delta verifier
  const [verifyEnabled, setVerifyEnabled] = useState(false)
  const [verifyMode, setVerifyMode] = useState<BalanceVerifyRule['mode']>('fetch_json')
  const [verifyMethod, setVerifyMethod] = useState<'GET' | 'POST'>('GET')
  const [verifyUrl, setVerifyUrl] = useState('/api/user/self')
  const [verifyJsonPath, setVerifyJsonPath] = useState('data.quota')
  const [verifySelector, setVerifySelector] = useState('')
  const [verifyDivisor, setVerifyDivisor] = useState('500000')
  const [verifyUnitLabel, setVerifyUnitLabel] = useState('USD')
  const [verifyRequirePositive, setVerifyRequirePositive] = useState(false)

  // 3-stage challenge overrides
  const [challengeHardSec, setChallengeHardSec] = useState('')
  const [challengeIdleSec, setChallengeIdleSec] = useState('')
  const [deferToManualQueue, setDeferToManualQueue] = useState(false)

  // Multi-account & Recipe DSL JSON
  const [accountsList, setAccountsList] = useState<AccountDraft[]>([])
  const [stepsJson, setStepsJson] = useState('')

  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const dialogRef = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open && !dialog.open) {
      dialog.showModal()
    } else if (!open && dialog.open) {
      dialog.close()
    }
  }, [open])

  const applyTemplate = (tpl: Omit<SiteUpsertInput, 'id'>): void => {
    setName(tpl.name)
    setSiteUrl(tpl.siteUrl)
    setLoginUrl(tpl.loginUrl ?? '')
    setCheckinUrl(tpl.checkinUrl ?? '')
    setAuthType(tpl.authType)
    setEnabled(tpl.enabled)
    setSessionScope(tpl.sessionScope ?? 'shared')
    setSitePartition(tpl.partition ?? '')
    setCfAutoWaitSeconds(tpl.cfAutoWaitSeconds ? String(tpl.cfAutoWaitSeconds) : '')
    setNotes(tpl.notes ?? '')

    setOauthButtonText(tpl.loginRule.oauthButtonText ?? (tpl.authType === 'github' ? 'GitHub' : 'Linux'))
    setOauthButtonSelector(tpl.loginRule.oauthButtonSelector ?? '')
    setAutoApproveOAuth(tpl.loginRule.autoApproveOAuth ?? true)
    setUsername(tpl.loginRule.username ?? '')
    setPassword('')
    setUsernameSelector(tpl.loginRule.usernameSelector ?? '')
    setPasswordSelector(tpl.loginRule.passwordSelector ?? '')
    setSubmitSelector(tpl.loginRule.submitSelector ?? '')
    setLoggedInSelector(tpl.loginRule.loggedInSelector ?? '')
    setLoginRedirectPatterns(joinKeywords(tpl.loginRule.loginRedirectPatterns ?? ['/login', '/signin']))

    setMode(tpl.checkinRule.mode)
    setButtonText(tpl.checkinRule.buttonText ?? '签到')
    setButtonSelector(tpl.checkinRule.buttonSelector ?? '')
    setFetchUrl(tpl.checkinRule.fetchUrl ?? '')
    setFetchMethod(tpl.checkinRule.fetchMethod ?? 'POST')
    setFetchHeadersJson(
      tpl.checkinRule.fetchHeaders && Object.keys(tpl.checkinRule.fetchHeaders).length > 0
        ? JSON.stringify(tpl.checkinRule.fetchHeaders, null, 2)
        : ''
    )
    setFetchBody(tpl.checkinRule.fetchBody ?? '')
    setExtractNewApiUserHeader(Boolean(tpl.checkinRule.extractNewApiUserHeader))
    setSuccessKeywords(joinKeywords(tpl.checkinRule.successKeywords))
    setAlreadySignedKeywords(joinKeywords(tpl.checkinRule.alreadySignedKeywords))
    setFailureKeywords(joinKeywords(tpl.checkinRule.failureKeywords))
    setSettleDelayMs(tpl.checkinRule.settleDelayMs !== undefined ? String(tpl.checkinRule.settleDelayMs) : '1000')

    setRequireFreshLogin(Boolean(tpl.rules?.requireFreshLogin))
    setRewardOnLogin(Boolean(tpl.rules?.rewardOnLogin))
    setLogoutUrl(tpl.rules?.logoutUrl ?? '')
    setLogoutButtonSelector(tpl.rules?.logoutButtonSelector ?? '')
    setLogoutButtonText(tpl.rules?.logoutButtonText ?? '')
    setClearSiteCookiesOnLogout(tpl.rules?.clearSiteCookiesOnLogout ?? true)
    setDirectHttpEnabled(Boolean(tpl.rules?.directHttpEnabled))
    setIdempotentOverride(
      tpl.rules?.idempotentSkipToday === true
        ? 'skip'
        : tpl.rules?.idempotentSkipToday === false
          ? 'always_run'
          : 'default'
    )

    setVerifyEnabled(Boolean(tpl.verify?.enabled))
    setVerifyMode(tpl.verify?.mode ?? 'fetch_json')
    setVerifyMethod(tpl.verify?.method ?? 'GET')
    setVerifyUrl(tpl.verify?.url ?? '/api/user/self')
    setVerifyJsonPath(tpl.verify?.jsonPath ?? 'data.quota')
    setVerifySelector(tpl.verify?.selector ?? '')
    setVerifyDivisor(tpl.verify?.unitDivisor ? String(tpl.verify.unitDivisor) : '')
    setVerifyUnitLabel(tpl.verify?.unitLabel ?? '')
    setVerifyRequirePositive(Boolean(tpl.verify?.requirePositiveDelta))

    setChallengeHardSec(tpl.challenge?.hardTimeoutSeconds ? String(tpl.challenge.hardTimeoutSeconds) : '')
    setChallengeIdleSec(tpl.challenge?.idleTimeoutSeconds ? String(tpl.challenge.idleTimeoutSeconds) : '')
    setDeferToManualQueue(Boolean(tpl.challenge?.deferToManualQueue))
    setAccountsList(tpl.accounts ? tpl.accounts.map((a) => ({ ...a })) : [])
    setStepsJson(tpl.steps && tpl.steps.length > 0 ? JSON.stringify(tpl.steps, null, 2) : '')
  }

  useEffect(() => {
    if (!open) return
    setFormError(null)
    if (editingSite) {
      setPresetId('')
      setName(editingSite.name)
      setSiteUrl(editingSite.siteUrl)
      setLoginUrl(editingSite.loginUrl ?? '')
      setCheckinUrl(editingSite.checkinUrl ?? '')
      setAuthType(editingSite.authType)
      setEnabled(editingSite.enabled)
      setSessionScope(editingSite.sessionScope ?? 'shared')
      setSitePartition(editingSite.partition ?? '')
      setCfAutoWaitSeconds(editingSite.cfAutoWaitSeconds ? String(editingSite.cfAutoWaitSeconds) : '')
      setNotes(editingSite.notes ?? '')

      setOauthButtonText(editingSite.loginRule.oauthButtonText ?? '')
      setOauthButtonSelector(editingSite.loginRule.oauthButtonSelector ?? '')
      setAutoApproveOAuth(editingSite.loginRule.autoApproveOAuth ?? true)
      setUsername(editingSite.loginRule.username ?? '')
      setPassword('')
      setUsernameSelector(editingSite.loginRule.usernameSelector ?? '')
      setPasswordSelector(editingSite.loginRule.passwordSelector ?? '')
      setSubmitSelector(editingSite.loginRule.submitSelector ?? '')
      setLoggedInSelector(editingSite.loginRule.loggedInSelector ?? '')
      setLoginRedirectPatterns(joinKeywords(editingSite.loginRule.loginRedirectPatterns))

      setMode(editingSite.checkinRule.mode)
      setButtonText(editingSite.checkinRule.buttonText ?? '')
      setButtonSelector(editingSite.checkinRule.buttonSelector ?? '')
      setFetchUrl(editingSite.checkinRule.fetchUrl ?? '')
      setFetchMethod(editingSite.checkinRule.fetchMethod ?? 'POST')
      setFetchHeadersJson(
        editingSite.checkinRule.fetchHeaders && Object.keys(editingSite.checkinRule.fetchHeaders).length > 0
          ? JSON.stringify(editingSite.checkinRule.fetchHeaders, null, 2)
          : ''
      )
      setFetchBody(editingSite.checkinRule.fetchBody ?? '')
      setExtractNewApiUserHeader(Boolean(editingSite.checkinRule.extractNewApiUserHeader))
      setSuccessKeywords(joinKeywords(editingSite.checkinRule.successKeywords))
      setAlreadySignedKeywords(joinKeywords(editingSite.checkinRule.alreadySignedKeywords))
      setFailureKeywords(joinKeywords(editingSite.checkinRule.failureKeywords))
      setSettleDelayMs(
        editingSite.checkinRule.settleDelayMs !== undefined
          ? String(editingSite.checkinRule.settleDelayMs)
          : '1000'
      )

      setRequireFreshLogin(Boolean(editingSite.rules?.requireFreshLogin))
      setRewardOnLogin(Boolean(editingSite.rules?.rewardOnLogin))
      setLogoutUrl(editingSite.rules?.logoutUrl ?? '')
      setLogoutButtonSelector(editingSite.rules?.logoutButtonSelector ?? '')
      setLogoutButtonText(editingSite.rules?.logoutButtonText ?? '')
      setClearSiteCookiesOnLogout(editingSite.rules?.clearSiteCookiesOnLogout ?? true)
      setDirectHttpEnabled(Boolean(editingSite.rules?.directHttpEnabled))
      setIdempotentOverride(
        editingSite.rules?.idempotentSkipToday === true
          ? 'skip'
          : editingSite.rules?.idempotentSkipToday === false
            ? 'always_run'
            : 'default'
      )

      setVerifyEnabled(Boolean(editingSite.verify?.enabled))
      setVerifyMode(editingSite.verify?.mode ?? 'fetch_json')
      setVerifyMethod(editingSite.verify?.method ?? 'GET')
      setVerifyUrl(editingSite.verify?.url ?? '/api/user/self')
      setVerifyJsonPath(editingSite.verify?.jsonPath ?? 'data.quota')
      setVerifySelector(editingSite.verify?.selector ?? '')
      setVerifyDivisor(editingSite.verify?.unitDivisor ? String(editingSite.verify.unitDivisor) : '')
      setVerifyUnitLabel(editingSite.verify?.unitLabel ?? '')
      setVerifyRequirePositive(Boolean(editingSite.verify?.requirePositiveDelta))

      setChallengeHardSec(
        editingSite.challenge?.hardTimeoutSeconds ? String(editingSite.challenge.hardTimeoutSeconds) : ''
      )
      setChallengeIdleSec(
        editingSite.challenge?.idleTimeoutSeconds ? String(editingSite.challenge.idleTimeoutSeconds) : ''
      )
      setDeferToManualQueue(Boolean(editingSite.challenge?.deferToManualQueue))
      setAccountsList(
        editingSite.accounts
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
      )
      setStepsJson(
        editingSite.steps && editingSite.steps.length > 0
          ? JSON.stringify(editingSite.steps, null, 2)
          : ''
      )
    } else if (initialPreset) {
      setPresetId(initialPreset.id)
      applyTemplate(initialPreset.template)
    } else {
      setPresetId(SITE_PRESETS[0].id)
      applyTemplate(SITE_PRESETS[0].template)
      setName('')
      setSiteUrl('')
      setLoginUrl('')
      setCheckinUrl('')
    }
  }, [open, editingSite, initialPreset])

  const handlePresetChange = (nextId: string): void => {
    setPresetId(nextId)
    const found = SITE_PRESETS.find((p) => p.id === nextId)
    if (found) {
      applyTemplate(found.template)
    }
  }

  const handleSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    setFormError(null)

    const trimmedName = name.trim()
    const trimmedSiteUrl = siteUrl.trim()
    if (!trimmedName) {
      setFormError('请填写站点名称')
      return
    }
    if (!isHttpOrHttpsUrl(trimmedSiteUrl)) {
      setFormError('请输入有效的站点地址（仅支持 http:// 或 https://）')
      return
    }
    if (loginUrl.trim() && !isHttpOrHttpsUrl(loginUrl.trim())) {
      setFormError('登录页地址必须是有效的 http:// 或 https:// 地址')
      return
    }
    if (checkinUrl.trim() && !isHttpOrHttpsUrl(checkinUrl.trim())) {
      setFormError('签到页地址必须是有效的 http:// 或 https:// 地址')
      return
    }

    const hasSubAccounts = accountsList.length > 0
    if (!hasSubAccounts) {
      if (authType === 'password' && !username.trim()) {
        setFormError('账号密码模式下请填写登录账号')
        return
      }
      if (authType === 'password' && !editingSite?.loginRule.hasPassword && !password) {
        setFormError('首次配置账号密码站点时请填写登录密码')
        return
      }
    } else {
      for (let i = 0; i < accountsList.length; i += 1) {
        const acct = accountsList[i]
        if (!acct.label.trim()) {
          setFormError(`第 ${i + 1} 个子账号未填写名称`)
          return
        }
        if (acct.enabled && acct.authType === 'password') {
          if (!acct.username?.trim()) {
            setFormError(`子账号「${acct.label}」未填写登录账号`)
            return
          }
          if (!acct.hasPassword && !acct.password) {
            setFormError(`子账号「${acct.label}」首次配置需填写登录密码`)
            return
          }
        }
      }
    }

    let parsedFetchHeaders: Record<string, string> | undefined
    if (mode === 'fetch' && fetchHeadersJson.trim()) {
      try {
        const rawHeaders = JSON.parse(fetchHeadersJson) as unknown
        if (!rawHeaders || typeof rawHeaders !== 'object' || Array.isArray(rawHeaders)) {
          setFormError('自定义请求头 (fetchHeaders) 必须是 JSON 对象，例如 {"X-Token":"abc"}')
          return
        }
        parsedFetchHeaders = {}
        for (const [k, v] of Object.entries(rawHeaders as Record<string, unknown>)) {
          if (k.trim() && v !== undefined && v !== null) {
            parsedFetchHeaders[k.trim()] = String(v)
          }
        }
      } catch {
        setFormError('自定义请求头 (fetchHeaders) JSON 格式有误，请检查语法')
        return
      }
    }

    const parsedCfWait = cfAutoWaitSeconds.trim() ? Number(cfAutoWaitSeconds) : undefined
    const parsedDelay = settleDelayMs.trim() ? Number(settleDelayMs) : undefined
    const parsedHardSec = challengeHardSec.trim() ? Number(challengeHardSec) : undefined
    const parsedIdleSec = challengeIdleSec.trim() ? Number(challengeIdleSec) : undefined
    const parsedDivisor = verifyDivisor.trim() ? Number(verifyDivisor) : undefined

    let parsedSteps: RecipeStep[] | undefined
    if (stepsJson.trim()) {
      try {
        const raw = JSON.parse(stepsJson) as unknown
        if (!Array.isArray(raw)) {
          setFormError('自定义步骤链 (steps) 必须是合法 JSON 数组')
          return
        }
        parsedSteps = raw as RecipeStep[]
      } catch {
        setFormError('自定义步骤链 (steps) JSON 格式有误，请检查语法')
        return
      }
    }

    const idempotentSkipToday =
      idempotentOverride === 'skip'
        ? true
        : idempotentOverride === 'always_run'
          ? false
          : undefined

    const hasRules =
      requireFreshLogin ||
      rewardOnLogin ||
      directHttpEnabled ||
      Boolean(logoutUrl.trim()) ||
      Boolean(logoutButtonSelector.trim()) ||
      Boolean(logoutButtonText.trim()) ||
      idempotentSkipToday !== undefined

    const cleanAccounts: SiteAccountInput[] | undefined =
      accountsList.length > 0
        ? accountsList.map(({ hasPassword: _ignored, ...rest }) => ({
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
      loginUrl: loginUrl.trim() || undefined,
      checkinUrl: checkinUrl.trim() || undefined,
      authType,
      enabled,
      sessionScope: authType === 'linuxdo' || authType === 'github' ? 'shared' : sessionScope,
      partition: sitePartition.trim() || undefined,
      cfAutoWaitSeconds: parsedCfWait && parsedCfWait > 0 ? parsedCfWait : undefined,
      notes: notes.trim() || undefined,
      loginRule: {
        oauthButtonText: authType === 'linuxdo' || authType === 'github' ? oauthButtonText.trim() || undefined : undefined,
        oauthButtonSelector:
          authType === 'linuxdo' || authType === 'github' ? oauthButtonSelector.trim() || undefined : undefined,
        autoApproveOAuth: authType === 'linuxdo' || authType === 'github' ? autoApproveOAuth : undefined,
        username: authType === 'password' ? username.trim() || undefined : undefined,
        password: authType === 'password' && password ? password : undefined,
        usernameSelector: authType === 'password' ? usernameSelector.trim() || undefined : undefined,
        passwordSelector: authType === 'password' ? passwordSelector.trim() || undefined : undefined,
        submitSelector: authType === 'password' ? submitSelector.trim() || undefined : undefined,
        loggedInSelector: loggedInSelector.trim() || undefined,
        loginRedirectPatterns: splitKeywords(loginRedirectPatterns)
      },
      checkinRule: {
        mode: authType === 'manual' ? 'click' : mode,
        buttonText: mode === 'click' ? buttonText.trim() || undefined : undefined,
        buttonSelector: mode === 'click' ? buttonSelector.trim() || undefined : undefined,
        fetchUrl: mode === 'fetch' ? fetchUrl.trim() || undefined : undefined,
        fetchMethod: mode === 'fetch' ? fetchMethod : undefined,
        fetchHeaders: mode === 'fetch' ? parsedFetchHeaders : undefined,
        fetchBody: mode === 'fetch' ? fetchBody.trim() || undefined : undefined,
        extractNewApiUserHeader: mode === 'fetch' ? extractNewApiUserHeader : undefined,
        successKeywords: splitKeywords(successKeywords),
        alreadySignedKeywords: splitKeywords(alreadySignedKeywords),
        failureKeywords: splitKeywords(failureKeywords),
        settleDelayMs: parsedDelay && parsedDelay >= 0 ? parsedDelay : undefined
      },
      rules: hasRules
        ? {
            requireFreshLogin,
            rewardOnLogin,
            logoutUrl: logoutUrl.trim() || undefined,
            logoutButtonSelector: logoutButtonSelector.trim() || undefined,
            logoutButtonText: logoutButtonText.trim() || undefined,
            clearSiteCookiesOnLogout,
            directHttpEnabled,
            idempotentSkipToday
          }
        : undefined,
      verify: verifyEnabled
        ? {
            enabled: true,
            mode: verifyMode,
            method: verifyMode === 'fetch_json' ? verifyMethod : undefined,
            url: verifyMode === 'fetch_json' ? verifyUrl.trim() || undefined : undefined,
            jsonPath: verifyMode === 'fetch_json' ? verifyJsonPath.trim() || undefined : undefined,
            selector: verifyMode === 'dom_selector' ? verifySelector.trim() || undefined : undefined,
            unitDivisor: parsedDivisor && parsedDivisor > 0 ? parsedDivisor : undefined,
            unitLabel: verifyUnitLabel.trim() || undefined,
            extractNewApiUserHeader,
            requirePositiveDelta: verifyRequirePositive
          }
        : undefined,
      challenge:
        parsedCfWait || parsedHardSec || parsedIdleSec || deferToManualQueue
          ? {
              softTimeoutSeconds: parsedCfWait && parsedCfWait > 0 ? parsedCfWait : undefined,
              hardTimeoutSeconds: parsedHardSec && parsedHardSec > 0 ? parsedHardSec : undefined,
              idleTimeoutSeconds: parsedIdleSec && parsedIdleSec > 0 ? parsedIdleSec : undefined,
              deferToManualQueue
            }
          : undefined,
      accounts: cleanAccounts,
      steps: parsedSteps
    }

    setSaving(true)
    try {
      await onSave(payload)
      onClose()
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="drawer-dialog"
      aria-labelledby="drawer-heading"
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose()
      }}
    >
      <form className="drawer-panel" onSubmit={handleSubmit} data-testid="site-drawer">
        <div className="drawer-header">
          <h2 id="drawer-heading" className="drawer-title">
            {editingSite ? `编辑站点: ${editingSite.name}` : '添加签到站点'}
          </h2>
          <button type="button" className="btn-ghost" onClick={onClose} aria-label="关闭抽屉">
            <X size={18} strokeWidth={1.8} />
          </button>
        </div>

        <div className="drawer-body">
          {!editingSite && (
            <div className="field">
              <label className="field-label" htmlFor="preset-select">
                从常见预设快速填充
              </label>
              <select
                id="preset-select"
                className="select-input"
                value={presetId}
                onChange={(e) => handlePresetChange(e.target.value)}
              >
                <option value="">自定义空白配置</option>
                {SITE_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              {presetId && (
                <span className="field-hint">
                  {SITE_PRESETS.find((p) => p.id === presetId)?.summary}
                </span>
              )}
            </div>
          )}

          <div className="form-section">
            <h3 className="section-heading">基础信息</h3>

            <div className="field-row">
              <div className="field">
                <label className="field-label" htmlFor="site-name">
                  站点名称
                </label>
                <input
                  id="site-name"
                  className="text-input"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如: 公益中转站"
                  required
                  data-testid="input-site-name"
                />
              </div>

              <div className="field">
                <label className="field-label" htmlFor="auth-type">
                  认证模式
                </label>
                <select
                  id="auth-type"
                  className="select-input"
                  value={authType}
                  onChange={(e) => {
                    const nextType = e.target.value as AuthType
                    setAuthType(nextType)
                    const trimmedBtn = oauthButtonText.trim().toLowerCase()
                    if (
                      nextType === 'linuxdo' &&
                      (!trimmedBtn || trimmedBtn === 'github' || trimmedBtn.includes('github'))
                    ) {
                      setOauthButtonText('Linux')
                    } else if (
                      nextType === 'github' &&
                      (!trimmedBtn || trimmedBtn === 'linux' || trimmedBtn.includes('linux'))
                    ) {
                      setOauthButtonText('GitHub')
                    }
                  }}
                  data-testid="select-auth-type"
                >
                  <option value="linuxdo">依赖 Linux.do 登录</option>
                  <option value="github">依赖 GitHub 登录</option>
                  <option value="password">账号密码自动登录</option>
                  <option value="manual">纯手动签到（不自动登录）</option>
                </select>
                {authType === 'manual' && (
                  <span className="field-hint">
                    如需先由程序自动登录再手动签到，请选上方登录方式并在「触发方式」中选「自动登录后手动签到」。
                  </span>
                )}
              </div>
            </div>

            <div className="field">
              <label className="field-label" htmlFor="site-url">
                站点主地址
              </label>
              <input
                id="site-url"
                className="text-input"
                value={siteUrl}
                onChange={(e) => setSiteUrl(e.target.value)}
                placeholder="https://example.com"
                required
                data-testid="input-site-url"
              />
            </div>

            <div className="field-row">
              <div className="field">
                <label className="field-label" htmlFor="checkin-url">
                  签到页地址（可选）
                </label>
                <input
                  id="checkin-url"
                  className="text-input"
                  value={checkinUrl}
                  onChange={(e) => setCheckinUrl(e.target.value)}
                  placeholder="默认使用主地址"
                  data-testid="input-checkin-url"
                />
              </div>

              {authType !== 'manual' && (
                <div className="field">
                  <label className="field-label" htmlFor="login-url">
                    登录页地址（可选）
                  </label>
                  <input
                    id="login-url"
                    className="text-input"
                    value={loginUrl}
                    onChange={(e) => setLoginUrl(e.target.value)}
                    placeholder="https://example.com/login"
                    data-testid="input-login-url"
                  />
                </div>
              )}
            </div>
          </div>

          {(authType === 'linuxdo' || authType === 'github') && (
            <div className="form-section">
              <h3 className="section-heading">
                {authType === 'linuxdo' ? 'Linux.do 授权规则' : 'GitHub 授权规则'}
              </h3>
              <span className="field-hint">
                执行前会自动检测对应平台是否掉登；若已掉登将直接跳过并提示重新登录。
              </span>

              <div className="field-row">
                <div className="field">
                  <label className="field-label" htmlFor="oauth-btn-text">
                    OAuth 登录按钮文本
                  </label>
                  <input
                    id="oauth-btn-text"
                    className="text-input"
                    value={oauthButtonText}
                    onChange={(e) => setOauthButtonText(e.target.value)}
                    placeholder={authType === 'linuxdo' ? 'Linux' : 'GitHub'}
                  />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="oauth-btn-selector">
                    OAuth 按钮 CSS 选择器（可选）
                  </label>
                  <input
                    id="oauth-btn-selector"
                    className="text-input mono-input"
                    value={oauthButtonSelector}
                    onChange={(e) => setOauthButtonSelector(e.target.value)}
                    placeholder="优先于文本匹配"
                  />
                </div>
              </div>

              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={autoApproveOAuth}
                  onChange={(e) => setAutoApproveOAuth(e.target.checked)}
                />
                <span>遇到 OAuth 授权确认页时自动点击允许授权</span>
              </label>
            </div>
          )}

          {authType === 'password' && (
            <div className="form-section">
              <h3 className="section-heading">账号密码凭证</h3>
              <span className="field-hint">
                密码通过 Electron safeStorage 加密保存在本地，不依赖 Linux.do 或 GitHub 登录态。
              </span>

              <div className="field-row">
                <div className="field">
                  <label className="field-label" htmlFor="pwd-username">
                    登录账号 / 邮箱
                  </label>
                  <input
                    id="pwd-username"
                    className="text-input"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder={accountsList.length > 0 ? '已启用下方多账号配置，此处可留空' : 'user@example.com'}
                    data-testid="input-username"
                  />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="pwd-password">
                    登录密码
                  </label>
                  <input
                    id="pwd-password"
                    type="password"
                    className="text-input"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={editingSite?.loginRule.hasPassword ? '已加密保存，留空则不修改' : '请输入登录密码'}
                    data-testid="input-password"
                  />
                </div>
              </div>

              <div className="field-row">
                <div className="field">
                  <label className="field-label" htmlFor="sel-user">
                    账号输入框选择器（可选）
                  </label>
                  <input
                    id="sel-user"
                    className="text-input mono-input"
                    value={usernameSelector}
                    onChange={(e) => setUsernameSelector(e.target.value)}
                    placeholder='input[name="username"]'
                  />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="sel-pass">
                    密码输入框选择器（可选）
                  </label>
                  <input
                    id="sel-pass"
                    className="text-input mono-input"
                    value={passwordSelector}
                    onChange={(e) => setPasswordSelector(e.target.value)}
                    placeholder='input[type="password"]'
                  />
                </div>
              </div>

              <div className="field-row">
                <div className="field">
                  <label className="field-label" htmlFor="sel-submit">
                    提交按钮选择器（可选）
                  </label>
                  <input
                    id="sel-submit"
                    className="text-input mono-input"
                    value={submitSelector}
                    onChange={(e) => setSubmitSelector(e.target.value)}
                    placeholder='button[type="submit"]'
                  />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="session-scope">
                    Cookie 会话范围
                  </label>
                  <select
                    id="session-scope"
                    className="select-input"
                    value={sessionScope}
                    onChange={(e) => setSessionScope(e.target.value as SessionScope)}
                  >
                    <option value="shared">共享持久化会话</option>
                    <option value="isolated">独立隔离会话（同域多账号）</option>
                  </select>
                </div>
              </div>
            </div>
          )}

          {authType !== 'manual' && (
            <div className="form-section">
              <h3 className="section-heading">签到动作与判定</h3>

              <div className="field-row">
                <div className="field">
                  <label className="field-label" htmlFor="checkin-mode">
                    触发方式
                  </label>
                  <select
                    id="checkin-mode"
                    className="select-input"
                    value={mode}
                    onChange={(e) => setMode(e.target.value as CheckinActionMode)}
                    data-testid="select-checkin-mode"
                  >
                    <option value="click">点击页面签到按钮</option>
                    <option value="fetch">页面上下文调用接口 (fetch)</option>
                    <option value="visit">登录后访问页面即签到</option>
                    <option value="steps">自定义动作链 (Recipe DSL)</option>
                    <option value="manual">自动登录后手动签到</option>
                  </select>
                </div>

                <div className="field">
                  <label className="field-label" htmlFor="cf-wait">
                    Cloudflare 静默等待秒数（可选）
                  </label>
                  <input
                    id="cf-wait"
                    type="number"
                    min={2}
                    max={60}
                    className="text-input tabular"
                    value={cfAutoWaitSeconds}
                    onChange={(e) => setCfAutoWaitSeconds(e.target.value)}
                    placeholder="默认跟随全局设置"
                  />
                </div>
              </div>

              {mode === 'click' && (
                <div className="field-row">
                  <div className="field">
                    <label className="field-label" htmlFor="btn-text">
                      签到按钮文本
                    </label>
                    <input
                      id="btn-text"
                      className="text-input"
                      value={buttonText}
                      onChange={(e) => setButtonText(e.target.value)}
                      placeholder="签到"
                    />
                  </div>
                  <div className="field">
                    <label className="field-label" htmlFor="btn-selector">
                      签到按钮 CSS 选择器（可选）
                    </label>
                    <input
                      id="btn-selector"
                      className="text-input mono-input"
                      value={buttonSelector}
                      onChange={(e) => setButtonSelector(e.target.value)}
                      placeholder="#checkin-btn"
                    />
                  </div>
                </div>
              )}

              {mode === 'fetch' && (
                <>
                  <div className="field-row">
                    <div className="field">
                      <label className="field-label" htmlFor="fetch-url">
                        签到接口路径 / URL
                      </label>
                      <input
                        id="fetch-url"
                        className="text-input mono-input"
                        value={fetchUrl}
                        onChange={(e) => setFetchUrl(e.target.value)}
                        placeholder="/api/user/checkin"
                      />
                    </div>
                    <div className="field">
                      <label className="field-label" htmlFor="fetch-method">
                        请求方法
                      </label>
                      <select
                        id="fetch-method"
                        className="select-input"
                        value={fetchMethod}
                        onChange={(e) => setFetchMethod(e.target.value as 'GET' | 'POST')}
                      >
                        <option value="POST">POST</option>
                        <option value="GET">GET</option>
                      </select>
                    </div>
                  </div>
                  <div className="field">
                    <label className="field-label" htmlFor="fetch-headers">
                      自定义请求头 JSON（可选）
                    </label>
                    <textarea
                      id="fetch-headers"
                      className="textarea-input mono-input"
                      rows={2}
                      value={fetchHeadersJson}
                      onChange={(e) => setFetchHeadersJson(e.target.value)}
                      placeholder='{"X-Requested-With":"XMLHttpRequest"}'
                    />
                  </div>
                  <div className="field">
                    <label className="field-label" htmlFor="fetch-body">
                      请求体 JSON（可选）
                    </label>
                    <textarea
                      id="fetch-body"
                      className="textarea-input mono-input"
                      value={fetchBody}
                      onChange={(e) => setFetchBody(e.target.value)}
                      placeholder='{"action":"checkin"}'
                    />
                  </div>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={extractNewApiUserHeader}
                      onChange={(e) => setExtractNewApiUserHeader(e.target.checked)}
                    />
                    <span>自动从 localStorage 提取 New-Api-User 请求头</span>
                  </label>
                </>
              )}

              {mode === 'manual' && (
                <span className="field-hint">
                  程序会先按上方认证模式自动登录，单站执行完成后立即在内置浏览器打开目标页（批量执行时归入顶部手工待办队列），由你手动签到并自动识别关键词或手动标记已签。
                </span>
              )}

              {mode === 'steps' && (
                <div className="field">
                  <label className="field-label" htmlFor="steps-json">
                    Recipe 动作链 JSON (goto / logout / login / click / extract_text / fill / fetch / wait / assert_text)
                  </label>
                  <textarea
                    id="steps-json"
                    className="textarea-input mono-input"
                    rows={6}
                    value={stepsJson}
                    onChange={(e) => setStepsJson(e.target.value)}
                    placeholder='[{"type":"click","text":"签到"},{"type":"wait","ms":600},{"type":"extract_text","selector":".modal code","saveAs":"copied"},{"type":"fill","selector":".modal input","value":"{{copied}}"},{"type":"click","text":"确认"},{"type":"assert_text","keywords":["签到成功","已签到"]}]'
                  />
                </div>
              )}

              <div className="field-row">
                <div className="field">
                  <label className="field-label" htmlFor="logged-in-sel">
                    已登录校验选择器（可选）
                  </label>
                  <input
                    id="logged-in-sel"
                    className="text-input mono-input"
                    value={loggedInSelector}
                    onChange={(e) => setLoggedInSelector(e.target.value)}
                    placeholder="#current-user"
                  />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="settle-delay">
                    页面就绪额外等待 (ms)
                  </label>
                  <input
                    id="settle-delay"
                    type="number"
                    min={0}
                    max={5000}
                    className="text-input tabular"
                    value={settleDelayMs}
                    onChange={(e) => setSettleDelayMs(e.target.value)}
                  />
                </div>
              </div>

              <div className="field">
                <label className="field-label" htmlFor="login-patterns">
                  未登录跳转路径关键词（逗号分隔）
                </label>
                <input
                  id="login-patterns"
                  className="text-input mono-input"
                  value={loginRedirectPatterns}
                  onChange={(e) => setLoginRedirectPatterns(e.target.value)}
                  placeholder="/login, /signin"
                />
              </div>
            </div>
          )}

          <div className="form-section">
            <h3 className="section-heading">结果关键词识别</h3>
            <div className="field">
              <label className="field-label" htmlFor="kw-success">
                签到成功关键词（逗号分隔）
              </label>
              <input
                id="kw-success"
                className="text-input"
                value={successKeywords}
                onChange={(e) => setSuccessKeywords(e.target.value)}
                placeholder="签到成功, 获得, 已领取"
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="kw-already">
                今日已签关键词（逗号分隔）
              </label>
              <input
                id="kw-already"
                className="text-input"
                value={alreadySignedKeywords}
                onChange={(e) => setAlreadySignedKeywords(e.target.value)}
                placeholder="已签到, 今日已签"
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="kw-failure">
                签到失败关键词（逗号分隔，可选）
              </label>
              <input
                id="kw-failure"
                className="text-input"
                value={failureKeywords}
                onChange={(e) => setFailureKeywords(e.target.value)}
                placeholder="签到失败, 权限不足, 请先验证"
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="site-notes">
                备注（可选）
              </label>
              <input
                id="site-notes"
                className="text-input"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="记录特殊规则或注意事项"
              />
            </div>
          </div>

          {authType !== 'manual' && (
            <details className="advanced-disclosure">
              <summary className="advanced-summary">
                进阶闭环规则（退登重进、余额验账、多账号分区与三段式挑战）
              </summary>
              <div className="advanced-body">
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={requireFreshLogin}
                    onChange={(e) => setRequireFreshLogin(e.target.checked)}
                  />
                  <span>需退登重进 (requireFreshLogin)：强制退出旧会话后重新登录</span>
                </label>

                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={rewardOnLogin}
                    onChange={(e) => setRewardOnLogin(e.target.checked)}
                  />
                  <span>登录即发放 (rewardOnLogin)：重登完成后直接视为触发当日奖励</span>
                </label>

                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={directHttpEnabled}
                    onChange={(e) => setDirectHttpEnabled(e.target.checked)}
                  />
                  <span>无 CF 接口站优先 HTTP 直连（失败自动降级隐藏窗口）</span>
                </label>

                <div className="field-row">
                  <div className="field">
                    <label className="field-label" htmlFor="idempotent-override">
                      当日幂等跳过策略
                    </label>
                    <select
                      id="idempotent-override"
                      className="select-input"
                      value={idempotentOverride}
                      onChange={(e) => setIdempotentOverride(e.target.value as IdempotentOverride)}
                    >
                      <option value="default">跟随全局设置</option>
                      <option value="skip">当日已签自动跳过</option>
                      <option value="always_run">每次批量均强制重跑</option>
                    </select>
                  </div>
                  <div className="field">
                    <label className="field-label" htmlFor="site-partition">
                      自定义会话分区（可选）
                    </label>
                    <input
                      id="site-partition"
                      className="text-input mono-input"
                      value={sitePartition}
                      onChange={(e) => setSitePartition(e.target.value)}
                      placeholder="留空则按认证模式自动分配"
                    />
                  </div>
                </div>

                {requireFreshLogin && (
                  <>
                    <div className="field-row">
                      <div className="field">
                        <label className="field-label" htmlFor="logout-url">
                          退出地址（可选）
                        </label>
                        <input
                          id="logout-url"
                          className="text-input mono-input"
                          value={logoutUrl}
                          onChange={(e) => setLogoutUrl(e.target.value)}
                          placeholder="/api/user/logout"
                        />
                      </div>
                      <div className="field" style={{ justifyContent: 'flex-end' }}>
                        <label className="checkbox-row">
                          <input
                            type="checkbox"
                            checked={clearSiteCookiesOnLogout}
                            onChange={(e) => setClearSiteCookiesOnLogout(e.target.checked)}
                          />
                          <span>清理目标站 Cookie（保留 cf_clearance）</span>
                        </label>
                      </div>
                    </div>
                    <div className="field-row">
                      <div className="field">
                        <label className="field-label" htmlFor="logout-btn-text">
                          退出按钮文本（可选）
                        </label>
                        <input
                          id="logout-btn-text"
                          className="text-input"
                          value={logoutButtonText}
                          onChange={(e) => setLogoutButtonText(e.target.value)}
                          placeholder="退出登录 / Logout"
                        />
                      </div>
                      <div className="field">
                        <label className="field-label" htmlFor="logout-btn-selector">
                          退出按钮 CSS 选择器（可选）
                        </label>
                        <input
                          id="logout-btn-selector"
                          className="text-input mono-input"
                          value={logoutButtonSelector}
                          onChange={(e) => setLogoutButtonSelector(e.target.value)}
                          placeholder="#logout-btn"
                        />
                      </div>
                    </div>
                  </>
                )}

                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={verifyEnabled}
                    onChange={(e) => setVerifyEnabled(e.target.checked)}
                  />
                  <span>启用 balance-delta 余额差验账</span>
                </label>

                {verifyEnabled && (
                  <>
                    <div className="field-row">
                      <div className="field">
                        <label className="field-label" htmlFor="verify-mode">
                          验账方式
                        </label>
                        <select
                          id="verify-mode"
                          className="select-input"
                          value={verifyMode}
                          onChange={(e) => setVerifyMode(e.target.value as BalanceVerifyRule['mode'])}
                        >
                          <option value="fetch_json">页内接口 JSON 字段</option>
                          <option value="dom_selector">页面 DOM 元素数值</option>
                        </select>
                      </div>
                      <div className="field">
                        <label className="field-label" htmlFor="verify-unit">
                          单位标签（可选）
                        </label>
                        <input
                          id="verify-unit"
                          className="text-input"
                          value={verifyUnitLabel}
                          onChange={(e) => setVerifyUnitLabel(e.target.value)}
                          placeholder="USD / 积分"
                        />
                      </div>
                    </div>

                    {verifyMode === 'fetch_json' ? (
                      <>
                        <div className="field-row">
                          <div className="field">
                            <label className="field-label" htmlFor="verify-url">
                              余额查询接口
                            </label>
                            <input
                              id="verify-url"
                              className="text-input mono-input"
                              value={verifyUrl}
                              onChange={(e) => setVerifyUrl(e.target.value)}
                              placeholder="/api/user/self"
                            />
                          </div>
                          <div className="field">
                            <label className="field-label" htmlFor="verify-method">
                              查询方法
                            </label>
                            <select
                              id="verify-method"
                              className="select-input"
                              value={verifyMethod}
                              onChange={(e) => setVerifyMethod(e.target.value as 'GET' | 'POST')}
                            >
                              <option value="GET">GET</option>
                              <option value="POST">POST</option>
                            </select>
                          </div>
                        </div>
                        <div className="field">
                          <label className="field-label" htmlFor="verify-path">
                            JSON 字段路径
                          </label>
                          <input
                            id="verify-path"
                            className="text-input mono-input"
                            value={verifyJsonPath}
                            onChange={(e) => setVerifyJsonPath(e.target.value)}
                            placeholder="data.quota"
                          />
                        </div>
                      </>
                    ) : (
                      <div className="field">
                        <label className="field-label" htmlFor="verify-selector">
                          余额 DOM 选择器
                        </label>
                        <input
                          id="verify-selector"
                          className="text-input mono-input"
                          value={verifySelector}
                          onChange={(e) => setVerifySelector(e.target.value)}
                          placeholder=".user-balance"
                        />
                      </div>
                    )}

                    <div className="field-row">
                      <div className="field">
                        <label className="field-label" htmlFor="verify-divisor">
                          数值换算除数（可选）
                        </label>
                        <input
                          id="verify-divisor"
                          type="number"
                          className="text-input tabular"
                          value={verifyDivisor}
                          onChange={(e) => setVerifyDivisor(e.target.value)}
                          placeholder="如 New-API 填 500000"
                        />
                      </div>
                      <div className="field" style={{ justifyContent: 'flex-end' }}>
                        <label className="checkbox-row">
                          <input
                            type="checkbox"
                            checked={verifyRequirePositive}
                            onChange={(e) => setVerifyRequirePositive(e.target.checked)}
                          />
                          <span>余额未增长则判失败</span>
                        </label>
                      </div>
                    </div>
                  </>
                )}

                <div className="field-row">
                  <div className="field">
                    <label className="field-label" htmlFor="cf-hard">
                      CF Hard 硬超时秒数（可选）
                    </label>
                    <input
                      id="cf-hard"
                      type="number"
                      min={30}
                      max={600}
                      className="text-input tabular"
                      value={challengeHardSec}
                      onChange={(e) => setChallengeHardSec(e.target.value)}
                      placeholder="跟随全局"
                    />
                  </div>
                  <div className="field">
                    <label className="field-label" htmlFor="cf-idle">
                      CF Idle 空闲升级秒数（可选）
                    </label>
                    <input
                      id="cf-idle"
                      type="number"
                      min={5}
                      max={120}
                      className="text-input tabular"
                      value={challengeIdleSec}
                      onChange={(e) => setChallengeIdleSec(e.target.value)}
                      placeholder="跟随全局"
                    />
                  </div>
                </div>

                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={deferToManualQueue}
                    onChange={(e) => setDeferToManualQueue(e.target.checked)}
                  />
                  <span>遇 CF 人工确认先入手动队列（不阻塞其余站点）</span>
                </label>

                <div className="field">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span className="field-label">同站多账号分区 (accounts[])</span>
                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={() =>
                        setAccountsList((prev) => [
                          ...prev,
                          {
                            label: `账号 ${prev.length + 1}`,
                            authType,
                            partition: defaultAccountPartition(authType, prev.length),
                            enabled: true
                          }
                        ])
                      }
                      data-testid="btn-add-subaccount"
                    >
                      + 添加账号
                    </button>
                  </div>
                  {accountsList.length === 0 ? (
                    <span className="field-hint">
                      默认使用站点级单账号配置；如需同一站点串行跑多个独立分区账号（并自动复用 cf_clearance），可点击添加。
                    </span>
                  ) : (
                    <div className="accounts-card-list">
                      {accountsList.map((acct, idx) => (
                        <div key={acct.id ?? idx} className="account-card">
                          <div className="account-card-head">
                            <label className="checkbox-row">
                              <input
                                type="checkbox"
                                checked={acct.enabled}
                                onChange={(e) =>
                                  setAccountsList((prev) =>
                                    prev.map((a, i) => (i === idx ? { ...a, enabled: e.target.checked } : a))
                                  )
                                }
                              />
                              <span>启用</span>
                            </label>
                            <button
                              type="button"
                              className="btn-ghost btn-ghost-danger"
                              onClick={() =>
                                setAccountsList((prev) => prev.filter((_, i) => i !== idx))
                              }
                            >
                              移除
                            </button>
                          </div>

                          <div className="account-inline-row">
                            <input
                              className="text-input"
                              value={acct.label}
                              onChange={(e) =>
                                setAccountsList((prev) =>
                                  prev.map((a, i) => (i === idx ? { ...a, label: e.target.value } : a))
                                )
                              }
                              placeholder="账号名称"
                            />
                            <select
                              className="select-input"
                              value={acct.authType}
                              onChange={(e) => {
                                const nextAuth = e.target.value as AuthType
                                setAccountsList((prev) =>
                                  prev.map((a, i) => {
                                    if (i !== idx) return a
                                    const isAutoCustom = Boolean(a.partition?.startsWith('persist:sitesign-custom-'))
                                    const nextPartition =
                                      nextAuth === 'linuxdo' || nextAuth === 'github'
                                        ? isAutoCustom
                                          ? ''
                                          : a.partition
                                        : a.partition || defaultAccountPartition(nextAuth, i)
                                    return {
                                      ...a,
                                      authType: nextAuth,
                                      partition: nextPartition
                                    }
                                  })
                                )
                              }}
                            >
                              <option value="linuxdo">Linux.do</option>
                              <option value="github">GitHub</option>
                              <option value="password">账密</option>
                            </select>
                            <input
                              className="text-input mono-input"
                              value={acct.partition ?? ''}
                              onChange={(e) =>
                                setAccountsList((prev) =>
                                  prev.map((a, i) =>
                                    i === idx ? { ...a, partition: e.target.value } : a
                                  )
                                )
                              }
                              placeholder={
                                acct.authType === 'linuxdo' || acct.authType === 'github'
                                  ? '留空共享平台会话'
                                  : 'persist:sitesign-custom-1'
                              }
                            />
                          </div>

                          {acct.authType === 'password' && (
                            <div className="field-row">
                              <input
                                className="text-input"
                                value={acct.username ?? ''}
                                onChange={(e) =>
                                  setAccountsList((prev) =>
                                    prev.map((a, i) =>
                                      i === idx ? { ...a, username: e.target.value } : a
                                    )
                                  )
                                }
                                placeholder="子账号登录名 / 邮箱"
                              />
                              <input
                                type="password"
                                className="text-input"
                                value={acct.password ?? ''}
                                onChange={(e) =>
                                  setAccountsList((prev) =>
                                    prev.map((a, i) =>
                                      i === idx ? { ...a, password: e.target.value } : a
                                    )
                                  )
                                }
                                placeholder={acct.hasPassword ? '已保存，留空不修改' : '子账号密码'}
                              />
                            </div>
                          )}

                          {(acct.authType === 'linuxdo' || acct.authType === 'github') && (
                            <div className="field-row">
                              <input
                                className="text-input"
                                value={acct.oauthButtonText ?? ''}
                                onChange={(e) =>
                                  setAccountsList((prev) =>
                                    prev.map((a, i) =>
                                      i === idx ? { ...a, oauthButtonText: e.target.value } : a
                                    )
                                  )
                                }
                                placeholder={`OAuth 按钮文本（默认 ${acct.authType === 'linuxdo' ? 'Linux' : 'GitHub'}）`}
                              />
                              <input
                                className="text-input mono-input"
                                value={acct.oauthButtonSelector ?? ''}
                                onChange={(e) =>
                                  setAccountsList((prev) =>
                                    prev.map((a, i) =>
                                      i === idx ? { ...a, oauthButtonSelector: e.target.value } : a
                                    )
                                  )
                                }
                                placeholder="OAuth 按钮选择器（可选）"
                              />
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </details>
          )}

          {formError && (
            <div className="action-banner danger" role="alert">
              <span>{formError}</span>
            </div>
          )}
        </div>

        <div className="drawer-footer">
          <button type="button" className="btn-secondary" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="btn-primary" disabled={saving} data-testid="btn-save-site">
            {saving ? '保存中...' : '保存站点'}
          </button>
        </div>
      </form>
    </dialog>
  )
}
