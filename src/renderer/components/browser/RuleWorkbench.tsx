import { useState } from 'react'
import { recordingWarnings } from '../../../shared/recipe-utils'
import type {
  EmbeddedBrowserState,
  PickedElementResult,
  SiteConfig,
  SiteUpsertInput,
  RecipeStep
} from '../../../shared/types'
import { buildSiteUpsertPayload, restorePreviousRule } from '../../utils/site-payload-utils'

type Click = Extract<RecipeStep, { type: 'click' }>
interface Props {
  repair?: import('../../../shared/diagnostics').Diagnosis
  site: SiteConfig
  sites: SiteConfig[]
  browser: EmbeddedBrowserState
  picked?: PickedElementResult
  busy: boolean
  save: (input: SiteUpsertInput) => Promise<void>
  record: (active: boolean) => void
  clear: () => void
  pick: () => void
}

function label(s: RecipeStep) {
  return s.type === 'click' ? s.selector || s.text : s.type
}
const words = (raw: string) =>
  raw
    .split(/[,，]/)
    .map((k) => k.trim())
    .filter(Boolean)

export function RuleWorkbench({
  repair,
  site,
  sites,
  browser,
  picked,
  busy,
  save,
  record,
  clear,
  pick
}: Props) {
  const rule = site.checkinRule
  const manual = rule.mode === 'manual'
  const [success, setSuccess] = useState(rule.successKeywords.join('，'))
  const [already, setAlready] = useState(rule.alreadySignedKeywords.join('，'))
  const [balance, setBalance] = useState(
    site.verify?.mode === 'dom_selector' ? (site.verify.selector ?? '') : ''
  )
  const [feedback, setFeedback] = useState('')
  const [working, setWorking] = useState(false)
  const [phase, setPhase] = useState<'steps' | 'preLoginSteps'>(
    repair?.preLogin ? 'preLoginSteps' : 'steps'
  )
  const [index, setIndex] = useState(repair?.index ?? 0)
  const [source, setSource] = useState('')
  const [armed, setArmed] = useState('')
  const [excluded, setExcluded] = useState<number[]>([])
  const steps = (phase === 'steps' ? site.steps : site.loginRule.preLoginSteps) ?? []
  const step = steps[index]
  const selected =
    browser.recordedSteps?.filter(
      (s, i): s is Click => s.type === 'click' && !excluded.includes(i)
    ) ?? []
  const trial = site.trial
  const payload = () => buildSiteUpsertPayload(site)
  const templates = sites.filter(
    (s) =>
      s.id !== site.id &&
      s.steps?.length &&
      s.steps.every((st) => st.type === 'click' || st.type === 'wait' || st.type === 'assert_text')
  )
  const template = templates.find((s) => s.id === source)
  const run = async (fn: () => Promise<string>) => {
    if (busy || working) return
    setWorking(true)
    try {
      setFeedback(await fn())
    } catch (e) {
      setFeedback(e instanceof Error ? e.message : String(e))
    } finally {
      setWorking(false)
      setArmed('')
    }
  }
  async function stage() {
    const input = payload()
    input.steps = selected
    input.trialRequest = { action: 'stage', accountId: browser.accountId }
    input.checkinRule.successKeywords = words(success)
    input.checkinRule.alreadySignedKeywords = words(already)
    if (balance.trim())
      input.verify = {
        enabled: true,
        mode: 'dom_selector',
        selector: balance.trim(),
        unitLabel: site.verify?.unitLabel,
        requirePositiveDelta: true
      }
    else if (input.verify?.mode === 'dom_selector') input.verify = undefined
    await save(input)
    record(false)
    clear()
    setExcluded([])
    return '已保存候选。次日起本账号下一次正常签到时试一次。'
  }
  async function debug(execute: boolean) {
    const hit = await window.siteSignApi.debugClick(browser.activeTabId!, phase, index, execute)
    if (hit.clicked && index + 1 < steps.length) setIndex(index + 1)
    return hit.clicked
      ? '已点击第 ' + (index + 1) + ' 步，已暂停，请核对页面。'
      : '可操作目标 ' + hit.count + ' 个 ' + (hit.matchedLabel ?? '')
  }
  async function replace() {
    if (!picked || step?.type !== 'click') throw new Error('请先拾取目标')
    const input = payload()
    const list = phase === 'steps' ? input.steps : input.loginRule.preLoginSteps
    if (!list) throw new Error('请先保存步骤')
    list[index] = {
      ...step,
      selector: picked.selector,
      text: picked.text?.slice(0, 48) || undefined,
      alternatives: picked.alternatives.slice(0, 4)
    }
    await save(input)
    return '已替换第 ' + (index + 1) + ' 步'
  }
  const lock = busy || working
  const warnings = recordingWarnings(
    browser.recordedSteps ?? [],
    !!(success.trim() || balance || site.verify?.enabled || rule.statusQuery)
  )
  return (
    <details className="rule-tools" open={repair ? true : undefined} data-testid="rule-workbench">
      <summary>
        {manual ? '将本次操作录制为自动签到' : '动作调试与规则复用'}
        {trial?.state === 'verified' ? ' · 验证成功，等待确认' : ''}
        {warnings.length ? ' · ' + warnings.length + ' 条录制建议' : ''}
      </summary>
      {repair && (
        <div className="rule-controls">
          <span>
            {repair.advice} · {repair.failure.message.slice(0, 110)}
          </span>
          <button className="btn-secondary" onClick={pick}>
            拾取新目标
          </button>
        </div>
      )}
      {warnings.map((w) => (
        <div key={w}>{w}</div>
      ))}
      {manual && (
        <div className="rule-controls">
          {trial ? (
            <>
              <strong>
                {trial.state === 'verified'
                  ? '已验证'
                  : trial.state === 'pending'
                    ? '次日起待验证'
                    : '已尝试，未确认成功'}
              </strong>
              <span>{trial.steps.map(label).join(' → ')}</span>
              {trial.state === 'verified' && (
                <button
                  className="btn-primary"
                  disabled={lock}
                  onClick={() =>
                    void run(async () => {
                      await save({ ...payload(), trialRequest: { action: 'approve' } })
                      return '已切换为自动签到'
                    })
                  }
                >
                  确认本站全部账号改为自动签到
                </button>
              )}
              <button
                className="btn-ghost"
                disabled={lock}
                onClick={() =>
                  void run(async () => {
                    await save({ ...payload(), trialRequest: { action: 'discard' } })
                    return '已取消候选'
                  })
                }
              >
                放弃候选
              </button>
            </>
          ) : (
            <>
              <span>登录后开始录制，仅勾选必要的签到点击。验证成功后仍需确认切换。</span>
              {!browser.recordingActive && !browser.recordedSteps?.length && (
                <button
                  className="btn-secondary"
                  onClick={() => {
                    setExcluded([])
                    record(true)
                  }}
                >
                  录制本次签到
                </button>
              )}
              {browser.recordedSteps?.map(
                (st, i) =>
                  st.type === 'click' && (
                    <label key={i}>
                      <input
                        type="checkbox"
                        checked={!excluded.includes(i)}
                        onChange={() =>
                          setExcluded((prev) =>
                            prev.includes(i) ? prev.filter((j) => j !== i) : [...prev, i]
                          )
                        }
                      />
                      {i + 1}. {label(st)}
                    </label>
                  )
              )}
              <input
                className="text-input"
                aria-label="候选成功提示"
                value={success}
                onChange={(e) => setSuccess(e.target.value)}
                placeholder="成功提示，逗号分隔"
              />
              <input
                className="text-input"
                aria-label="候选已签提示"
                value={already}
                onChange={(e) => setAlready(e.target.value)}
                placeholder="今日已签提示"
              />
              <input
                className="text-input"
                aria-label="候选余额选择器"
                value={balance}
                onChange={(e) => setBalance(e.target.value)}
                placeholder="余额选择器（可选）"
              />
              <button
                className="btn-primary"
                disabled={lock || !selected.length}
                onClick={() => void run(stage)}
              >
                保存候选，下次验证
              </button>
            </>
          )}
        </div>
      )}
      <div className="rule-controls">
        <select
          className="text-input"
          aria-label="调试阶段"
          value={phase}
          onChange={(e) => {
            setPhase(e.target.value === 'steps' ? 'steps' : 'preLoginSteps')
            setIndex(0)
            setArmed('')
          }}
        >
          <option value="steps">签到动作链</option>
          <option value="preLoginSteps">登录前步骤</option>
        </select>
        {steps.length ? (
          <>
            <select
              className="text-input"
              aria-label="调试步骤"
              value={index}
              onChange={(e) => {
                setIndex(Number(e.target.value))
                setArmed('')
              }}
            >
              {steps.map((s, i) => (
                <option key={i} value={i}>
                  {i + 1}. {label(s)}
                </option>
              ))}
            </select>
            {step?.type === 'click' ? (
              <>
                <button
                  className="btn-secondary"
                  disabled={lock}
                  onClick={() => void run(() => debug(false))}
                >
                  检查目标
                </button>
                <button
                  className="btn-secondary"
                  disabled={lock}
                  onClick={() =>
                    armed === 'click' ? void run(() => debug(true)) : setArmed('click')
                  }
                >
                  {armed === 'click' ? '确认真实点击，可能提交' : '单步点击'}
                </button>
                <button className="btn-ghost" onClick={pick}>
                  重新拾取
                </button>
                {picked && (
                  <button
                    className="btn-secondary"
                    disabled={lock}
                    onClick={() => void run(replace)}
                  >
                    替换为 {picked.selector}
                  </button>
                )}
              </>
            ) : (
              <span>此步骤请在页面手动完成，再选择下一步。</span>
            )}
          </>
        ) : (
          <span>当前阶段没有已保存步骤</span>
        )}
      </div>
      {!manual && !!templates.length && (
        <div className="rule-controls">
          <select
            className="text-input"
            aria-label="复用动作模板"
            value={source}
            onChange={(e) => setSource(e.target.value)}
          >
            <option value="">从其他站点复用动作</option>
            {templates.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          {template && (
            <>
              <span>
                {site.steps?.length ?? 0} 步将替换为 {template.steps?.map(label).join(' → ')}
              </span>
              <button
                className="btn-secondary"
                disabled={lock}
                onClick={() =>
                  void run(async () => {
                    const input = payload()
                    input.checkinRule.mode = 'steps'
                    input.steps = template.steps
                    await save(input)
                    setSource('')
                    return '已复用动作，登录和验账配置保持不变'
                  })
                }
              >
                确认替换签到链
              </button>
            </>
          )}
        </div>
      )}
      {site.previousRule && (
        <div className="rule-controls">
          <span>
            上一份已确认规则 · {site.previousRule.checkinRule.mode} ·{' '}
            {site.previousRule.steps?.map(label).join(' → ') ||
              site.previousRule.checkinRule.buttonSelector ||
              site.previousRule.checkinRule.buttonText}
          </span>
          <button
            disabled={lock}
            className="btn-secondary"
            onClick={() =>
              armed === 'restore'
                ? void run(async () => {
                    await save(restorePreviousRule(site))
                    return '已恢复签到与验账规则'
                  })
                : setArmed('restore')
            }
          >
            {armed === 'restore' ? '确认覆盖当前规则' : '恢复上一份有效规则'}
          </button>
        </div>
      )}
      {feedback && <div role="status">{feedback}</div>}
    </details>
  )
}
