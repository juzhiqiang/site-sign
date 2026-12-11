import type { RecipeStep, SitePreset, SiteTemplateSource, SiteUpsertInput } from './types'

// An allowlist prevents credentials, request headers/bodies and account identity from
// entering a persisted baseline or being overwritten by a template update.
const RULE_FIELDS = {
  loginRule: [
    'oauthButtonSelector',
    'oauthButtonText',
    'autoApproveOAuth',
    'usernameSelector',
    'passwordSelector',
    'submitSelector',
    'loggedInSelector',
    'loginRedirectPatterns'
  ],
  checkinRule: [
    'mode',
    'buttonSelector',
    'buttonText',
    'fetchUrl',
    'fetchMethod',
    'responseAssertion',
    'extractNewApiUserHeader',
    'successKeywords',
    'alreadySignedKeywords',
    'failureKeywords',
    'settleDelayMs'
  ],
  rules: [
    'requireFreshLogin',
    'rewardOnLogin',
    'logoutUrl',
    'logoutButtonSelector',
    'logoutButtonText',
    'clearSiteCookiesOnLogout',
    'directHttpEnabled',
    'idempotentSkipToday'
  ],
  verify: [
    'enabled',
    'mode',
    'url',
    'method',
    'jsonPath',
    'selector',
    'unitDivisor',
    'unitLabel',
    'extractNewApiUserHeader',
    'requirePositiveDelta'
  ],
  challenge: [
    'softTimeoutSeconds',
    'hardTimeoutSeconds',
    'idleTimeoutSeconds',
    'deferToManualQueue'
  ]
} as const

type RuleInput = Pick<SiteUpsertInput, keyof typeof RULE_FIELDS | 'cfAutoWaitSeconds' | 'steps'>

const STEP_FIELDS: Record<string, string[]> = {
  goto: ['url', 'waitCf'],
  wait: ['ms'],
  click: ['selector', 'text', 'optional'],
  extract_text: ['selector', 'saveAs', 'regex', 'copyToClipboard'],
  fetch: ['url', 'method', 'extractNewApiUserHeader'],
  logout: [],
  login: [],
  assert_text: ['keywords']
}

function safeSteps(steps?: RecipeStep[]): RecipeStep[] | undefined {
  if (!steps) return undefined
  const safe: RecipeStep[] = []
  for (const step of steps) {
    if (
      !Object.hasOwn(STEP_FIELDS, step.type) ||
      (step.type === 'fetch' && (step.headers !== undefined || step.body !== undefined))
    )
      return undefined
    const entry: Record<string, unknown> = { type: step.type }
    for (const key of STEP_FIELDS[step.type]) {
      const value = (step as unknown as Record<string, unknown>)[key]
      if (value !== undefined) entry[key] = clone(value)
    }
    safe.push(entry as RecipeStep)
  }
  return safe
}

function clone<T>(value: T): T {
  return structuredClone(value)
}

export function getTemplateBaseline(input: RuleInput): Record<string, unknown> {
  const baseline: Record<string, unknown> = {}
  if (input.cfAutoWaitSeconds !== undefined) baseline.cfAutoWaitSeconds = input.cfAutoWaitSeconds
  const recipe = safeSteps(input.steps)
  if (recipe) baseline.steps = recipe
  for (const [group, fields] of Object.entries(RULE_FIELDS)) {
    const rules = input[group as keyof typeof RULE_FIELDS] as Record<string, unknown> | undefined
    const safe: Record<string, unknown> = {}
    for (const field of fields) {
      if (rules && Object.hasOwn(rules, field) && rules[field] !== undefined) {
        // Assertion pairs are atomic; merging jsonPath and equals independently could
        // create a new assertion that neither the user nor the template requested.
        safe[field] =
          field === 'responseAssertion'
            ? {
                jsonPath: input.checkinRule.responseAssertion?.jsonPath,
                equals: input.checkinRule.responseAssertion?.equals
              }
            : clone(rules[field])
      }
    }
    if (Object.keys(safe).length) baseline[group] = safe
  }
  return baseline
}

export function createTemplateSource(preset: SitePreset): SiteTemplateSource {
  return {
    presetId: preset.id,
    version: preset.version ?? 1,
    baseline: getTemplateBaseline(preset.template)
  }
}

export function sanitizeTemplateSource(source: SiteTemplateSource): SiteTemplateSource {
  return {
    presetId: source.presetId,
    version: source.version,
    baseline: getTemplateBaseline(source.baseline as RuleInput)
  }
}

// The form supplies these defaults without user edits. Treat an absent old field
// and its displayed default alike, but preserve a deletion of an explicit value.
const FORM_DEFAULTS: Record<string, unknown> = {
  'loginRule.autoApproveOAuth': true,
  'checkinRule.buttonText': '签到',
  'checkinRule.fetchMethod': 'POST',
  'checkinRule.failureKeywords': [],
  'checkinRule.extractNewApiUserHeader': false,
  'checkinRule.settleDelayMs': 1000,
  'rules.requireFreshLogin': false,
  'rules.rewardOnLogin': false,
  'rules.directHttpEnabled': false,
  'rules.clearSiteCookiesOnLogout': true,
  'verify.requirePositiveDelta': false,
  'verify.extractNewApiUserHeader': false,
  'challenge.deferToManualQueue': false
}

export interface TemplateChange {
  path: string
  baseline: unknown
  current: unknown
  incoming: unknown
  applied: boolean
}

function equal(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((v, i) => equal(v, b[i]))
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const left = a as Record<string, unknown>
    const right = b as Record<string, unknown>
    const keys = Object.keys(left)
    return (
      keys.length === Object.keys(right).length &&
      keys.every((k) => Object.hasOwn(right, k) && equal(left[k], right[k]))
    )
  }
  return false
}

export function mergeTemplateUpdate(
  current: SiteUpsertInput,
  preset: SitePreset
): {
  merged: SiteUpsertInput
  changes: TemplateChange[]
} {
  if (!current.template || current.template.presetId !== preset.id) {
    throw new Error('来源模板不匹配，无法检查更新')
  }
  // Re-sanitize imported/legacy baselines instead of trusting arbitrary stored keys.
  const old = getTemplateBaseline(current.template.baseline as RuleInput)
  const incoming = createTemplateSource(preset)
  const now = getTemplateBaseline(current)
  const merged = clone(current)
  const changes: TemplateChange[] = []
  const target = merged as unknown as Record<string, unknown>
  const fields: Array<[string, readonly string[]]> = [
    ['', ['cfAutoWaitSeconds']],
    ...Object.entries(RULE_FIELDS)
  ]
  for (const [group, keys] of fields) {
    const before = (group ? old[group] : old) as Record<string, unknown> | undefined
    const after = (group ? incoming.baseline[group] : incoming.baseline) as
      Record<string, unknown> | undefined
    const present = (group ? now[group] : now) as Record<string, unknown> | undefined
    for (const key of keys) {
      if (equal(before?.[key], after?.[key])) continue
      const path = group ? `${group}.${key}` : key
      const applied =
        equal(present?.[key], before?.[key]) ||
        (before?.[key] === undefined &&
          Object.hasOwn(FORM_DEFAULTS, path) &&
          equal(present?.[key], FORM_DEFAULTS[path]))
      changes.push({
        path,
        baseline: before?.[key],
        current: present?.[key],
        incoming: after?.[key],
        applied
      })
      if (!applied) continue
      const record = group ? ((target[group] ??= {}) as Record<string, unknown>) : target
      if (after?.[key] === undefined) delete record[key]
      else record[key] = clone(after[key])
    }
  }
  if (!equal(old.steps, incoming.baseline.steps)) {
    const sensitiveIncoming =
      preset.template.steps !== undefined && incoming.baseline.steps === undefined
    const sensitiveCurrent = current.steps !== undefined && now.steps === undefined
    const applied = !sensitiveIncoming && !sensitiveCurrent && equal(now.steps, old.steps)
    changes.push({
      path: 'steps',
      baseline: old.steps,
      current: sensitiveCurrent ? '包含敏感填写或请求，保留现有动作链' : now.steps,
      incoming: sensitiveIncoming ? '包含敏感填写或请求，保留现有动作链' : incoming.baseline.steps,
      applied
    })
    if (applied) merged.steps = clone(incoming.baseline.steps as RecipeStep[] | undefined)
  }
  merged.template = incoming
  return { merged, changes }
}
