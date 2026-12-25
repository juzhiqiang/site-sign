import { validStoredWorkflows } from '../../shared/workflows'
import { isResourceProfile } from '../../shared/resources'
import { parseBackup } from '../../shared/backup-utils'
import { isHttpOrHttpsUrl } from '../../shared/site-utils'
import { sanitizeTemplateSource } from '../../shared/template-utils'
import {
  DEFAULT_SETTINGS,
  type AppSettings,
  type PromptItem,
  type SiteConfig,
  type SiteTemplateSource
} from '../../shared/types'
import { isRecord } from '../../shared/validation-utils'

export interface MigrationCheckpoint {
  sites: SiteConfig[]
  prompts?: PromptItem[]
  settings: AppSettings
  pending?: boolean
}

const isText = (value: unknown): boolean => typeof value === 'string'
const isNumber = (value: unknown): boolean => typeof value === 'number' && Number.isFinite(value)
const isBoolean = (value: unknown): boolean => typeof value === 'boolean'
const isTextList = (value: unknown): boolean => Array.isArray(value) && value.every(isText)
const optional = (
  record: Record<string, unknown>,
  key: string,
  validate: (value: unknown) => boolean
): boolean => record[key] === undefined || validate(record[key])
const textFields = (record: Record<string, unknown>, keys: string[]): boolean =>
  keys.every((key) => isText(record[key]))
const optionalTexts = (record: Record<string, unknown>, keys: string[]): boolean =>
  keys.every((key) => optional(record, key, isText))
const recordValues = (value: unknown, validate: (entry: unknown) => boolean): boolean =>
  isRecord(value) && Object.values(value).every(validate)
const authTypes = new Set(['linuxdo', 'github', 'password', 'manual', 'session'])
const runStatuses = new Set([
  'idle',
  'checking_auth',
  'auth_required',
  'navigating',
  'cf_waiting',
  'cf_manual_required',
  'need_manual',
  'logging_in',
  'checking_in',
  'manual_opened',
  'success',
  'already_signed',
  'failed',
  'unverified',
  'interrupted',
  'cancelled'
])

function isSafeBaselineField(key: string, value: unknown): boolean {
  if (
    [
      'cfAutoWaitSeconds',
      'settleDelayMs',
      'unitDivisor',
      'softTimeoutSeconds',
      'hardTimeoutSeconds',
      'idleTimeoutSeconds',
      'ms'
    ].includes(key)
  )
    return isNumber(value)
  if (
    [
      'autoApproveOAuth',
      'extractNewApiUserHeader',
      'requireFreshLogin',
      'rewardOnLogin',
      'clearSiteCookiesOnLogout',
      'directHttpEnabled',
      'idempotentSkipToday',
      'enabled',
      'requirePositiveDelta',
      'deferToManualQueue',
      'waitCf',
      'optional',
      'copyToClipboard'
    ].includes(key)
  )
    return isBoolean(value)
  if (
    [
      'loginRedirectPatterns',
      'successKeywords',
      'alreadySignedKeywords',
      'failureKeywords',
      'alternatives',
      'keywords'
    ].includes(key)
  )
    return isTextList(value)
  if (key === 'responseAssertion')
    return (
      isRecord(value) &&
      isText(value.jsonPath) &&
      (value.equals === null ||
        isText(value.equals) ||
        isNumber(value.equals) ||
        isBoolean(value.equals))
    )
  return isText(value)
}

function isSafeTemplateBaseline(baseline: Record<string, unknown>): boolean {
  return (
    optional(baseline, 'cfAutoWaitSeconds', isNumber) &&
    ['loginRule', 'checkinRule', 'rules', 'verify', 'challenge'].every((key) =>
      optional(
        baseline,
        key,
        (group) =>
          isRecord(group) &&
          Object.entries(group).every(([field, value]) => isSafeBaselineField(field, value))
      )
    ) &&
    optional(
      baseline,
      'steps',
      (steps) =>
        Array.isArray(steps) &&
        steps.every(
          (step) =>
            isRecord(step) &&
            Object.entries(step).every(([key, value]) => isSafeBaselineField(key, value))
        )
    )
  )
}

function isTemplateSource(value: unknown): boolean {
  if (!(
    isRecord(value) &&
    typeof value.presetId === 'string' &&
    Boolean(value.presetId.trim()) &&
    isNumber(value.version) &&
    Number.isInteger(value.version) &&
    (value.version as number) >= 1 &&
    isRecord(value.baseline) &&
    ['loginRule', 'checkinRule', 'rules', 'verify', 'challenge'].every((key) =>
      optional(value.baseline as Record<string, unknown>, key, isRecord)
    ) &&
    optional(
      value.baseline,
      'steps',
      (steps) => Array.isArray(steps) && steps.every((step) => isRecord(step) && isText(step.type))
    )
  ))
    return false
  // The shared allowlist strips secrets, but must not clone object-valued selectors or assertions.
  return isSafeTemplateBaseline(
    sanitizeTemplateSource(value as unknown as SiteTemplateSource).baseline
  )
}

export function safeTemplateSource(source: SiteTemplateSource): SiteTemplateSource {
  if (!isTemplateSource(source)) throw new Error('模板来源元信息无效')
  const safe = sanitizeTemplateSource(source)
  // Empty legacy groups carry no secrets and preserve portable baseline round trips.
  for (const key of ['loginRule', 'checkinRule', 'rules', 'verify', 'challenge']) {
    if (isRecord(source.baseline[key]) && safe.baseline[key] === undefined) safe.baseline[key] = {}
  }
  return safe
}

export function parseRepositoryBackup(jsonText: string): ReturnType<typeof parseBackup> {
  const parsed = parseBackup(jsonText)
  for (const site of parsed.sites) {
    if (site.template !== undefined) site.template = safeTemplateSource(site.template)
  }
  return parsed
}

function isStoredAccount(value: unknown): boolean {
  return (
    isRecord(value) &&
    optional(value, 'resource', isResourceProfile) &&
    textFields(value, ['id', 'label', 'authType']) &&
    authTypes.has(value.authType as string) &&
    isBoolean(value.enabled) &&
    optionalTexts(value, [
      'partition',
      'username',
      'encryptedPassword',
      'oauthButtonSelector',
      'oauthButtonText'
    ])
  )
}

function isStoredQuery(query: unknown): boolean {
  return (
    isRecord(query) &&
    textFields(query, ['url', 'jsonPath']) &&
    (isBoolean(query.equals) || isText(query.equals) || isNumber(query.equals))
  )
}
function isStoredTrial(trial: unknown): boolean {
  return (
    isRecord(trial) &&
    isText(trial.date) &&
    optional(trial, 'accountId', isText) &&
    ['pending', 'attempted', 'verified'].includes(String(trial.state)) &&
    Array.isArray(trial.steps) &&
    trial.steps.length > 0 &&
    trial.steps.every(
      (step) =>
        isRecord(step) &&
        step.type === 'click' &&
        optionalTexts(step, ['selector', 'text', 'signedSelector']) &&
        (isText(step.selector) || isText(step.text)) &&
        optional(step, 'alternatives', isTextList)
    )
  )
}
function isAttemptState(value: Record<string, unknown>) {
  return (
    ['submitted', 'businessRejected', 'identityRetried', 'scheduledOrigin'].every((key) =>
      optional(value, key, isBoolean)
    ) &&
    optional(
      value,
      'nextRetryAt',
      (v) => typeof v === 'string' && Number.isFinite(Date.parse(v))
    ) &&
    optional(
      value,
      'retryCount',
      (v) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
    ) &&
    optional(value, 'recoveryReason', (v) =>
      ['network', 'timeout', 'identity', 'rule', 'manual', 'uncertain'].includes(String(v))
    )
  )
}

function isStoredSite(value: unknown): boolean {
  if (
    !isRecord(value) ||
    !textFields(value, ['id', 'name', 'siteUrl', 'authType', 'createdAt', 'updatedAt']) ||
    !authTypes.has(value.authType as string) ||
    !isBoolean(value.enabled) ||
    !isHttpOrHttpsUrl(value.siteUrl as string) ||
    !isRecord(value.loginRule) ||
    !isRecord(value.checkinRule)
  )
    return false
  return (
    optional(value, 'resource', isResourceProfile) &&
    optional(value, 'workflows', (w) => validStoredWorkflows(w, value.siteUrl as string)) &&
    optional(value, 'trial', isStoredTrial) &&
    optional(value.checkinRule, 'statusQuery', isStoredQuery) &&
    optional(
      value,
      'previousRule',
      (prior) =>
        isRecord(prior) &&
        isRecord(prior.checkinRule) &&
        isText(prior.checkinRule.mode) &&
        optional(prior.checkinRule, 'statusQuery', isStoredQuery) &&
        optional(prior, 'checkinUrl', (url) => typeof url === 'string' && isHttpOrHttpsUrl(url)) &&
        optional(
          prior,
          'steps',
          (steps) => Array.isArray(steps) && steps.every((s) => isRecord(s) && isText(s.type))
        ) &&
        optional(prior, 'verify', isRecord)
    ) &&
    optional(value, 'autoCheckin', isBoolean) &&
    optionalTexts(value, ['partition', 'sessionScope', 'notes']) &&
    ['loginUrl', 'checkinUrl'].every((key) =>
      optional(value, key, (url) => typeof url === 'string' && (!url || isHttpOrHttpsUrl(url)))
    ) &&
    optional(value, 'cfAutoWaitSeconds', isNumber) &&
    optionalTexts(value.loginRule, [
      'encryptedPassword',
      'username',
      'oauthButtonSelector',
      'oauthButtonText',
      'usernameSelector',
      'passwordSelector',
      'submitSelector',
      'loggedInSelector'
    ]) &&
    optional(value.loginRule, 'loginRedirectPatterns', isTextList) &&
    optional(
      value.loginRule,
      'preLoginSteps',
      (steps) => Array.isArray(steps) && steps.every((step) => isRecord(step) && isText(step.type))
    ) &&
    ['click', 'visit', 'fetch', 'steps', 'manual'].includes(String(value.checkinRule.mode)) &&
    ['successKeywords', 'alreadySignedKeywords', 'failureKeywords'].every((key) =>
      optional(value.checkinRule as Record<string, unknown>, key, isTextList)
    ) &&
    optionalTexts(value.checkinRule, [
      'buttonSelector',
      'buttonText',
      'fetchUrl',
      'fetchMethod',
      'fetchBody'
    ]) &&
    optional(value.checkinRule, 'fetchHeaders', (headers) => recordValues(headers, isText)) &&
    optional(
      value,
      'accounts',
      (accounts) =>
        Array.isArray(accounts) &&
        accounts.every(
          (a) =>
            isStoredAccount(a) &&
            optional(a, 'workflows', (w) => validStoredWorkflows(w, value.siteUrl as string))
        )
    ) &&
    ['rules', 'verify', 'challenge'].every((key) => optional(value, key, isRecord)) &&
    optional(
      value,
      'steps',
      (steps) => Array.isArray(steps) && steps.every((step) => isRecord(step) && isText(step.type))
    ) &&
    optional(value, 'template', isTemplateSource)
  )
}

export const isStoredSites = (value: unknown): boolean =>
  Array.isArray(value) && value.every(isStoredSite)

export function isStoredSettings(value: unknown): boolean {
  if (!isRecord(value)) return false
  // Existing settings are checked for shape, not the newer IPC bounds or unknown-key policy.
  return Object.entries(DEFAULT_SETTINGS).every(([key, initial]) =>
    optional(
      value,
      key,
      Array.isArray(initial) ? isTextList : typeof initial === 'number' ? isNumber : isBoolean
    )
  )
}

function isDailyEntry(value: unknown): boolean {
  return (
    isRecord(value) &&
    isAttemptState(value) &&
    textFields(value, ['siteId', 'date', 'status', 'message', 'updatedAt']) &&
    runStatuses.has(value.status as string) &&
    optionalTexts(value, ['accountId', 'accountLabel', 'verification']) &&
    optional(value, 'durationMs', isNumber) &&
    optional(value, 'skippedIdempotent', isBoolean) &&
    optional(
      value,
      'balance',
      (balance) =>
        isRecord(balance) &&
        ['before', 'after', 'delta'].every((key) => optional(balance, key, isNumber)) &&
        optional(balance, 'unit', isText)
    )
  )
}

function isLearnedFastPath(value: unknown): boolean {
  return (
    isRecord(value) &&
    textFields(value, ['url', 'method', 'learnedAt']) &&
    (value.method === 'GET' || value.method === 'POST') &&
    isHttpOrHttpsUrl(value.url as string) &&
    optional(value, 'headers', (h) => recordValues(h, isText)) &&
    optional(value, 'body', isText) &&
    optional(value, 'extractNewApiUserHeader', isBoolean)
  )
}

export function isDailyStore(value: unknown): boolean {
  return (
    isRecord(value) &&
    optional(value, 'byDate', (dates) =>
      recordValues(dates, (entries) => recordValues(entries, isDailyEntry))
    ) &&
    optional(value, 'lastScheduledKeys', isTextList) &&
    optional(value, 'newApiUserIds', (ids) => recordValues(ids, isText)) &&
    optional(value, 'learnedFastPaths', (paths) => recordValues(paths, isLearnedFastPath))
  )
}

export function isStoredRuns(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.every(
      (run) =>
        isRecord(run) &&
        textFields(run, ['id', 'trigger', 'date', 'startedAt']) &&
        optional(run, 'autoTargets', isTextList) &&
        optional(run, 'finishedAt', isText) &&
        Array.isArray(run.results) &&
        run.results.every(
          (result) =>
            isRecord(result) &&
            textFields(result, [
              'siteId',
              'siteName',
              'authType',
              'status',
              'message',
              'startedAt',
              'finishedAt'
            ]) &&
            isAttemptState(result) &&
            runStatuses.has(result.status as string) &&
            isNumber(result.durationMs) &&
            optional(result, 'skippedIdempotent', isBoolean) &&
            optionalTexts(result, ['accountId', 'accountLabel']) &&
            Array.isArray(result.logs) &&
            result.logs.every(
              (log) => isRecord(log) && textFields(log, ['timestamp', 'level', 'phase', 'message'])
            )
        )
    )
  )
}

export function isRecoveryState(value: unknown): boolean {
  return (
    value === null ||
    (isRecord(value) &&
      textFields(value, ['runId', 'trigger', 'date', 'startedAt']) &&
      Array.isArray(value.targets) &&
      value.targets.every(
        (target) =>
          isRecord(target) &&
          isText(target.siteId) &&
          optionalTexts(target, ['accountId']) &&
          optional(target, 'phase', (phase) => phase === 'pending' || phase === 'started') &&
          optional(target, 'balanceBefore', isNumber)
      ) &&
      isTextList(value.completedKeys) &&
      Array.isArray(value.manualQueue) &&
      value.manualQueue.every(
        (item) =>
          isRecord(item) &&
          textFields(item, ['siteId', 'siteName', 'partition', 'url', 'reason', 'queuedAt']) &&
          optionalTexts(item, ['accountId', 'accountLabel', 'stage'])
      ))
  )
}

function isStoredPrompt(value: unknown): boolean {
  return (
    isRecord(value) &&
    textFields(value, ['id', 'title', 'content', 'createdAt', 'updatedAt']) &&
    optional(value, 'tags', isTextList) &&
    optional(value, 'pinned', isBoolean) &&
    optionalTexts(value, ['siteId'])
  )
}

export const isStoredPrompts = (value: unknown): boolean =>
  Array.isArray(value) && value.every(isStoredPrompt)

export function isMigrationCheckpoint(value: unknown): boolean {
  return (
    isRecord(value) &&
    isStoredSites(value.sites) &&
    optional(value, 'prompts', isStoredPrompts) &&
    isStoredSettings(value.settings) &&
    optional(value, 'pending', isBoolean)
  )
}
