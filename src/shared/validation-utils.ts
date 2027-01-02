import { readOnlyUrl } from './readonly-query'
import { isHttpOrHttpsUrl } from './site-utils'
import { isValidScheduleTime } from './date'
import {
  DEFAULT_SETTINGS,
  type AppSettings,
  type PromptUpsertInput,
  type SiteUpsertInput
} from './types'

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}
const authTypes = ['linuxdo', 'github', 'password', 'manual', 'session']
function text(value: unknown, name: string, required = false): void {
  if (value === undefined && !required) return
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > 100_000)
    throw new Error(name + '必须为有效文本')
}
function reference(value: unknown, name: string): void {
  if (value === undefined || value === '') return
  text(value, name)
  const url = value as string
  if (/^[a-z][a-z\d+.-]*:/i.test(url) && !isHttpOrHttpsUrl(url))
    throw new Error(name + '只允许 http/https')
}
function booleanFields(record: Record<string, unknown>, keys: string[]): void {
  for (const key of keys)
    if (record[key] !== undefined && typeof record[key] !== 'boolean')
      throw new Error(key + '必须为布尔值')
}
function numberField(record: Record<string, unknown>, key: string, min: number, max: number): void {
  const value = record[key]
  if (
    value !== undefined &&
    (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
  )
    throw new Error(key + '范围无效')
}
function enumField(record: Record<string, unknown>, key: string, values: string[]): void {
  if (record[key] !== undefined && !values.includes(String(record[key])))
    throw new Error(key + '取值无效')
}
function headers(value: unknown): void {
  if (value === undefined) return
  if (
    !isRecord(value) ||
    Object.entries(value).some(
      ([key, item]) => !key || typeof item !== 'string' || /[\r\n]/.test(key + item)
    )
  )
    throw new Error('请求头必须为文本对象')
}
function validateStepsArray(
  steps: unknown,
  allowedTypes: readonly string[],
  maxLength: number,
  label: string
): void {
  if (steps === undefined) return
  if (!Array.isArray(steps) || steps.length > maxLength) throw new Error(label + '无效')
  for (const step of steps) {
    if (!isRecord(step) || !allowedTypes.includes(String(step.type)))
      throw new Error(label + '步骤类型无效')
    for (const key of ['selector', 'text', 'value', 'body', 'saveAs', 'regex']) text(step[key], key)
    if (step.type === 'goto' || step.type === 'fetch') reference(step.url, '步骤地址')
    if (step.type === 'goto' || step.type === 'fetch') text(step.url, '步骤地址', true)
    if (
      step.type === 'run_workflow' &&
      !['login', 'checkin', 'balance'].includes(String(step.flow))
    )
      throw new Error('步骤调用的流程无效')
    if (step.type === 'fetch') {
      enumField(step, 'method', ['GET', 'POST'])
      headers(step.headers)
    }
    text(step.signedSelector, '已签状态选择器')
    if (
      step.alternatives !== undefined &&
      (!Array.isArray(step.alternatives) ||
        step.alternatives.length > 8 ||
        step.alternatives.some((x) => typeof x !== 'string' || !x.trim()))
    )
      throw new Error('备用选择器无效')
    booleanFields(step, ['waitCf', 'optional', 'copyToClipboard', 'extractNewApiUserHeader'])
    if (
      step.type === 'wait' &&
      (typeof step.ms !== 'number' ||
        !Number.isFinite(step.ms) ||
        step.ms < 0 ||
        step.ms > 3_600_000)
    )
      throw new Error('等待时间无效')
    if (
      step.type === 'assert_text' &&
      (!Array.isArray(step.keywords) || step.keywords.some((k) => typeof k !== 'string'))
    )
      throw new Error('步骤关键词无效')
  }
}
export function validateSiteInput(value: unknown): asserts value is SiteUpsertInput {
  if (!isRecord(value)) throw new Error('站点配置必须为对象')
  for (const key of ['id', 'partition', 'notes']) text(value[key], key)
  enumField(value, 'sessionScope', ['shared', 'isolated'])
  numberField(value, 'cfAutoWaitSeconds', 0, 3600)
  text(value.name, '站点名称', true)
  if (typeof value.siteUrl !== 'string' || !isHttpOrHttpsUrl(value.siteUrl))
    throw new Error('站点地址只允许 http/https')
  for (const key of ['loginUrl', 'checkinUrl'])
    if (value[key] && (typeof value[key] !== 'string' || !isHttpOrHttpsUrl(value[key] as string)))
      throw new Error(key + '只允许 http/https')
  if (!authTypes.includes(String(value.authType))) throw new Error('认证方式无效')
  if (typeof value.enabled !== 'boolean') throw new Error('启用状态无效')
  booleanFields(value, ['autoCheckin'])
  if (!isRecord(value.loginRule) || !isRecord(value.checkinRule))
    throw new Error('登录与签到规则必须为对象')
  for (const key of [
    'password',
    'username',
    'oauthButtonSelector',
    'oauthButtonText',
    'usernameSelector',
    'passwordSelector',
    'submitSelector',
    'loggedInSelector'
  ])
    text(value.loginRule[key], key)
  if ('encryptedPassword' in value.loginRule || 'hasPassword' in value.loginRule)
    throw new Error('不能输入持久化凭证字段')
  booleanFields(value.loginRule, ['autoApproveOAuth', 'clearPassword'])
  const redirects = value.loginRule.loginRedirectPatterns
  if (
    redirects !== undefined &&
    (!Array.isArray(redirects) || redirects.some((item) => typeof item !== 'string'))
  )
    throw new Error('登录跳转规则无效')
  validateStepsArray(
    value.loginRule.preLoginSteps,
    ['goto', 'wait', 'click', 'fill', 'extract_text'],
    100,
    '登录前动作链'
  )
  if (!['click', 'visit', 'fetch', 'steps', 'manual'].includes(String(value.checkinRule.mode)))
    throw new Error('签到模式无效')
  for (const key of ['successKeywords', 'alreadySignedKeywords', 'failureKeywords']) {
    const list = value.checkinRule[key]
    if (
      list !== undefined &&
      (!Array.isArray(list) || list.some((item) => typeof item !== 'string'))
    )
      throw new Error('关键词必须为文本数组')
  }
  reference(value.checkinRule.fetchUrl, '请求地址')
  for (const key of ['buttonSelector', 'buttonText', 'fetchBody']) text(value.checkinRule[key], key)
  enumField(value.checkinRule, 'fetchMethod', ['GET', 'POST'])
  headers(value.checkinRule.fetchHeaders)
  booleanFields(value.checkinRule, ['extractNewApiUserHeader'])
  numberField(value.checkinRule, 'settleDelayMs', 0, 60_000)
  if (value.trialRequest !== undefined) {
    const req = value.trialRequest
    if (!isRecord(req) || !['stage', 'approve', 'discard'].includes(String(req.action)))
      throw new Error('验证操作无效')
    text(req.accountId, '候选账号')
  }
  const query = value.checkinRule.statusQuery
  if (query !== undefined) {
    if (
      !isRecord(query) ||
      typeof query.url !== 'string' ||
      !query.url.trim() ||
      typeof query.jsonPath !== 'string' ||
      !query.jsonPath.trim() ||
      !['boolean', 'number', 'string'].includes(typeof query.equals)
    )
      throw new Error('只读状态断言无效')
    reference(query.url, '只读状态地址')
  }
  const assertion = value.checkinRule.responseAssertion
  if (
    assertion !== undefined &&
    (!isRecord(assertion) ||
      typeof assertion.jsonPath !== 'string' ||
      !assertion.jsonPath.trim() ||
      (!['string', 'number', 'boolean'].includes(typeof assertion.equals) &&
        assertion.equals !== null))
  )
    throw new Error('JSON 断言无效')
  if (value.accounts !== undefined) {
    if (!Array.isArray(value.accounts) || value.accounts.length > 200)
      throw new Error('账号列表无效')
    const accountIds = new Set<string>()
    for (const account of value.accounts) {
      if (
        !isRecord(account) ||
        !authTypes.includes(String(account.authType)) ||
        typeof account.enabled !== 'boolean'
      )
        throw new Error('子账号配置无效')
      text(account.label, '账号名称', true)
      text(account.password, '密码')
      text(account.username, '用户名')
      text(account.partition, '会话分区')
      text(account.id, '账号编号')
      text(account.oauthButtonSelector, '账号登录选择器')
      text(account.oauthButtonText, '账号登录文案')
      booleanFields(account, ['clearPassword'])
      if (typeof account.id === 'string') {
        if (!account.id.trim() || accountIds.has(account.id)) throw new Error('账号编号必须唯一')
        accountIds.add(account.id)
      }
      if ('encryptedPassword' in account || 'hasPassword' in account)
        throw new Error('不能输入持久化凭证字段')
    }
  }
  for (const key of ['rules', 'verify', 'challenge', 'template'])
    if (value[key] !== undefined && !isRecord(value[key])) throw new Error(key + '配置无效')
  if (isRecord(value.rules)) {
    reference(value.rules.logoutUrl, '退出地址')
    booleanFields(value.rules, [
      'requireFreshLogin',
      'rewardOnLogin',
      'clearSiteCookiesOnLogout',
      'directHttpEnabled',
      'idempotentSkipToday'
    ])
    for (const key of ['logoutButtonSelector', 'logoutButtonText']) text(value.rules[key], key)
  }
  if (isRecord(value.verify)) {
    reference(value.verify.url, '验账地址')
    if (typeof value.verify.enabled !== 'boolean') throw new Error('验账启用状态无效')
    enumField(value.verify, 'mode', ['fetch_json', 'dom_selector'])
    enumField(value.verify, 'method', ['GET', 'POST'])
    booleanFields(value.verify, ['requirePositiveDelta', 'extractNewApiUserHeader'])
    numberField(value.verify, 'unitDivisor', Number.MIN_VALUE, Number.MAX_SAFE_INTEGER)
    for (const key of ['jsonPath', 'selector', 'unitLabel']) text(value.verify[key], key)
  }
  if (isRecord(value.challenge)) {
    for (const key of ['softTimeoutSeconds', 'hardTimeoutSeconds', 'idleTimeoutSeconds'])
      numberField(value.challenge, key, 0, 3600)
    booleanFields(value.challenge, ['deferToManualQueue'])
  }
  if (isRecord(value.template)) {
    text(value.template.presetId, '来源模板', true)
    if (
      !Number.isInteger(value.template.version) ||
      (value.template.version as number) < 0 ||
      !isRecord(value.template.baseline)
    )
      throw new Error('模板来源版本或基线无效')
  }
  validateStepsArray(
    value.steps,
    [
      'goto',
      'wait',
      'click',
      'fill',
      'fetch',
      'logout',
      'login',
      'run_workflow',
      'assert_text',
      'extract_text'
    ],
    500,
    '动作链'
  )
  const site = value as unknown as SiteUpsertInput
  if (
    site.verify?.enabled &&
    site.verify.mode === 'fetch_json' &&
    site.verify.url &&
    !readOnlyUrl(site, site.verify.url, undefined, site.checkinUrl || site.siteUrl)
  )
    throw new Error('余额查询必须与站点同源，且不能指向 GET 签到接口')
  if (site.checkinRule.statusQuery && !readOnlyUrl(site, site.checkinRule.statusQuery.url))
    throw new Error('状态查询必须与站点同源，且不能指向 GET 签到接口')
}
export function validateSettingsPatch(value: unknown): asserts value is Partial<AppSettings> {
  if (!isRecord(value)) throw new Error('设置必须为对象')
  const limits: Record<string, [number, number]> = {
    batchConcurrency: [1, 3],
    cfAutoWaitSeconds: [0, 3600],
    cfManualTimeoutSeconds: [1, 3600],
    cfIdleTimeoutSeconds: [1, 3600],
    logRetentionDays: [1, 3650],
    identityKeepAliveMinutes: [0, 1440]
  }
  for (const [key, entry] of Object.entries(value)) {
    if (!(key in DEFAULT_SETTINGS)) throw new Error('未知设置项：' + key)
    if (key === 'scheduleTimes') {
      if (
        !Array.isArray(entry) ||
        entry.length > 100 ||
        entry.some((t) => typeof t !== 'string' || !isValidScheduleTime(t))
      )
        throw new Error('定时时间无效')
    } else if (key in limits) {
      const [min, max] = limits[key]
      if (
        typeof entry !== 'number' ||
        !Number.isFinite(entry) ||
        !Number.isInteger(entry) ||
        entry < min ||
        entry > max
      )
        throw new Error('设置范围无效：' + key)
    } else if (typeof entry !== 'boolean') throw new Error('设置类型无效：' + key)
  }
}

export function validatePromptInput(value: unknown): asserts value is PromptUpsertInput {
  if (!isRecord(value)) throw new Error('提示词配置必须为对象')
  text(value.id, '提示词编号')
  text(value.title, '提示词标题', true)
  if ((value.title as string).trim().length > 120) {
    throw new Error('提示词标题不能超过 120 个字符')
  }
  text(value.content, '提示词内容', true)
  text(value.siteId, '关联站点编号')
  booleanFields(value, ['pinned'])
  if (value.tags !== undefined) {
    if (
      !Array.isArray(value.tags) ||
      value.tags.length > 20 ||
      value.tags.some((tag) => typeof tag !== 'string' || tag.length > 64)
    ) {
      throw new Error('提示词标签无效（最多 20 个文本标签）')
    }
  }
}
