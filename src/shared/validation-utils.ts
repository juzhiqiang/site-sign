import { isHttpOrHttpsUrl } from './site-utils'
import { isValidScheduleTime } from './date'
import { DEFAULT_SETTINGS, type AppSettings, type SiteUpsertInput } from './types'

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}
const authTypes = ['linuxdo', 'github', 'password', 'manual']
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
export function validateSiteInput(value: unknown): asserts value is SiteUpsertInput {
  if (!isRecord(value)) throw new Error('站点配置必须为对象')
  text(value.name, '站点名称', true)
  if (typeof value.siteUrl !== 'string' || !isHttpOrHttpsUrl(value.siteUrl))
    throw new Error('站点地址只允许 http/https')
  for (const key of ['loginUrl', 'checkinUrl'])
    if (value[key] && (typeof value[key] !== 'string' || !isHttpOrHttpsUrl(value[key] as string)))
      throw new Error(key + '只允许 http/https')
  if (!authTypes.includes(String(value.authType))) throw new Error('认证方式无效')
  if (typeof value.enabled !== 'boolean') throw new Error('启用状态无效')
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
      if ('encryptedPassword' in account || 'hasPassword' in account)
        throw new Error('不能输入持久化凭证字段')
    }
  }
  for (const key of ['rules', 'verify', 'challenge', 'template'])
    if (value[key] !== undefined && !isRecord(value[key])) throw new Error(key + '配置无效')
  if (isRecord(value.rules)) reference(value.rules.logoutUrl, '退出地址')
  if (isRecord(value.verify)) reference(value.verify.url, '验账地址')
  if (value.steps !== undefined) {
    if (!Array.isArray(value.steps) || value.steps.length > 500) throw new Error('动作链无效')
    for (const step of value.steps) {
      if (
        !isRecord(step) ||
        ![
          'goto',
          'wait',
          'click',
          'fill',
          'fetch',
          'logout',
          'login',
          'assert_text',
          'extract_text'
        ].includes(String(step.type))
      )
        throw new Error('动作链步骤类型无效')
      for (const key of ['selector', 'text', 'value', 'body', 'saveAs', 'regex'])
        text(step[key], key)
      if (step.type === 'goto' || step.type === 'fetch') reference(step.url, '步骤地址')
      if (
        step.type === 'wait' &&
        (typeof step.ms !== 'number' || !Number.isFinite(step.ms) || step.ms < 0)
      )
        throw new Error('等待时间无效')
      if (
        step.type === 'assert_text' &&
        (!Array.isArray(step.keywords) || step.keywords.some((k) => typeof k !== 'string'))
      )
        throw new Error('步骤关键词无效')
    }
  }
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
