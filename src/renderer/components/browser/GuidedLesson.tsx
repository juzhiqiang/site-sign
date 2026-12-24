import { useState } from 'react'
import type { SiteConfig, SiteUpsertInput, EmbeddedBrowserState } from '../../../shared/types'
import { lessonUrl } from '../../../shared/guided'
import { buildSiteUpsertPayload, buildStageTrialPayload } from '../../utils/site-payload-utils'

interface Props {
  site: SiteConfig
  browser: EmbeddedBrowserState
  busy: boolean
  save: (input: SiteUpsertInput) => Promise<void>
  clear: () => void
  record: (enabled: boolean) => void
  pick: (enabled: boolean) => void
}
export function GuidedLesson({ site, browser, busy, save, clear, record, pick }: Props) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [excluded, setExcluded] = useState<number[]>([])
  const [success, setSuccess] = useState(site.checkinRule.successKeywords[0] ?? '')
  const [already, setAlready] = useState(site.checkinRule.alreadySignedKeywords[0] ?? '')
  const [balance, setBalance] = useState(
    site.verify?.mode === 'dom_selector' ? (site.verify.selector ?? '') : ''
  )
  const [unit, setUnit] = useState(site.verify?.unitLabel ?? '')
  const [purpose, setPurpose] = useState<{ target: 'text' | 'balance'; revision?: number }>()
  const [confirmReset, setConfirmReset] = useState(false)
  const { trial } = site
  const steps = (browser.recordedSteps ?? []).filter((s) => s.type === 'click')
  const selected = steps.filter((_, i) => !excluded.includes(i))
  const available = !browser.loading && !browser.loadError && !!lessonUrl(browser.url, site.siteUrl)
  const locked = busy || saving
  const pendingPick =
    purpose && browser.lastPicked && purpose.revision !== browser.pickRevision
      ? { target: purpose.target, result: browser.lastPicked }
      : undefined
  const pickedSuccess =
    pendingPick?.target === 'text' &&
    pendingPick.result.text?.trim() &&
    pendingPick.result.text.length <= 100
      ? pendingPick.result.text.trim()
      : undefined
  const pickedBalance =
    pendingPick?.target === 'balance' ? pendingPick.result.selector : undefined
  const pickError =
    pendingPick?.target === 'text' && !pickedSuccess
      ? '请拾取简短的成功文字，或直接填写'
      : ''
  const effectiveSuccess = pickedSuccess ?? success
  const effectiveBalance = pickedBalance ?? balance
  const displayError = error || pickError

  function beginPick(target: 'text' | 'balance') {
    if (pickedSuccess !== undefined) setSuccess(pickedSuccess)
    if (pickedBalance !== undefined) setBalance(pickedBalance)
    setError('')
    setPurpose({ target, revision: browser.pickRevision })
    pick(true)
  }
  async function apply(action: 'stage' | 'approve' | 'discard' | 'restart') {
    if (locked) return
    setSaving(true)
    setError('')
    try {
      let input: SiteUpsertInput
      if (action === 'stage') {
        input = buildStageTrialPayload({
          site,
          steps: selected,
          successKeywords: effectiveSuccess.trim() ? [effectiveSuccess.trim()] : [],
          alreadySignedKeywords: already.trim() ? [already.trim()] : [],
          balanceSelector: effectiveBalance,
          balanceUnitLabel: unit,
          checkinUrl: browser.recordingStartUrl
        })
      } else {
        input = buildSiteUpsertPayload(site)
        if (action === 'restart') {
          input.checkinRule.mode = 'manual'
          input.autoCheckin = false
          input.steps = undefined
        } else {
          input.trialRequest = { action }
        }
      }
      await save(input)
      clear()
      setPurpose(undefined)
      setExcluded([])
      setConfirmReset(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }
  const activated = site.checkinRule.mode !== 'manual'
  return (
    <div className="rule-tools">
      {activated || trial ? (
        <div className="rule-controls">
          <strong>
            {activated
              ? '自动规则已启用'
              : trial?.state === 'pending'
                ? '次日起在下一次正常签到时验证一次'
                : trial?.state === 'verified'
                  ? '验证成功，确认后启用自动签到'
                  : '未能验证，已暂停自动签到'}
          </strong>
          {trial && (
            <span>
              {trial.steps.map((s) => (s.type === 'click' ? s.text || s.selector : '')).join(' → ')}
            </span>
          )}
          {trial?.state === 'verified' && (
            <button disabled={locked} className="btn-primary" onClick={() => void apply('approve')}>
              确认启用
            </button>
          )}
          {confirmReset ? (
            <>
              <span>暂停当前规则并重新演示？</span>
              <button
                disabled={locked}
                className="btn-secondary"
                onClick={() => void apply(activated ? 'restart' : 'discard')}
              >
                确认重新演示
              </button>
              <button className="btn-ghost" onClick={() => setConfirmReset(false)}>
                取消
              </button>
            </>
          ) : (
            <button
              disabled={locked || browser.recordingActive}
              className="btn-secondary"
              onClick={() => setConfirmReset(true)}
            >
              重新演示
            </button>
          )}
        </div>
      ) : browser.recordingActive ? (
        <div className="rule-controls">
          <strong>正在演示 · 已记录 {steps.length} 次点击</strong>
          <span>请完成一次签到，看到结果后结束。</span>
          <button className="btn-primary" onClick={() => record(false)}>
            结束演示
          </button>
        </div>
      ) : !steps.length ? (
        <div className="rule-controls">
          <strong>本人登录并打开签到页</strong>
          <span>
            {available
              ? '开始后只记录本站点击。演示会真实签到，请先完成人工验证。'
              : '请等待加载完成并返回本站签到页'}
          </span>
          <button
            disabled={!available || locked}
            className="btn-primary"
            onClick={() => {
              setError('')
              record(true)
            }}
          >
            开始演示
          </button>
        </div>
      ) : (
        <>
          <div className="rule-controls">
            <strong>保留必要点击</strong>
            <span title={browser.recordingStartUrl}>起点 {browser.recordingStartUrl}</span>
            {steps.map((s, i) => (
              <label key={i}>
                <input
                  type="checkbox"
                  checked={!excluded.includes(i)}
                  onChange={(e) =>
                    setExcluded(
                      e.target.checked ? excluded.filter((n) => n !== i) : [...excluded, i]
                    )
                  }
                />
                {i + 1}. {s.text || s.selector}
              </label>
            ))}
            <button
              className="btn-ghost"
              disabled={locked || browser.pickerActive}
              onClick={() => {
                clear()
                setExcluded([])
              }}
            >
              清除步骤
            </button>
          </div>
          {browser.pickerActive ? (
            <div className="rule-controls">
              请在下方点击{purpose?.target === 'text' ? '签到成功提示' : '余额数字'}
              <button
                className="btn-ghost"
                onClick={() => {
                  setPurpose(undefined)
                  pick(false)
                }}
              >
                取消拾取
              </button>
            </div>
          ) : (
            <div className="rule-controls">
              <strong>成功提示或余额增加</strong>
              <input
                className="text-input"
                value={effectiveSuccess}
                aria-label="新增成功提示"
                placeholder="如 领取完成"
                onChange={(e) => {
                  if (pendingPick?.target === 'text') setPurpose(undefined)
                  setSuccess(e.target.value)
                  setError('')
                }}
              />
              <button
                className="btn-secondary"
                disabled={!available}
                onClick={() => beginPick('text')}
              >
                拾取成功提示
              </button>
              <input
                className="text-input"
                value={already}
                aria-label="今日已签提示"
                placeholder="今日已签提示（选填）"
                onChange={(e) => setAlready(e.target.value)}
              />
              <button
                className="btn-secondary"
                disabled={!available}
                onClick={() => beginPick('balance')}
              >
                {effectiveBalance ? '重选余额' : '拾取余额'}
              </button>
              {effectiveBalance && (
                <>
                  <input
                    aria-label="验账单位"
                    className="text-input"
                    placeholder="单位，如积分"
                    value={unit}
                    onChange={(e) => setUnit(e.target.value)}
                  />
                  <button
                    className="btn-ghost"
                    onClick={() => {
                      if (pendingPick?.target === 'balance') setPurpose(undefined)
                      setBalance('')
                    }}
                  >
                    移除余额
                  </button>
                </>
              )}
              <button
                className="btn-primary"
                disabled={
                  locked ||
                  !browser.recordingStartUrl ||
                  !selected.length ||
                  (!effectiveBalance && !effectiveSuccess.trim())
                }
                onClick={() => void apply('stage')}
              >
                保存并等待验证
              </button>
            </div>
          )}
        </>
      )}
      {displayError && <span role="alert">{displayError}</span>}
    </div>
  )
}
