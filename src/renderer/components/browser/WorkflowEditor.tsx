import {
  isWorkflowPage,
  rebaseSiteUrl,
  rebaseWorkflow,
  workflowOriginError
} from '../../../shared/workflow-origin'
import { useRef, useState, useEffect, useEffectEvent, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import {
  ArrowDown,
  Check,
  Copy,
  Crosshair,
  GitBranch,
  GripVertical,
  Play,
  Plus,
  Square
} from 'lucide-react'
import {
  actionNames,
  emptyWorkflows,
  flowNames,
  flows,
  validateWorkflows,
  type FlowName,
  type WorkflowSet,
  type WorkflowStep,
  type WorkflowAction,
  workflowActionLabel,
  workflowStepsFromRecording
} from '../../../shared/workflows'
import type {
  EmbeddedBrowserState,
  SiteConfig,
  PickedElementResult,
  RecipeStep
} from '../../../shared/types'
import { getCheckinExecutionSource, isSiteAutoCheckinEnabled } from '../../../shared/site-utils'
import { changeAction, WorkflowProperties } from './WorkflowProperties'
import { WorkflowCanvas } from './WorkflowCanvas'
import '../../styles/workflows.css'

interface Props {
  syncStageBounds: () => void
  browser: EmbeddedBrowserState
  site: SiteConfig
  sites: SiteConfig[]
  record: (enabled: boolean) => void
  editRecording: (action: 'undo' | 'clear') => void
  busy: boolean
  children: ReactNode
  onDraft: (key: string, value?: WorkflowSet) => void
  drafts: Map<string, WorkflowSet>
}
function suggestedAction(p: PickedElementResult, flow: FlowName): WorkflowAction {
  if (p.inputType === 'password') return 'password'
  if (p.inputType === 'checkbox') return 'check'
  if (p.tagName === 'select') return 'select'
  if (p.tagName === 'input' && !['button', 'submit'].includes(p.inputType ?? '')) return 'username'
  if (flow === 'balance' && !['button', 'a'].includes(p.tagName)) return 'balance'
  return 'click'
}
function nodeDetail(step: WorkflowStep) {
  if (step.disabled) return '已停用'
  if (step.flow) return flowNames[step.flow]
  if (step.action === 'wait') return step.ms + ' 毫秒'
  if (step.name !== workflowActionLabel(step)) return workflowActionLabel(step)
  if (step.action === 'goto') return step.url
  if (step.action === 'password' || step.action === 'username') return '当前账号'
  if (step.action === 'submit') return '每日一次'
  return step.selector
}
function sourceOptions(sites: SiteConfig[], current: string) {
  return sites.flatMap((site) =>
    (site.accounts?.length ? site.accounts : [undefined]).flatMap((account) => {
      const id = JSON.stringify([site.id, account?.id])
      const set = (account ?? site).workflows
      if (!set || id === current) return []
      return [{ id, label: site.name + (account ? ' · ' + account.label : ''), set }]
    })
  )
}
export function WorkflowEditor({
  syncStageBounds,
  site,
  sites,
  browser,
  record,
  editRecording,
  busy,
  children,
  drafts,
  onDraft
}: Props) {
  const tab = browser.activeTabId!
  const account = site.accounts?.find((a) => a.id === browser.accountId)
  const owner = account ?? site
  const key = JSON.stringify([site.id, browser.accountId])
  const sources = sourceOptions(sites, key)
  const draftKey = JSON.stringify([key, site.siteUrl])
  const set = drafts.get(draftKey) ?? owner.workflows ?? emptyWorkflows()
  const [flow, choose] = useState<FlowName>('checkin')
  const [selection, select] = useState<string>()
  const [sourceId, setSourceId] = useState('')
  const [copyOne, setCopyOne] = useState(false)
  const [message, notify] = useState('')
  const [trace, setTrace] = useState<string[]>([])
  const [testing, setTesting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const [diagram, setDiagram] = useState(false)
  const [addAction, setAddAction] = useState<WorkflowAction>('wait')
  const pending = useRef<{ revision: number; id?: string } | undefined>(undefined)
  const list = set[flow]
  const persistedExecutionSource = getCheckinExecutionSource(site, account)
  const siteRuleLabel =
    site.checkinRule.mode === 'steps' ? '本站共享 Recipe 动作链' : '本站共享签到规则'
  const executionLabel = (mode: WorkflowSet['mode']) =>
    mode === 'custom' ? (account ? '当前账号自定义流程' : '本站自定义流程') : siteRuleLabel
  const scheduleLabel = isSiteAutoCheckinEnabled(site) ? '参与自动签到' : '不参与自动签到'
  const executionState =
    `已生效：${executionLabel(persistedExecutionSource === 'custom_workflow' ? 'custom' : 'builtin')} · 调度：${scheduleLabel}` +
    (drafts.has(draftKey) ? ` · 未保存，保存后：${executionLabel(set.mode)}` : '')
  const index = Math.max(
    0,
    list.findIndex((s) => s.id === selection)
  )
  const selected = list[index]
  const picking = !!browser.pickerActive
  const locked = picking || busy || testing || saving
  const mismatch = workflowOriginError(site.siteUrl, browser.url)
  const redirect = browser.workflowRedirect
  const canUpdate =
    redirect &&
    redirect.from === new URL(site.siteUrl).origin &&
    isWorkflowPage(redirect.to, browser.url)
  const currentUrl = mismatch ? '/' : new URL(browser.url).pathname
  const reset = () => {
    notify('')
    setTrace([])
    setFailed(false)
  }
  const edit = (value: WorkflowSet) => {
    onDraft(draftKey, value)
    reset()
  }
  const update = (steps: WorkflowStep[]) => edit({ ...set, [flow]: steps })
  const add = (step: WorkflowStep) => {
    update([...list, step])
    select(step.id)
  }
  const addAlreadySignedBranch = () => {
    const finish: WorkflowStep = {
      id: crypto.randomUUID(),
      name: '确认今天已签到',
      action: 'signed',
      frameScope: 'exact',
      selector: '',
      text: '已签到'
    }
    const first = list[0] ?? {
      id: crypto.randomUUID(),
      name: '签到操作',
      action: 'submit' as const,
      selector: ''
    }
    const check: WorkflowStep = {
      id: crypto.randomUUID(),
      name: '检查是否已经签到',
      action: 'branch',
      frameScope: 'exact',
      selector: '',
      text: '已签到',
      to: finish.id,
      otherwise: first.id
    }
    update([check, finish, ...list, ...(list.length ? [] : [first])])
    select(check.id)
    notify('已添加分支。请标记页面上的已签到提示，并确认文字条件')
  }
  const addRecording = (recorded: RecipeStep[]) => {
    const converted = workflowStepsFromRecording(recorded)
    if (!converted.length) {
      notify('录制中没有可导入的点击或等待步骤，填写内容不会导入')
      return
    }
    update([...list, ...converted])
    select(converted[0].id)
    editRecording('clear')
    notify(
      '录制步骤已加入当前账号的流程草稿，请检查并保存' +
        (flow === 'checkin' ? '。实际领取操作请改为「提交签到」' : '')
    )
  }
  const showPage = () => {
    if (!diagram) return
    // The canvas hides the native view. Publish its actual bounds before sending a page command.
    flushSync(() => setDiagram(false))
    syncStageBounds()
  }
  const beginPick = (id?: string) => {
    showPage()
    pending.current = { revision: browser.pickRevision ?? 0, id }
    void window.siteSignApi.startWorkflowCapture(tab, 'picker').catch((e) => {
      pending.current = undefined
      error(e)
    })
  }
  const applyPick = useEffectEvent(() => {
    const request = pending.current
    const p = browser.lastPicked
    if (!request || !p || picking || (browser.pickRevision ?? 0) <= request.revision) return
    pending.current = undefined
    if (request.id) {
      const pickedStep = list.find((s) => s.id === request.id)
      update(
        list.map((s) =>
          s.id === request.id ||
          (pickedStep?.action === 'branch' &&
            pickedStep.condition !== 'popup' &&
            s.id === pickedStep.to &&
            s.action === 'signed')
            ? { ...s, selector: p.selector, frameScope: 'exact' as const }
            : s
        )
      )
    } else {
      const action = suggestedAction(p, flow)
      add({ ...changeAction(action, flow, currentUrl), selector: p.selector })
    }
    notify('已标记，未触发网页操作')
  })
  useEffect(() => {
    if (browser.pickRevision && browser.lastPicked && !picking) applyPick()
  }, [browser.pickRevision, browser.lastPicked, picking])
  useEffect(
    () => () => {
      if (pending.current) void window.siteSignApi.setEmbeddedBrowserPicker(false).catch(() => {})
    },
    []
  )
  function move(from: number, to: number) {
    if (from === to || !list[from] || !list[to]) return
    const steps = list.slice()
    const [s] = steps.splice(from, 1)
    steps.splice(to, 0, s)
    update(steps)
    select(s.id)
  }
  function remove() {
    const steps = list
      .filter((s) => s !== selected)
      .map((s) => ({
        ...s,
        to: s.to === selected.id ? undefined : s.to,
        ...(s.otherwise === selected.id ? { otherwise: undefined } : {})
      }))
    update(steps)
    select((steps[index] ?? steps.at(-1))?.id)
  }
  const error = (e: unknown) => {
    setFailed(true)
    notify(
      e instanceof Error
        ? e.message.replace(/^Error invoking remote method .*?Error: /, '')
        : '操作失败'
    )
  }
  const updateOrigin = async () => {
    if (!redirect || !canUpdate) return
    reset()
    setSaving(true)
    try {
      if (!(await window.siteSignApi.confirmWorkflowRedirect(tab, redirect.to))) {
        notify('未更改站点地址')
        return
      }
      const newUrl = rebaseSiteUrl(site.siteUrl, site.siteUrl, redirect.to)
      for (const id of [undefined, ...(site.accounts ?? []).map((a) => a.id)]) {
        const ownerKey = JSON.stringify([site.id, id])
        const oldKey = JSON.stringify([ownerKey, site.siteUrl])
        const draft = drafts.get(oldKey)
        if (!draft) continue
        onDraft(
          JSON.stringify([ownerKey, newUrl]),
          rebaseWorkflow(draft, site.siteUrl, redirect.to)
        )
        onDraft(oldKey)
      }
      notify('站点地址已更新，流程已保留。请核对页面后重新测试')
    } catch (e) {
      error(e)
    } finally {
      setSaving(false)
    }
  }
  const save = async () => {
    reset()
    try {
      validateWorkflows(set, site.siteUrl)
      setSaving(true)
      await window.siteSignApi.saveWorkflows(tab, set)
      onDraft(draftKey)
      notify(
        '已保存 · ' +
          (set.mode === 'custom' ? '自定义自动化' : '内置自动化') +
          ` · 已生效：${executionLabel(set.mode)} · 调度：${scheduleLabel}`
      )
    } catch (e) {
      error(e)
    } finally {
      setSaving(false)
    }
  }
  const preview = async () => {
    showPage()
    reset()
    try {
      const summary = await window.siteSignApi.previewWorkflowTarget(tab, selected)
      notify('步骤 ' + (index + 1) + ' · ' + selected.name + ' · ' + summary)
    } catch (e) {
      error(e)
    }
  }
  const test = async (mode: 'one' | 'from' | 'all') => {
    showPage()
    reset()
    const stop = window.siteSignApi.onProgress((e) => {
      if (e.type === 'log' && e.siteId === site.id && e.log) {
        const text = e.log.message
        setTrace((t) => [...t, text])
        notify(text)
      }
    })
    try {
      validateWorkflows(set, site.siteUrl, false)
      setTesting(true)
      const r = await window.siteSignApi.testWorkflow(tab, set, {
        flow,
        startId: mode === 'all' ? undefined : selected?.id,
        single: mode === 'one'
      })
      setTrace(r.trace)
      if (r.failedAt) {
        choose(r.failedAt.flow)
        select(r.failedAt.id)
      }
      setFailed(['failed', 'interrupted', 'unverified'].includes(r.status))
      notify(
        r.message +
          ((r.balance?.after ?? r.balance?.before) !== undefined
            ? ' · 余额 ' + (r.balance?.after ?? r.balance?.before)
            : '')
      )
    } catch (e) {
      error(e)
    } finally {
      stop()
      setTesting(false)
    }
  }
  function copySource() {
    const source = sources.find((s) => s.id === sourceId)
    if (!source) return
    const copy = structuredClone(source.set)
    edit(copyOne ? { ...set, [flow]: copy[flow] } : { ...copy, mode: set.mode })
    select(undefined)
    notify('已复制到草稿，请核对步骤后保存')
  }
  const connect = (label: string, id?: string | null) => {
    const target = id ? list.find((s) => s.id === id) : undefined
    const title = target
      ? list.indexOf(target) + 1 + ' · ' + (target.flow ? flowNames[target.flow] : target.name)
      : id === null
        ? '结束当前路径'
        : id
          ? '请重新连接'
          : '下一步'
    return (
      <button
        type="button"
        disabled={!target || locked}
        onClick={() => select(id ?? undefined)}
        title={title}
      >
        {label} → {title}
      </button>
    )
  }
  return (
    <div className="wf-editor" data-testid="workflow-editor">
      <div className="wf-bar">
        <div className="wf-tabs">
          {flows.map((f) => (
            <button
              key={f}
              disabled={locked}
              aria-pressed={flow === f}
              data-testid={'workflow-' + f}
              onClick={() => {
                choose(f)
                select(undefined)
                reset()
              }}
            >
              {flowNames[f]} <span>{set[f].length}</span>
            </button>
          ))}
        </div>
        <span className="wf-owner" title="流程只保存到当前账号">
          站点：{site.name} · 当前账号：{browser.accountLabel ?? site.name}
          {drafts.has(draftKey) ? ' · 未保存' : ''}
        </span>
        <span
          className="wf-execution-state"
          data-testid="workflow-execution-state"
          title="自动签到开关决定调度范围，自动化模式决定签到执行来源"
        >
          {executionState}
        </span>
        <select
          disabled={locked}
          aria-label="自动化模式"
          title="自动化模式决定签到执行来源，自动签到开关决定定时参与范围"
          value={set.mode}
          onChange={(e) =>
            edit({ ...set, mode: e.target.value === 'custom' ? 'custom' : 'builtin' })
          }
        >
          <option value="builtin">内置自动化</option>
          <option value="custom">自定义自动化</option>
        </select>
        <button
          className="btn-primary"
          disabled={locked}
          data-testid="workflow-save"
          onClick={() => void save()}
        >
          <Check size={15} />
          保存流程
        </button>
      </div>
      {mismatch && !browser.loading && (
        <div className="wf-origin" role="status">
          <span>
            {canUpdate ? '检测到站点重定向。' : ''}
            {mismatch}
          </span>
          {canUpdate && !browser.loadError && (
            <button
              type="button"
              className="btn-primary"
              data-testid="workflow-update-origin"
              disabled={locked || browser.recordingActive}
              onClick={() => void updateOrigin()}
            >
              更新站点地址
            </button>
          )}
          <button
            type="button"
            className="btn-secondary"
            data-testid="workflow-return-site"
            disabled={locked || browser.recordingActive}
            onClick={() => {
              reset()
              void window.siteSignApi.navigateEmbeddedBrowser(site.siteUrl).catch(error)
            }}
          >
            返回配置站点
          </button>
        </div>
      )}
      <div className="wf-tools">
        <button
          type="button"
          className="btn-secondary"
          disabled={locked || browser.loading || !!mismatch}
          data-testid="workflow-pick"
          onClick={() => beginPick()}
        >
          <Crosshair size={14} /> 拾取并加入流程
        </button>
        <button
          type="button"
          className="btn-secondary"
          disabled={locked || (!browser.recordingActive && (browser.loading || !!mismatch))}
          data-testid="workflow-record"
          onClick={() => {
            if (browser.recordingActive) record(false)
            else {
              showPage()
              void window.siteSignApi.startWorkflowCapture(tab, 'recording').catch(error)
            }
          }}
        >
          <span>{browser.recordingActive ? '停止录制' : '录制操作'}</span>
        </button>
        {browser.recordedSteps?.length ? (
          <>
            <span>
              已录 {browser.recordedSteps.length} 步。为保护账号信息，填写内容不会导入流程
            </span>
            <button
              type="button"
              className="btn-primary"
              data-testid="workflow-import-recording"
              onClick={() => addRecording(browser.recordedSteps ?? [])}
            >
              加入当前流程草稿
            </button>
            <button type="button" className="btn-ghost" onClick={() => editRecording('undo')}>
              撤销一步
            </button>
            <button type="button" className="btn-ghost" onClick={() => editRecording('clear')}>
              清空录制
            </button>
          </>
        ) : null}
        <button
          type="button"
          className="btn-secondary"
          disabled={locked || flow !== 'checkin'}
          data-testid="workflow-add-already-branch"
          onClick={addAlreadySignedBranch}
        >
          已签到分支
        </button>
        <button
          type="button"
          className="btn-ghost"
          aria-pressed={diagram}
          data-testid="workflow-view-toggle"
          onClick={() => setDiagram(!diagram)}
        >
          {diagram ? '列表视图' : '流程图'}
        </button>
      </div>
      <div className="wf-columns">
        {diagram ? (
          <WorkflowCanvas
            key={flow}
            list={list}
            flow={flow}
            selected={selected?.id}
            locked={locked}
            onSelect={select}
            addAction={addAction}
            onAddAction={setAddAction}
            onAdd={() => add(changeAction(addAction, flow, currentUrl))}
            onChange={update}
            onError={(canvasMessage) => error(new Error(canvasMessage))}
          />
        ) : (
          <div className="wf-list">
            <div className="wf-row">
              <select
                aria-label="添加步骤类型"
                disabled={locked}
                value={addAction}
                onChange={(event) => setAddAction(event.target.value as WorkflowAction)}
              >
                {Object.entries(actionNames).map(([value, title]) => (
                  <option key={value} value={value}>
                    {title}
                  </option>
                ))}
              </select>
              <button
                className="btn-ghost"
                disabled={locked}
                data-testid="workflow-add"
                onClick={() => add(changeAction(addAction, flow, currentUrl))}
              >
                <Plus size={14} />
                加步骤
              </button>
            </div>
            <div className="wf-nodes" data-testid="workflow-list">
              {!list.length && (
                <div className="wf-empty">
                  <strong>{flowNames[flow]}流程</strong>
                  <p>
                    点「标记元素」，再选择网页上的目标。导航、等待和调用流程可通过「加步骤」添加。
                  </p>
                </div>
              )}
              {list.map((s, i) => (
                <div
                  key={s.id}
                  className="wf-item"
                  draggable={!locked}
                  onDragStart={(e) => e.dataTransfer.setData('text/plain', String(i))}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault()
                    if (!locked) move(Number(e.dataTransfer.getData('text/plain')), i)
                  }}
                >
                  <button
                    className="wf-node"
                    data-testid={'workflow-node-' + i}
                    disabled={locked}
                    aria-pressed={s === selected}
                    title={s.name}
                    onClick={() => select(s.id)}
                  >
                    <GripVertical size={14} />
                    <span>{String(i + 1).padStart(2, '0')}</span>
                    <span className="wf-node-label">
                      <strong>{s.name || '待命名'}</strong>
                      {nodeDetail(s) && <span>{nodeDetail(s)}</span>}
                    </span>
                    {s.action === 'branch' ? <GitBranch size={15} /> : <ArrowDown size={13} />}
                  </button>
                  {s.action === 'branch' ? (
                    <div className="wf-edges">
                      {connect('满足条件，已签到', s.to)}
                      {connect('未签到，继续', s.otherwise)}
                    </div>
                  ) : (
                    s.to && <div className="wf-edges">{connect('转到', s.to)}</div>
                  )}
                </div>
              ))}
            </div>
            {sources.length > 0 && (
              <div className="wf-copy">
                <select
                  disabled={locked}
                  aria-label="复制来源账号"
                  value={sourceId}
                  onChange={(e) => setSourceId(e.target.value)}
                >
                  <option value="">从其他账号复制</option>
                  {sources.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </select>
                {sourceId && (
                  <div className="wf-row">
                    <label className="wf-enable">
                      <input
                        type="checkbox"
                        checked={copyOne}
                        onChange={(e) => setCopyOne(e.target.checked)}
                      />
                      仅当前流程
                    </label>
                    <button
                      className="btn-secondary"
                      disabled={locked}
                      data-testid="workflow-copy"
                      onClick={copySource}
                    >
                      <Copy size={14} />
                      复制
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
        {children}
        <fieldset className="wf-properties" disabled={locked}>
          <WorkflowProperties
            key={selected?.id}
            list={list}
            index={index}
            flow={flow}
            url={currentUrl}
            patch={(step) => update(list.map((s) => (s.id === step.id ? step : s)))}
            move={move}
            remove={remove}
            repick={mismatch || browser.loading ? undefined : () => beginPick(selected.id)}
            preview={
              mismatch || browser.loading || browser.recordingActive
                ? undefined
                : () => void preview()
            }
          />
        </fieldset>
      </div>
      <div className="wf-debug">
        <div className="wf-row">
          {testing ? (
            <button className="btn-secondary" onClick={() => void window.siteSignApi.cancelRun()}>
              <Square size={13} />
              停止测试
            </button>
          ) : (
            <>
              <button
                className="btn-secondary"
                data-testid="workflow-one"
                disabled={locked || !selected || selected.disabled}
                onClick={() => void test('one')}
              >
                单步测试
              </button>
              <button
                className="btn-ghost"
                data-testid="workflow-from"
                disabled={locked || !selected || selected.disabled}
                onClick={() => void test('from')}
              >
                从此步测试
              </button>
              <button
                className="btn-ghost"
                data-testid="workflow-all"
                disabled={locked || !list.length}
                onClick={() => void test('all')}
              >
                <Play size={14} />
                完整测试
              </button>
            </>
          )}
          <span className="wf-warning">
            {flow === 'checkin' ? '完整测试会重开起始页并实际操作' : '测试会实际操作网页'}
          </span>
        </div>
        <div
          className={failed ? 'wf-error' : 'wf-result'}
          data-testid="workflow-output"
          role="status"
        >
          {message ||
            (flow === 'checkin'
              ? '完整测试与列表签到从站点首页或首步网址开始。单步和从此步测试沿用当前页面。'
              : '在当前页面测试')}
          {trace.length > 0 && (
            <details>
              <summary>执行记录 ({trace.length})</summary>
              {trace.map((line, i) => (
                <div key={i}>{line}</div>
              ))}
            </details>
          )}
        </div>
      </div>
    </div>
  )
}
