import { describe, it, expect, vi } from 'vitest'
import {
  validateWorkflows,
  workflowStepsFromRecording,
  type WorkflowSet,
  type WorkflowStep
} from '../../src/shared/workflows'
import { runWorkflow } from '../../src/main/engine/workflow-runner'
import { connectWorkflowPath, workflowCanvasLinks } from '../../src/shared/workflow-graph'

const step = (
  id: string,
  action: WorkflowStep['action'],
  extra: Partial<WorkflowStep> = {}
): WorkflowStep => ({ id, action, name: id, ...extra })
const flows = (): WorkflowSet => ({
  mode: 'custom',
  login: [step('login', 'click', { selector: '#login' })],
  balance: [step('read', 'balance', { selector: '#amount' })],
  checkin: [
    step('logged', 'branch', { selector: '#profile', to: 'before', otherwise: 'sign-in' }),
    step('sign-in', 'call', { flow: 'login' }),
    step('before', 'call', { flow: 'balance' }),
    step('sign', 'submit', { selector: '#sign' }),
    step('confirm', 'success', { selector: '#ok', text: '成功' }),
    step('after', 'call', { flow: 'balance' })
  ]
})
describe('account workflows', () => {
  it('converts recorded safe clicks into editable steps for the selected account flow', () => {
    expect(
      workflowStepsFromRecording([
        { type: 'click', selector: '#claim', text: '领取', alternatives: ['button.claim'] },
        { type: 'fill', selector: '#username', value: 'private value' },
        { type: 'wait', ms: 500 }
      ])
    ).toEqual([
      {
        id: expect.any(String),
        name: '领取',
        action: 'click',
        selector: '#claim',
        frameScope: 'exact'
      },
      { id: expect.any(String), name: '等待 500 毫秒', action: 'wait', ms: 500 }
    ])
  })
  it('validates recorded clicks with a legal timeout and retries', () => {
    for (const text of ['签到 +100~200', undefined]) {
      const [click] = workflowStepsFromRecording([{ type: 'click', selector: '#checkinBtn', text }])
      const set = flows()
      set.checkin[2] = { ...click, id: 'before', timeout: 1000, retries: 2 }
      expect(() => validateWorkflows(set, 'https://demo.test')).not.toThrow()
      set.checkin[2].timeout = 1000000
      expect(() => validateWorkflows(set, 'https://demo.test')).toThrow('超时应为 0.1 至 300 秒')
    }
  })
  it('rejects unsafe navigation, secret literals, dangling jumps and indirect cycles', () => {
    const check = (s: WorkflowStep) =>
      validateWorkflows({ ...flows(), login: [s] }, 'https://demo.test')
    for (const url of [
      'javascript:alert(1)',
      'file:///C:/',
      '//other.test/',
      'https://user:pw@demo.test/'
    ])
      expect(() => check(step('x', 'goto', { url }))).toThrow()
    expect(() => check(step('x', 'password', { selector: '#pw', text: 'secret' }))).toThrow()
    expect(() => check(step('x', 'click', { selector: '#btn', to: 'missing' }))).toThrow()
    expect(() => check(step('x', 'call', { flow: 'checkin' }))).toThrow()
    expect(() => check(step('x', 'wait', { ms: 100 }))).not.toThrow()
  })
  it('accepts an acyclic graph whose execution route moves backward in the outline', () => {
    const set = flows()
    set.login = [
      step('entry', 'click', { selector: '#entry', to: 'finish' }),
      step('unused', 'click', { selector: '#unused', to: null }),
      step('finish', 'click', { selector: '#finish', to: 'unused' })
    ]

    expect(() => validateWorkflows(set, 'https://demo.test')).not.toThrow()
    const visited: string[] = []
    return runWorkflow(
      set,
      { flow: 'login' },
      {
        perform: async (current) => {
          visited.push(current.id)
          return {}
        }
      }
    ).then((result) => {
      expect(result.status).toBe('completed')
      expect(visited).toEqual(['entry', 'finish', 'unused'])
    })
  })
  it('rejects explicit workflow cycles and invalid canvas coordinates', () => {
    const set = flows()
    set.login = [
      step('first', 'click', { selector: '#first', to: 'second' }),
      step('second', 'click', { selector: '#second', to: 'first' })
    ]
    expect(() => validateWorkflows(set, 'https://demo.test')).toThrow('流程连线不能形成循环')

    set.login = [step('first', 'click', { selector: '#first', position: { x: 100, y: -20 } })]
    expect(() => validateWorkflows(set, 'https://demo.test')).not.toThrow()
    set.login[0].position = { x: Number.NaN, y: 0 }
    expect(() => validateWorkflows(set, 'https://demo.test')).toThrow('节点位置无效')
  })
  it('stops at an explicitly disconnected route and keeps submission unverified', async () => {
    const set = flows()
    set.checkin = [
      step('submit', 'submit', { selector: '#submit', to: null }),
      step('proof', 'success', { selector: '#success', text: '成功' })
    ]
    const performed: string[] = []
    const result = await runWorkflow(
      set,
      { flow: 'checkin' },
      {
        perform: async (current, dispatch) => {
          performed.push(current.id)
          dispatch()
          return { matched: true }
        }
      }
    )
    expect(result.status).toBe('unverified')
    expect(performed).toEqual(['submit'])
  })
  it('keeps canvas links and list routes in one source of truth', () => {
    const set = flows()
    set.checkin = [
      step('branch', 'branch', { selector: '#status', to: 'yes', otherwise: 'no' }),
      step('yes', 'signed', { selector: '#status', text: '已签到' }),
      step('no', 'submit', { selector: '#submit' })
    ]
    expect(
      workflowCanvasLinks(set.checkin, 'checkin').map((link) => [link.output, link.target])
    ).toEqual([
      ['yes', 'yes'],
      ['no', 'no']
    ])
    const disconnected = connectWorkflowPath(set.checkin, 'checkin', 'branch', 'no', null)
    expect(disconnected[0].otherwise).toBeNull()
    expect(workflowCanvasLinks(disconnected, 'checkin')).toEqual([
      expect.objectContaining({ output: 'yes', target: 'yes' })
    ])
  })
  it('runs login only when needed, passes through both balance calls and reports a zero baseline', async () => {
    for (const logged of [true, false]) {
      const actions: string[] = []
      const baseline = vi.fn()
      const values = [0, 2.5]
      const result = await runWorkflow(
        flows(),
        { flow: 'checkin' },
        {
          perform: async (s, dispatch) => {
            actions.push(s.id)
            if (s.action === 'submit') dispatch()
            return { matched: logged, amount: s.action === 'balance' ? values.shift() : undefined }
          },
          onBaseline: baseline
        }
      )
      expect(actions.includes('login')).toBe(!logged)
      expect(result).toMatchObject({
        status: 'success',
        submitted: true,
        balance: { before: 0, after: 2.5, delta: 2.5 }
      })
      expect(baseline).toHaveBeenCalledWith(0)
    }
  })
  it('distinguishes a user-declared rejection from an interrupted submission', async () => {
    const set = flows()
    set.checkin.splice(4, 0, step('拒绝领取', 'fail'))
    const result = await runWorkflow(
      set,
      { flow: 'checkin', startId: 'sign' },
      {
        perform: async (_, dispatch) => {
          dispatch()
          return {}
        }
      }
    )
    expect(result).toMatchObject({ status: 'failed', submitted: true })
    expect(result.message).toContain('拒绝领取')
  })
  it('never converts a missing proof into success or repeats a dispatched action', async () => {
    const set = flows()
    set.checkin[3].retries = 2
    const perform = vi.fn(async (s: WorkflowStep, dispatch: () => void) => {
      if (s.action === 'submit') {
        dispatch()
        throw Error('页面已切换')
      }
      return {}
    })
    const result = await runWorkflow(set, { flow: 'checkin', startId: 'sign' }, { perform })
    expect(result.status).toBe('interrupted')
    expect(result.message).toContain('sign')
    expect(perform).toHaveBeenCalledTimes(1)
    const single = await runWorkflow(
      set,
      { flow: 'checkin', startId: 'sign', single: true },
      {
        perform: async (_s, dispatch) => {
          dispatch()
          return {}
        }
      }
    )
    expect(single.status).toBe('unverified')
  })
  it('tracks disabled steps, retries before dispatch and terminates on an already signed marker', async () => {
    const set = flows()
    set.checkin = [
      step('skip', 'fail', { disabled: true }),
      step('done', 'signed', { selector: '#done', retries: 1, text: '已签到' }),
      ...set.checkin
    ]
    const perform = vi.fn().mockRejectedValueOnce(new Error('未出现')).mockResolvedValue({})
    const result = await runWorkflow(set, { flow: 'checkin' }, { perform })
    expect(result.status).toBe('already_signed')
    expect(perform).toHaveBeenCalledTimes(2)
  })
  it('routes an already-signed branch to a signed marker without dispatching the claim', async () => {
    const set = flows()
    set.checkin = [
      step('already-branch', 'branch', {
        selector: '#status',
        text: '已签到',
        to: 'already',
        otherwise: 'claim'
      }),
      step('already', 'signed', { selector: '#status', text: '已签到' }),
      step('claim', 'submit', { selector: '#claim' }),
      step('success', 'success', { selector: '#success', text: '成功' })
    ]
    const result = await runWorkflow(
      set,
      { flow: 'checkin' },
      {
        perform: async (s, dispatch) => {
          if (s.action === 'submit') dispatch()
          return { matched: s.action === 'branch' || s.action === 'signed' }
        }
      }
    )
    expect(result).toMatchObject({ status: 'already_signed', submitted: false })
  })
})
