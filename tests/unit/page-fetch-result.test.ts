import vm from 'node:vm'
import type { BrowserWindow } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { executePageContextFetch } from '../../src/main/engine/dom-helpers'

function page(fetch: typeof globalThis.fetch) {
  const context = vm.createContext({
    fetch,
    AbortController,
    setTimeout,
    clearTimeout,
    localStorage: { getItem: () => null }
  })
  const executeJavaScript = vi.fn((script: string) =>
    Promise.resolve(vm.runInContext(script, context))
  )
  return {
    win: {
      isDestroyed: () => false,
      webContents: { executeJavaScript }
    } as unknown as BrowserWindow,
    executeJavaScript
  }
}

afterEach(() => vi.useRealTimers())

describe('page fetch cancellation and deadline', () => {
  it('keeps the original API working', async () => {
    const fetch = vi.fn(async () => new Response('{"success":true}'))
    const { win } = page(fetch)
    expect(await executePageContextFetch(win, { url: '/checkin', method: 'POST' })).toMatchObject({
      ok: true,
      status: 200
    })
  })
  it('returns the full JSON body for assertions past the former 4000-character limit', async () => {
    const body = JSON.stringify({ padding: 'x'.repeat(4100), done: true })
    const { win } = page(vi.fn(async () => new Response(body)))
    expect((await executePageContextFetch(win, { url: '/checkin', method: 'POST' })).bodyText).toBe(
      body
    )
  })
  it('cancels overlapping requests independently and cleans the completed request registry', async () => {
    const controller = new AbortController()
    const signals: AbortSignal[] = []
    const fetch = vi.fn((_url, init) => {
      signals.push(init!.signal!)
      return signals.length === 1
        ? new Promise<Response>(() => {})
        : Promise.resolve(new Response('{}'))
    })
    const { win, executeJavaScript } = page(fetch)
    const first = executePageContextFetch(win, {
      url: '/first',
      method: 'POST',
      signal: controller.signal
    })
    const rejected = expect(first).rejects.toThrow('CANCELLED')
    expect((await executePageContextFetch(win, { url: '/second', method: 'GET' })).ok).toBe(true)
    controller.abort()
    await rejected
    expect(signals.map((signal) => signal.aborted)).toEqual([true, false])
    expect(await executeJavaScript('globalThis.__siteSignFetchRequests.size')).toBe(1)
  })
  it('includes a stalled response body within the page fetch deadline', async () => {
    vi.useFakeTimers()
    const fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: () => new Promise<string>(() => {})
    }))
    const { win } = page(fetch as unknown as typeof globalThis.fetch)
    const pending = executePageContextFetch(win, { url: '/checkin', method: 'POST', timeoutMs: 20 })
    const result = expect(pending).resolves.toMatchObject({ status: 0, error: 'REQUEST_TIMEOUT' })
    await vi.advanceTimersByTimeAsync(20)
    await result
  })
  it('does not execute page JS or dispatch fetch when already cancelled', async () => {
    const controller = new AbortController()
    controller.abort()
    const fetch = vi.fn()
    const { win, executeJavaScript } = page(fetch)
    await expect(
      executePageContextFetch(win, { url: '/checkin', method: 'POST', signal: controller.signal })
    ).rejects.toThrow('CANCELLED')
    expect(executeJavaScript).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })
  it('prevents dispatch when cancellation arrives before the first page script executes', async () => {
    const controller = new AbortController()
    const fetch = vi.fn()
    const { win, executeJavaScript } = page(fetch)
    const execute = executeJavaScript.getMockImplementation()!
    let resume: (() => void) | undefined
    executeJavaScript.mockImplementationOnce(
      (script) =>
        new Promise((resolve) => {
          resume = () => resolve(execute(script))
        })
    )
    const pending = executePageContextFetch(win, {
      url: '/checkin',
      method: 'POST',
      signal: controller.signal
    })
    const result = expect(pending).rejects.toThrow('CANCELLED')
    controller.abort()
    await result
    resume!()
    await Promise.resolve()
    expect(fetch).not.toHaveBeenCalled()
    expect(await executeJavaScript('globalThis.__siteSignFetchRequests.size')).toBe(0)
  })
  it('aborts the actual page controller through a second JS execution', async () => {
    const controller = new AbortController()
    let pageSignal: AbortSignal | undefined
    const fetch = vi.fn((_url, init) => {
      pageSignal = init?.signal ?? undefined
      return new Promise<Response>((_resolve, reject) =>
        pageSignal?.addEventListener('abort', () => reject(new Error('aborted')))
      )
    })
    const { win, executeJavaScript } = page(fetch)
    const pending = executePageContextFetch(win, {
      url: '/checkin',
      method: 'POST',
      signal: controller.signal
    })
    const rejection = expect(pending).rejects.toThrow('CANCELLED')
    controller.abort()
    await rejection
    expect(pageSignal?.aborted).toBe(true)
    expect(executeJavaScript).toHaveBeenCalledTimes(2)
  })
  it.each([undefined, 12])(
    'bounds a stalled page fetch with its own deadline (%s)',
    async (timeoutMs) => {
      vi.useFakeTimers()
      let pageSignal: AbortSignal | undefined
      const fetch = vi.fn((_url, init) => {
        pageSignal = init?.signal ?? undefined
        return new Promise<Response>(() => {})
      })
      const { win } = page(fetch)
      const pending = executePageContextFetch(win, { url: '/checkin', method: 'POST', timeoutMs })
      const result = expect(pending).resolves.toMatchObject({
        ok: false,
        status: 0,
        error: 'REQUEST_TIMEOUT'
      })
      await vi.advanceTimersByTimeAsync(timeoutMs ?? 30_000)
      await result
      expect(pageSignal?.aborted).toBe(true)
      expect(vi.getTimerCount()).toBe(0)
    }
  )
})
