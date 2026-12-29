import { expect, it, vi } from 'vitest'
import { runWorkflow } from '../../src/main/engine/workflow-runner'
import { workflowPage } from '../../src/main/engine/workflow-page'
import type { WebContents } from 'electron'
import {
  validateWorkflows,
  validStoredWorkflows,
  type WorkflowSet,
  type WorkflowStep
} from '../../src/shared/workflows'
import { IPC_CHANNELS } from '../../src/shared/ipc'
import { validateIpcArguments } from '../../src/main/ipc/validation'
import { splitIframeSelector } from '../../src/shared/selector-utils'

const url = 'https://test.invalid'
const proof: WorkflowStep = {
  id: 'done',
  name: '今日已签',
  action: 'signed',
  selector: '#state',
  text: '已签到'
}
const set = (step: WorkflowStep): WorkflowSet => ({
  mode: 'custom',
  login: [],
  balance: [],
  checkin: [{ id: 'send', name: '提交', action: 'submit', selector: '#btn' }, step]
})

it.each([
  'appears',
  'changes',
  'short timeout',
  'absent',
  'loading',
  'missing frame',
  'cancel',
  'no reply'
] as const)('waits for a reliable branch observation when the target is %s', async (scenario) => {
  vi.useFakeTimers()
  try {
    const started = Date.now()
    const controller = new AbortController()
    const executeJavaScript = vi.fn(async () => {
      const elapsed = Date.now() - started
      if (scenario === 'no reply' && elapsed > 0) return new Promise<never>(() => {})
      const matches =
        scenario === 'short timeout'
          ? elapsed >= 60
          : ['appears', 'changes'].includes(scenario) && elapsed >= 250
      return { visible: scenario === 'changes' || matches ? 1 : 0, count: matches ? 1 : 0 }
    })
    const wc = {
      isDestroyed: () => false,
      isLoadingMainFrame: () => scenario === 'loading' && Date.now() > started,
      getURL: () => url,
      executeJavaScript
    } as unknown as WebContents
    const flow = set(proof)
    flow.checkin = [
      {
        id: 'test',
        name: '判断',
        action: 'branch',
        text: '已签到',
        selector: scenario === 'missing frame' ? 'iframe#absent >>> #state' : '#state',
        timeout: scenario === 'short timeout' ? 100 : 500,
        to: 'done',
        otherwise: null
      },
      proof
    ]
    const { signal } = controller
    const finish = vi.fn()
    const result = runWorkflow(
      flow,
      { flow: 'checkin' },
      { signal, perform: workflowPage({ wc, siteUrl: url, signal }) }
    ).then((r) => {
      finish()
      return r
    })
    await vi.advanceTimersByTimeAsync(50)
    expect.soft(finish).not.toHaveBeenCalled()
    if (scenario === 'cancel') controller.abort()
    await vi.advanceTimersByTimeAsync(460)
    expect(finish).toHaveBeenCalledOnce()
    const report = await result
    const hit = scenario === 'appears' || scenario === 'changes' || scenario === 'short timeout'
    expect(report.status).toBe(
      hit
        ? 'already_signed'
        : scenario === 'absent'
          ? 'unverified'
          : scenario === 'cancel'
            ? 'cancelled'
            : 'failed'
    )
    if (hit || scenario === 'absent')
      expect(report.trace.join(' ')).toContain(hit ? '可见 1，符合 1' : '可见 0，符合 0')
    else expect(report.trace.join(' ')).not.toContain('不满足')
  } finally {
    vi.useRealTimers()
  }
})

const popup: WorkflowStep = {
  id: 'popup',
  name: '弹窗是否出现',
  action: 'branch',
  condition: 'popup',
  frameScope: 'exact',
  selector: 'iframe#panel >>> #title',
  timeout: 300,
  to: 'done',
  otherwise: null
}

it('stores and previews the popup condition only on branches', () => {
  const flow = set(proof)
  flow.checkin.unshift(popup)
  expect(validStoredWorkflows(flow, url)).toBe(true)
  expect(() => validateWorkflows(flow, url)).not.toThrow()
  const preview = (step: unknown) =>
    validateIpcArguments(IPC_CHANNELS.PREVIEW_WORKFLOW_TARGET, ['tab', step])
  expect(() => preview(popup)).not.toThrow()
  expect(() => preview({ ...popup, condition: 'unknown' })).toThrow()
  expect(() => preview({ ...proof, condition: 'popup' })).toThrow()
})

it.each(['absent', 'unreadable', 'no reply', 'loading', 'cancel', 'missing evidence'] as const)(
  'routes an optional popup only on a confirmed absence (%s)',
  async (scenario) => {
    vi.useFakeTimers()
    try {
      const started = Date.now()
      const controller = new AbortController()
      const executeJavaScript = vi.fn(async () => {
        const later = Date.now() > started
        if (later && scenario === 'no reply') return new Promise<never>(() => {})
        if (scenario === 'missing evidence') return undefined
        return {
          excluded: true,
          visible: 0,
          count: 0,
          popupParent: { depth: 0, children: later && scenario === 'unreadable' ? 1 : 0 }
        }
      })
      const wc = {
        isDestroyed: () => false,
        isLoadingMainFrame: () => scenario === 'loading' && Date.now() > started,
        getURL: () => url,
        executeJavaScript
      } as unknown as WebContents
      const flow = set(proof)
      flow.checkin = [popup, proof]
      const { signal } = controller
      const finish = vi.fn()
      const result = runWorkflow(
        flow,
        { flow: 'checkin' },
        { signal, perform: workflowPage({ wc, siteUrl: url, signal }) }
      ).then((report) => {
        finish()
        return report
      })
      await vi.advanceTimersByTimeAsync(160)
      expect(finish).not.toHaveBeenCalled()
      if (scenario === 'cancel') controller.abort()
      await vi.advanceTimersByTimeAsync(150)
      expect(finish).toHaveBeenCalledOnce()
      const report = await result
      expect(executeJavaScript).toHaveBeenCalled()
      expect(report.submitted).toBe(false)
      if (scenario === 'absent') {
        expect(report.trace.join(' ')).toContain('不满足')
        expect(report.trace.join(' ')).toContain('弹窗未出现')
      } else {
        expect(report.status).toBe(scenario === 'cancel' ? 'cancelled' : 'failed')
        expect(report.trace.join(' ')).not.toContain('不满足')
      }
    } finally {
      vi.useRealTimers()
    }
  }
)

it('opens the configured start page only for a full check-in without a leading navigation', async () => {
  const openCheckinPage = vi.fn(async () => {})
  const port = { openCheckinPage, perform: vi.fn(async () => ({})) }
  const flow = set(proof)
  flow.checkin = [{ id: 'login', name: '调用登录', action: 'call', flow: 'login' }, proof]
  flow.login = [{ id: 'read', name: '已登录', action: 'visible', selector: '#ready' }]
  await runWorkflow(flow, { flow: 'checkin' }, port)
  expect(openCheckinPage).toHaveBeenCalledOnce()
  expect(openCheckinPage.mock.invocationCallOrder[0]).toBeLessThan(
    port.perform.mock.invocationCallOrder[0]
  )
  openCheckinPage.mockClear()
  await runWorkflow(flow, { flow: 'login' }, port)
  await runWorkflow(flow, { flow: 'checkin', startId: 'login' }, port)
  await runWorkflow(flow, { flow: 'checkin', startId: 'done', single: true }, port)
  flow.checkin.unshift(
    { ...proof, id: 'skip', disabled: true },
    { id: 'goto', name: '入口', action: 'goto', url: '/other' }
  )
  await runWorkflow(flow, { flow: 'checkin' }, port)
  expect(openCheckinPage).not.toHaveBeenCalled()
})

it.each(['probe', 'cancel', 'dispatch'])(
  'limits a missing frame reply during %s',
  async (phase) => {
    vi.useFakeTimers()
    try {
      const controller = new AbortController()
      const executeJavaScript = vi.fn(() => new Promise<unknown>(() => {}))
      if (phase === 'dispatch') executeJavaScript.mockResolvedValueOnce({ visible: 1, count: 1 })
      const wc = {
        isDestroyed: () => false,
        isLoadingMainFrame: () => false,
        getURL: () => url,
        executeJavaScript
      } as unknown as WebContents
      const done = vi.fn()
      const flows = set(proof)
      flows.checkin[0].timeout = 200
      const { signal } = controller
      const pending = runWorkflow(
        flows,
        { flow: 'checkin' },
        { signal, perform: workflowPage({ wc, siteUrl: url, signal }) }
      ).then(done)
      if (phase === 'cancel') controller.abort()
      await vi.advanceTimersByTimeAsync(phase === 'cancel' ? 1 : 201)
      expect(done).toHaveBeenCalledWith(
        expect.objectContaining({
          status:
            phase === 'cancel' ? 'cancelled' : phase === 'dispatch' ? 'interrupted' : 'failed',
          submitted: phase === 'dispatch'
        })
      )
      expect(executeJavaScript).toHaveBeenCalledTimes(phase === 'dispatch' ? 2 : 1)
      await pending
    } finally {
      vi.useRealTimers()
    }
  }
)

it.each(['success', 'signed'] as const)(
  'preserves old %s steps but requests evidence before a submission',
  async (action) => {
    const legacy = set({ ...proof, action, text: ' ' })
    expect(validStoredWorkflows(legacy, url)).toBe(true)
    expect(() => validateWorkflows(legacy, url)).toThrow('包含文字')
    const perform = vi.fn(async () => ({}))
    const result = await runWorkflow(legacy, { flow: 'checkin' }, { perform })
    expect(result.status).toBe('failed')
    expect(result.message).toContain('包含文字')
    expect(perform).not.toHaveBeenCalled()
  }
)

it('allows only exact or legacy page scope and rejects invalid preview requests', () => {
  const scoped = { ...proof, frameScope: 'exact' as const }
  expect(() => validateWorkflows(set(scoped), url)).not.toThrow()
  expect(
    validStoredWorkflows(set({ ...scoped, frameScope: 'all' } as unknown as WorkflowStep), url)
  ).toBe(false)
  const check = (x: unknown) =>
    validateIpcArguments(IPC_CHANNELS.PREVIEW_WORKFLOW_TARGET, ['tab', x])
  expect(() => check(scoped)).not.toThrow()
  for (const bad of [
    null,
    {},
    { ...scoped, selector: '' },
    { ...scoped, action: 'goto' },
    { ...scoped, action: 'password' }
  ]) {
    expect(() => check(bad)).toThrow()
  }
})

it('keeps the failing target address across a workflow call without exposing input values', async () => {
  const flows = set(proof)
  flows.checkin[0] = { id: 'sub', name: '调用登录', action: 'call', flow: 'login' }
  flows.login = [
    { id: 'inside', name: '输入', action: 'fill', text: 'PRIVATE_INPUT', selector: '#example' }
  ]
  const result = await runWorkflow(
    flows,
    { flow: 'checkin' },
    {
      perform: async () => {
        throw Error('目标不唯一')
      }
    }
  )
  expect(result).toMatchObject({ status: 'failed', failedAt: { flow: 'login', id: 'inside' } })
  expect(JSON.stringify(result)).not.toContain('PRIVATE_INPUT')
})

it('keeps ordered iframe constraints distinct from the shadow host and button', () => {
  const parsed = splitIframeSelector(
    'iframe#dialog >>> iframe[name="daily"] >>> iframe[src="/sign"] >>> #host >>> button'
  )
  expect(parsed.frames).toMatchObject([
    { css: 'iframe#dialog' },
    { attr: 'name', value: 'daily' },
    { attr: 'src', op: '', value: '/sign' }
  ])
  expect(parsed.innerSelector).toBe('#host >>> button')
  expect(splitIframeSelector('iframe[src*="/old"] >>> #btn').frames[0]).toMatchObject({
    op: '*',
    value: '/old'
  })
})
