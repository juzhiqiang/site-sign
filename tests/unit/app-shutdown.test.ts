import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAppShutdownCoordinator, type AppShutdownDeps } from '../../src/main/utils/app-shutdown'

function makeDeps(overrides: Partial<AppShutdownDeps> = {}) {
  const deps: AppShutdownDeps = {
    stopBackgroundServices: vi.fn(),
    cancelOrchestrator: vi.fn(),
    waitForOrchestratorIdle: vi.fn(async () => {}),
    flushAsync: vi.fn(async () => {}),
    flushSync: vi.fn(),
    destroyChildResources: vi.fn(),
    destroyMainWindow: vi.fn(),
    destroyTray: vi.fn(),
    quitApp: vi.fn(),
    forceExitApp: vi.fn(),
    gracefulIdleTimeoutMs: 200,
    forceWindowWaitMs: 50,
    flushTimeoutMs: 200,
    hardExitFallbackMs: 300,
    ...overrides
  }
  return deps
}

afterEach(() => {
  vi.useRealTimers()
})

describe('createAppShutdownCoordinator', () => {
  it('completes graceful shutdown cleanly when tasks stop promptly', async () => {
    const deps = makeDeps()
    const coordinator = createAppShutdownCoordinator(deps)
    const preventDefault = vi.fn()

    coordinator.handleBeforeQuit({ preventDefault })
    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(coordinator.isQuitting()).toBe(true)

    await vi.waitFor(() => expect(deps.quitApp).toHaveBeenCalledTimes(1))
    expect(deps.stopBackgroundServices).toHaveBeenCalledTimes(1)
    expect(deps.cancelOrchestrator).toHaveBeenCalledTimes(1)
    expect(deps.flushAsync).toHaveBeenCalledTimes(1)
    expect(deps.destroyChildResources).toHaveBeenCalled()
    expect(deps.destroyTray).toHaveBeenCalledTimes(1)
    expect(deps.destroyMainWindow).toHaveBeenCalledTimes(1)

    // Re-entrant before-quit once quitReady is true must NOT preventDefault again
    const secondPrevent = vi.fn()
    coordinator.handleBeforeQuit({ preventDefault: secondPrevent })
    expect(secondPrevent).not.toHaveBeenCalled()
  })

  it('destroys wedged windows and still quits when a task hangs indefinitely', async () => {
    vi.useFakeTimers()
    const deps = makeDeps({
      waitForOrchestratorIdle: vi.fn(
        (timeoutMs: number) =>
          new Promise<void>((_resolve, reject) => {
            setTimeout(() => reject(new Error('timeout')), timeoutMs)
          })
      )
    })
    const coordinator = createAppShutdownCoordinator(deps)

    coordinator.requestQuit()
    expect(deps.cancelOrchestrator).toHaveBeenCalledTimes(1)

    // Advance past gracefulIdleTimeoutMs (200ms) + forceWindowWaitMs (50ms)
    await vi.advanceTimersByTimeAsync(260)

    expect(deps.destroyChildResources).toHaveBeenCalled()
    expect(deps.flushAsync).toHaveBeenCalledTimes(1)
    expect(deps.destroyTray).toHaveBeenCalledTimes(1)
    expect(deps.destroyMainWindow).toHaveBeenCalledTimes(1)
    expect(deps.quitApp).toHaveBeenCalledTimes(1)

    // If Electron's app.quit() itself stalls, hard exit fallback guarantees termination
    await vi.advanceTimersByTimeAsync(310)
    expect(deps.forceExitApp).toHaveBeenCalledWith(0)
  })

  it('falls back to flushSync and still quits when flushAsync hangs or throws', async () => {
    vi.useFakeTimers()
    const deps = makeDeps({
      flushAsync: vi.fn(() => new Promise<void>(() => {}))
    })
    const coordinator = createAppShutdownCoordinator(deps)

    coordinator.requestQuit()
    await vi.advanceTimersByTimeAsync(210)

    expect(deps.flushSync).toHaveBeenCalledTimes(1)
    expect(deps.destroyTray).toHaveBeenCalledTimes(1)
    expect(deps.destroyMainWindow).toHaveBeenCalledTimes(1)
    expect(deps.quitApp).toHaveBeenCalledTimes(1)
  })

  it('force-exits immediately on a second tray quit click while graceful shutdown is still pending', async () => {
    const deps = makeDeps({
      waitForOrchestratorIdle: vi.fn(() => new Promise<void>(() => {}))
    })
    const coordinator = createAppShutdownCoordinator(deps)

    // First click starts graceful shutdown (currently waiting on hung task)
    coordinator.requestQuit()
    expect(deps.forceExitApp).not.toHaveBeenCalled()

    // Second click on tray "退出 SiteSign" immediately force-quits without waiting
    coordinator.requestQuit()
    expect(deps.flushSync).toHaveBeenCalledTimes(1)
    expect(deps.destroyChildResources).toHaveBeenCalled()
    expect(deps.destroyTray).toHaveBeenCalledTimes(1)
    expect(deps.destroyMainWindow).toHaveBeenCalledTimes(1)
    expect(deps.forceExitApp).toHaveBeenCalledWith(0)
  })

  it('still quits even if destroying a wedged window throws synchronously', async () => {
    const deps = makeDeps({
      destroyChildResources: vi.fn(() => {
        throw new Error('window already dead')
      })
    })
    const coordinator = createAppShutdownCoordinator(deps)

    coordinator.requestQuit()
    await vi.waitFor(() => expect(deps.quitApp).toHaveBeenCalledTimes(1))
    expect(deps.destroyTray).toHaveBeenCalledTimes(1)
    expect(deps.destroyMainWindow).toHaveBeenCalledTimes(1)
  })
})
