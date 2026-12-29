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
