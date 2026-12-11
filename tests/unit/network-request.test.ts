import { describe, expect, it, vi } from 'vitest'
import { requestWithTimeout } from '../../src/main/session/network-request'
describe('request deadline and cancellation', () => {
  it('never dispatches an already cancelled request', async () => {
    const controller = new AbortController()
    controller.abort()
    const request = vi.fn(async () => 'ok')
    await expect(requestWithTimeout(request, controller.signal)).rejects.toThrow()
    expect(request).not.toHaveBeenCalled()
  })
  it('aborts a hung request at its deadline even if the provider does not reject', async () => {
    vi.useFakeTimers()
    let signal: AbortSignal | undefined
    const pending = requestWithTimeout(
      (received) => {
        signal = received
        return new Promise(() => {})
      },
      undefined,
      50
    )
    const rejected = expect(pending).rejects.toThrow('请求超时')
    await vi.advanceTimersByTimeAsync(50)
    await rejected
    expect(signal?.aborted).toBe(true)
    vi.useRealTimers()
  })
})
