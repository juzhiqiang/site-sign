import { buildPreLoginStepFromPicked } from '../../shared/selector-utils'
import type {
  PickedElementResult,
  PreLoginStep,
  RecipeStep,
  SiteConfig,
  SiteUpsertInput
} from '../../shared/types'
export type PickedApplyTarget =
  | 'checkin_button'
  | 'oauth_button'
  | 'logged_in_selector'
  | 'balance_selector'
  | 'append_step'
  | 'append_pre_login_step'

export function buildSiteUpsertPayload(site: SiteConfig): SiteUpsertInput {
  return {
    id: site.id,
    name: site.name,
    siteUrl: site.siteUrl,
    loginUrl: site.loginUrl,
    checkinUrl: site.checkinUrl,
    authType: site.authType,
    enabled: site.enabled,
    autoCheckin: site.autoCheckin,
    sessionScope: site.sessionScope,
    partition: site.partition,
    cfAutoWaitSeconds: site.cfAutoWaitSeconds,
    notes: site.notes,
    template: site.template,
    loginRule: {
      oauthButtonSelector: site.loginRule.oauthButtonSelector,
      oauthButtonText: site.loginRule.oauthButtonText,
      autoApproveOAuth: site.loginRule.autoApproveOAuth,
      username: site.loginRule.username,
      usernameSelector: site.loginRule.usernameSelector,
      passwordSelector: site.loginRule.passwordSelector,
      submitSelector: site.loginRule.submitSelector,
      loggedInSelector: site.loginRule.loggedInSelector,
      loginRedirectPatterns: site.loginRule.loginRedirectPatterns,
      preLoginSteps: site.loginRule.preLoginSteps
        ? site.loginRule.preLoginSteps.map((st) => ({ ...st }))
        : undefined
    },
    checkinRule: { ...site.checkinRule },
    accounts: site.accounts?.map((a) => ({
      id: a.id,
      label: a.label,
      authType: a.authType,
      partition: a.partition,
      enabled: a.enabled,
      username: a.username,
      oauthButtonSelector: a.oauthButtonSelector,
      oauthButtonText: a.oauthButtonText
    })),
    rules: site.rules ? { ...site.rules } : undefined,
    verify: site.verify ? { ...site.verify } : undefined,
    challenge: site.challenge ? { ...site.challenge } : undefined,
    steps: site.steps ? site.steps.map((st) => ({ ...st })) : undefined
  }
}

export function applyPickedElementToSite(
  site: SiteConfig,
  target: Exclude<PickedApplyTarget, 'balance_selector'>,
  picked: PickedElementResult
): SiteUpsertInput {
  const basePayload = buildSiteUpsertPayload(site)
  const shortText = picked.text.trim().length <= 24 ? picked.text.trim() : ''
  if (target === 'checkin_button') {
    // The picked button is only read by click mode; switch the mode so the action takes effect.
    basePayload.checkinRule.mode = 'click'
    basePayload.checkinRule.buttonSelector = picked.selector
    if (shortText) {
      basePayload.checkinRule.buttonText = shortText
    }
  } else if (target === 'oauth_button') {
    basePayload.loginRule.oauthButtonSelector = picked.selector
    if (shortText) {
      basePayload.loginRule.oauthButtonText = shortText
    }
  } else if (target === 'logged_in_selector') {
    basePayload.loginRule.loggedInSelector = picked.selector
  } else if (target === 'append_step' && site.checkinRule.mode !== 'manual') {
    basePayload.checkinRule.mode = 'steps'
    basePayload.steps = [...(basePayload.steps ?? []), picked.suggestedStep]
  } else if (target === 'append_pre_login_step') {
    basePayload.loginRule.preLoginSteps = [
      ...(basePayload.loginRule.preLoginSteps ?? []),
      buildPreLoginStepFromPicked(picked)
    ]
  }
  return basePayload
}

export function appendRecordedStepsToSite(
  site: SiteConfig,
  target: 'steps' | 'preLoginSteps',
  recorded: RecipeStep[]
): SiteUpsertInput | null {
  if (recorded.length === 0) return null
  const basePayload = buildSiteUpsertPayload(site)
  if (target === 'steps') {
    if (site.checkinRule.mode === 'manual') return null
    basePayload.checkinRule.mode = 'steps'
    basePayload.steps = [...(basePayload.steps ?? []), ...recorded]
    return basePayload
  }
  const converted: PreLoginStep[] = []
  for (const st of recorded) {
    if (st.type === 'click') {
      converted.push({ ...st })
    } else if (st.type === 'fill') {
      converted.push({ type: 'fill', selector: st.selector, value: st.value })
    } else if (st.type === 'wait') {
      converted.push({ type: 'wait', ms: st.ms })
    }
  }
  if (converted.length === 0) return null
  basePayload.loginRule.preLoginSteps = [
    ...(basePayload.loginRule.preLoginSteps ?? []),
    ...converted
  ]
  return basePayload
}

export function buildStageTrialPayload(params: {
  site: SiteConfig
  steps: RecipeStep[]
  successKeywords: string[]
  alreadySignedKeywords: string[]
  balanceSelector?: string
  balanceUnitLabel?: string
  checkinUrl?: string
  accountId?: string
}): SiteUpsertInput {
  const input = buildSiteUpsertPayload(params.site)
  input.steps = params.steps
  input.trialRequest = params.accountId
    ? { action: 'stage', accountId: params.accountId }
    : { action: 'stage' }
  if (params.checkinUrl !== undefined) {
    input.checkinUrl = params.checkinUrl
  }
  input.checkinRule.successKeywords = params.successKeywords
  input.checkinRule.alreadySignedKeywords = params.alreadySignedKeywords
  const cleanSelector = params.balanceSelector?.trim()
  if (cleanSelector) {
    input.verify = {
      enabled: true,
      mode: 'dom_selector',
      selector: cleanSelector,
      unitLabel: params.balanceUnitLabel?.trim() || params.site.verify?.unitLabel,
      requirePositiveDelta: false
    }
  } else if (input.verify?.mode === 'dom_selector') {
    input.verify = undefined
  }
  return input
}

export function restorePreviousRule(site: SiteConfig): SiteUpsertInput {
  const previous = site.previousRule
  if (!previous) throw new Error('未找到已确认的旧规则')
  return {
    ...buildSiteUpsertPayload(site),
    checkinRule: previous.checkinRule,
    checkinUrl: previous.checkinUrl,
    steps: previous.steps,
    verify: previous.verify
  }
}
