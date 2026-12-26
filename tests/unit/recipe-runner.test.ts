import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  runPreLoginSteps,
  runRecipeSteps,
  type RecipeRuntimePort
} from '../../src/main/engine/recipe-runner'
import type { PreLoginStep, RecipeStep } from '../../src/shared/types'

function createMockRuntime(overrides?: Partial<RecipeRuntimePort>): {
  runtime: RecipeRuntimePort
  calls: string[]
} {
  const calls: string[] = []
  const runtime: RecipeRuntimePort = {
    goto: vi.fn(async (url) => {
      calls.push(`goto:${url}`)
    }),
    wait: vi.fn(async (ms) => {
      calls.push(`wait:${ms}`)
    }),
    click: vi.fn(async (sel, text) => {
      calls.push(`click:${sel || text}`)
      return { clicked: true, matchedLabel: text || sel }
    }),
    fill: vi.fn(async (sel, val) => {
      calls.push(`fill:${sel}=${val}`)
      return { filled: true }
    }),
    fetch: vi.fn(async (params) => {
      calls.push(`fetch:${params.method}:${params.url}`)
      return { ok: true, status: 200, bodyText: '{"message":"签到成功"}' }
    }),
    logout: vi.fn(async () => {
      calls.push('logout')
    }),
    login: vi.fn(async () => {
      calls.push('login')
      return 'ok'
    }),
    readBodyText: vi.fn(async () => (calls.includes('click:确认') ? '控制台 签到成功' : '控制台')),
    log: vi.fn(),
    ...overrides
  }
  return { runtime, calls }
}

afterEach(() => vi.useRealTimers())

describe('Recipe DSL runner', () => {
  it('returns unverified on an unknown timed-out request without dispatching the next step', async () => {
    vi.useFakeTimers()
    let signal: AbortSignal | undefined
    const { runtime } = createMockRuntime({
      fetch: vi.fn((params) => {
        signal = params.signal
        return new Promise<Awaited<ReturnType<RecipeRuntimePort['fetch']>>>(() => {})
      })
    })
    const pending = runRecipeSteps(
      [
        { type: 'fetch', url: '/first' },
        { type: 'fetch', url: '/second' }
      ],
      runtime,
      { timeoutMs: 20 }
    )
    const result = expect(pending).resolves.toMatchObject({
      status: 'unverified',
      verification: 'passive_unverified'
    })
    await vi.advanceTimersByTimeAsync(20)
    await result
    expect(signal?.aborted).toBe(true)
    expect(runtime.fetch).toHaveBeenCalledTimes(1)
  })
  it('rejects JSON failure at an assertion before a later positive page can mask it', async () => {
    const { runtime } = createMockRuntime({
      readBodyText: vi
        .fn()
        .mockResolvedValueOnce('{"success":false,"message":"签到成功"}')
        .mockResolvedValue('签到成功')
    })
    expect(
      (
        await runRecipeSteps([{ type: 'assert_text', keywords: ['签到成功'] }], runtime, {
          successKeywords: ['签到成功']
        })
      ).status
    ).toBe('failed')
  })
  it('does not confirm an empty recipe or a chain with no final evidence', async () => {
    const { runtime } = createMockRuntime({ readBodyText: vi.fn(async () => '') })
    expect((await runRecipeSteps([], runtime)).status).toBe('unverified')
    expect((await runRecipeSteps([{ type: 'click', text: '签到' }], runtime)).status).toBe(
      'unverified'
    )
  })

  it('runs the configured account workflow as part of the recipe and stops on unverified result', async () => {
    const { runtime, calls } = createMockRuntime({
      runWorkflow: vi.fn(async () => ({
        status: 'unverified' as const,
        message: '未命中成功标识',
        submitted: true,
        trace: []
      }))
    })
    const result = await runRecipeSteps(
      [
        { type: 'run_workflow', flow: 'checkin' },
        { type: 'wait', ms: 10 }
      ],
      runtime
    )
    expect(result.status).toBe('unverified')
    expect(runtime.runWorkflow).toHaveBeenCalledWith('checkin')
    expect(calls).not.toContain('wait:10')
  })
  it('continues after a completed non-checkin workflow and confirms successful checkin workflows', async () => {
    const { runtime, calls } = createMockRuntime({
      runWorkflow: vi.fn(async (flow) => ({
        status: flow === 'checkin' ? ('success' as const) : ('completed' as const),
        message: flow + '完成',
        submitted: flow === 'checkin',
        trace: []
      }))
    })
    const result = await runRecipeSteps(
      [
        { type: 'run_workflow', flow: 'login' },
        { type: 'run_workflow', flow: 'checkin' },
        { type: 'wait', ms: 5 }
      ],
      runtime
    )
    expect(result.status).toBe('success')
    expect(calls).toContain('wait:5')
  })
  it.each(['success', 'already_signed'] as const)(
    'uses final page evidence for %s',
    async (status) => {
      const { runtime } = createMockRuntime({
        readBodyText: vi
          .fn(async (): Promise<string> => (status === 'success' ? '签到成功' : '今日已签到'))
          .mockResolvedValueOnce('')
      })
      const result = await runRecipeSteps([{ type: 'click', text: '签到' }], runtime, {
        successKeywords: ['签到成功'],
        alreadySignedKeywords: ['今日已签到']
      })
      expect(result.status).toBe(status)
    }
  )

  it.each(['{"success":false,"message":"签到成功 今日已签到"}', '{"message":"失败 签到成功"}'])(
    'prioritizes business failures in HTTP 200 (%s)',
    async (bodyText) => {
      const { runtime } = createMockRuntime({
        fetch: vi.fn(async () => ({ ok: true, status: 200, bodyText }))
      })
      const result = await runRecipeSteps([{ type: 'fetch', url: '/checkin' }], runtime, {
        successKeywords: ['签到成功'],
        alreadySignedKeywords: ['今日已签到'],
        failureKeywords: ['失败']
      })
      expect(result.status).toBe('failed')
    }
  )

  it('does not treat a transport acknowledgement as success or an earlier assertion as final', async () => {
    const { runtime } = createMockRuntime({
      fetch: vi.fn(async () => ({ ok: true, status: 200, bodyText: '{}' })),
      readBodyText: vi.fn(async () => '欢迎')
    })
    expect((await runRecipeSteps([{ type: 'fetch', url: '/checkin' }], runtime)).status).toBe(
      'unverified'
    )
    expect(
      (
        await runRecipeSteps(
          [
            { type: 'assert_text', keywords: ['欢迎'] },
            { type: 'click', text: '签到' }
          ],
          runtime
        )
      ).status
    ).toBe('unverified')
  })

  it('passes the abort signal and does not dispatch another request after cancellation', async () => {
    const controller = new AbortController()
    const { runtime } = createMockRuntime({
      fetch: vi.fn(async () => {
        controller.abort()
        return { ok: true, status: 200, bodyText: '{}' }
      })
    })
    await expect(
      runRecipeSteps(
        [
          { type: 'fetch', url: '/first' },
          { type: 'fetch', url: '/second' }
        ],
        runtime,
        { signal: controller.signal }
      )
    ).rejects.toThrow('CANCELLED')
    expect(runtime.fetch).toHaveBeenCalledTimes(1)
    expect(runtime.fetch).toHaveBeenCalledWith(
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    )
    expect(vi.mocked(runtime.fetch).mock.calls[0][0].signal?.aborted).toBe(true)
  })

  it('uses a configured JSON assertion for the final response', async () => {
    const { runtime } = createMockRuntime({
      fetch: vi.fn(async () => ({ ok: true, status: 200, bodyText: '{"data":{"done":true}}' })),
      readBodyText: vi.fn(async () => '')
    })
    expect(
      (
        await runRecipeSteps([{ type: 'fetch', url: '/checkin' }], runtime, {
          responseAssertion: { jsonPath: 'data.done', equals: true }
        })
      ).status
    ).toBe('success')
  })
  it('executes ordered logout -> login -> goto -> click -> fetch -> assert_text chain', async () => {
    const { runtime, calls } = createMockRuntime()
    const steps: RecipeStep[] = [
      { type: 'logout' },
      { type: 'login' },
      { type: 'goto', url: '/console' },
      { type: 'click', text: '签到' },
      { type: 'fetch', url: '/api/user/checkin', method: 'POST' },
      { type: 'assert_text', keywords: ['签到成功'] }
    ]

    const res = await runRecipeSteps(steps, runtime)
    expect(res.status).toBe('success')
    expect(calls).toEqual([
      'logout',
      'login',
      'goto:/console',
      'click:签到',
      'fetch:POST:/api/user/checkin'
    ])
  })

  it('skips optional click and handles already_signed from fetch response', async () => {
    const { runtime } = createMockRuntime({
      click: vi.fn(async () => ({ clicked: false })),
      fetch: vi.fn(async () => ({ ok: true, status: 200, bodyText: '{"msg":"今日已签到"}' }))
    })
    const steps: RecipeStep[] = [
      { type: 'click', text: '关闭弹窗', optional: true },
      { type: 'fetch', url: '/api/checkin', method: 'POST' }
    ]

    const res = await runRecipeSteps(steps, runtime, { alreadySignedKeywords: ['今日已签到'] })
    expect(res.status).toBe('already_signed')
  })

  it('extracts modal text into a template variable and fills it into an input before confirming', async () => {
    const writeClipboard = vi.fn()
    const { runtime, calls } = createMockRuntime({
      extractText: vi.fn(async (sel) => {
        calls.push(`extract:${sel}`)
        return { found: true, text: '今日签到确认口令' }
      }),
      writeClipboard
    })
    const steps: RecipeStep[] = [
      { type: 'click', text: '签到' },
      { type: 'wait', ms: 400 },
      { type: 'extract_text', selector: '.modal-phrase', saveAs: 'phrase', copyToClipboard: true },
      { type: 'fill', selector: '.modal input', value: '{{phrase}}' },
      { type: 'click', text: '确认' },
      { type: 'assert_text', keywords: ['签到成功'] }
    ]

    const res = await runRecipeSteps(steps, runtime)
    expect(res.status).toBe('success')
    expect(writeClipboard).toHaveBeenCalledWith('今日签到确认口令')
    expect(calls).toEqual([
      'click:签到',
      'wait:400',
      'extract:.modal-phrase',
      'fill:.modal input=今日签到确认口令',
      'click:确认'
    ])
  })

  it('executes preLoginSteps in order, skips optional misses, and returns clear errors on required misses', async () => {
    const clickMock = vi
      .fn()
      .mockResolvedValueOnce({ clicked: false })
      .mockResolvedValueOnce({ clicked: true, matchedLabel: '展开登录方式' })
    const { runtime, calls } = createMockRuntime({
      click: async (sel, text) => {
        calls.push(`click:${sel || text}`)
        return await clickMock(sel, text)
      }
    })
    const steps: PreLoginStep[] = [
      { type: 'click', text: '关闭公告', optional: true },
      { type: 'click', text: '展开登录方式' },
      { type: 'wait', ms: 250 }
    ]

    const ok = await runPreLoginSteps(steps, runtime)
    expect(ok).toEqual({ ok: true })
    expect(calls).toEqual(['click:关闭公告', 'click:展开登录方式', 'wait:250'])

    const failRuntime = createMockRuntime({
      click: vi.fn(async () => ({ clicked: false }))
    }).runtime
    const fail = await runPreLoginSteps([{ type: 'click', selector: '#missing-tab' }], failRuntime)
    expect(fail.ok).toBe(false)
    if (!fail.ok) {
      expect(fail.error).toContain('#missing-tab')
    }
  })
})

describe('guarded replay', () => {
  it('waits for a late unique target and rejects static copy', async () => {
    const click = vi
      .fn()
      .mockResolvedValueOnce({ clicked: false })
      .mockResolvedValue({ clicked: true })
    const { runtime } = createMockRuntime({ click, readBodyText: async () => '规则说明 签到成功' })
    const out = await runRecipeSteps([{ type: 'click', selector: '#x' }], runtime, {
      successKeywords: ['签到成功']
    })
    expect(click).toHaveBeenCalledTimes(2)
    expect(out.status).toBe('unverified')
  })
  it('stops ambiguous optional targets and does not try another button', async () => {
    const { runtime } = createMockRuntime({
      click: async () => ({ clicked: false, ambiguous: true })
    })
    expect(
      (await runRecipeSteps([{ type: 'click', text: '签到', optional: true }], runtime)).status
    ).toBe('need_manual')
  })
  it('stops before clicking on an explicit signed marker', async () => {
    const { runtime } = createMockRuntime({
      extractText: async () => ({ found: true, text: '今日已签' })
    })
    expect(
      (
        await runRecipeSteps(
          [{ type: 'click', text: '签到', signedSelector: '#status' }],
          runtime,
          { alreadySignedKeywords: ['今日已签'] }
        )
      ).status
    ).toBe('already_signed')
    expect(runtime.click).not.toHaveBeenCalled()
  })
})

it('refreshes evidence and signed markers while waiting for delayed buttons', async () => {
  const click = vi
    .fn()
    .mockResolvedValueOnce({ clicked: false })
    .mockResolvedValue({ clicked: true })
  const { runtime } = createMockRuntime({
    click,
    extractText: vi
      .fn()
      .mockResolvedValueOnce({ found: false })
      .mockResolvedValue({ found: true, text: '今日已签' })
  })
  expect(
    await runRecipeSteps([{ type: 'click', text: '签到', signedSelector: '#done' }], runtime, {
      alreadySignedKeywords: ['今日已签']
    })
  ).toMatchObject({ status: 'already_signed' })
  expect(click).toHaveBeenCalledTimes(1)
})
it.each([true, false])(
  'does not accept late static rules or counters as proof (optional %s)',
  async (optional) => {
    let count = 0
    const { runtime } = createMockRuntime({
      click: vi.fn().mockResolvedValueOnce({ clicked: false }).mockResolvedValue({ clicked: true }),
      readBodyText: async () => (!optional && count++ === 0 ? '' : '签到成功规则 ' + count)
    })
    expect(
      (
        await runRecipeSteps([{ type: 'click', text: '签到', optional }], runtime, {
          successKeywords: ['签到成功']
        })
      ).status
    ).toBe('unverified')
  }
)
