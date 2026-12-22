export interface AppShutdownDeps {
  stopBackgroundServices: () => void
  cancelOrchestrator: () => void
  waitForOrchestratorIdle: (timeoutMs: number) => Promise<void>
  flushAsync: () => Promise<void>
  flushSync: () => void
  destroyChildResources: () => void
  destroyMainWindow: () => void
  destroyTray: () => void
  quitApp: () => void
  forceExitApp: (code: number) => void
  gracefulIdleTimeoutMs?: number
  forceWindowWaitMs?: number
  flushTimeoutMs?: number
  hardExitFallbackMs?: number
}

export interface AppShutdownCoordinator {
  isQuitting: () => boolean
  requestQuit: () => void
  handleBeforeQuit: (event: { preventDefault: () => void }) => void
}

function runSafe(fn: () => void): void {
  try {
    fn()
  } catch {
    // Cleanup errors must never prevent process exit
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('SHUTDOWN_STEP_TIMEOUT')), timeoutMs)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (err) => {
        clearTimeout(timer)
        reject(err)
      }
    )
  })
}

/**
 * Coordinates graceful-then-forced Electron shutdown so clicking Tray "退出 SiteSign"
 * always terminates the app promptly even when a check-in task, BrowserWindow, renderer,
 * or disk flush is wedged.
 * - First quit request: cancels tasks, waits briefly for clean unwind, destroys wedged child
 *   windows if needed, performs bounded flush with sync fallback, tears down tray + mainWindow,
 *   and schedules a hard app.exit(0) fallback if Electron's native quit stalls.
 * - Second quit request while shutdown is still pending: immediately performs best-effort
 *   sync flush + teardown and calls app.exit(0).
 */
export function createAppShutdownCoordinator(deps: AppShutdownDeps): AppShutdownCoordinator {
  const gracefulIdleTimeoutMs = deps.gracefulIdleTimeoutMs ?? 3_000
  const forceWindowWaitMs = deps.forceWindowWaitMs ?? 500
  const flushTimeoutMs = deps.flushTimeoutMs ?? 3_000
  const hardExitFallbackMs = deps.hardExitFallbackMs ?? 1_500

  let quitting = false
  let quitPending = false
  let quitReady = false
  let forcedExit = false

  const forceQuitNow = (): void => {
    if (forcedExit) return
    forcedExit = true
    quitting = true
    quitReady = true
    runSafe(deps.stopBackgroundServices)
    runSafe(deps.cancelOrchestrator)
    runSafe(deps.flushSync)
    runSafe(deps.destroyChildResources)
    runSafe(deps.destroyTray)
    runSafe(deps.destroyMainWindow)
    runSafe(() => deps.forceExitApp(0))
  }

  const startGracefulShutdown = (): void => {
    if (quitReady) return
    if (quitPending) {
      forceQuitNow()
      return
    }
    quitPending = true
    quitting = true

    runSafe(deps.stopBackgroundServices)
    runSafe(deps.cancelOrchestrator)

    void (async () => {
      try {
        await withTimeout(deps.waitForOrchestratorIdle(gracefulIdleTimeoutMs), gracefulIdleTimeoutMs)
      } catch {
        // Task did not unwind cleanly in time — forcefully destroy child BrowserWindows/views to break any hang
        runSafe(deps.destroyChildResources)
        try {
          await withTimeout(deps.waitForOrchestratorIdle(forceWindowWaitMs), forceWindowWaitMs)
        } catch {
          // Proceed with exit regardless so the user is never trapped
        }
      }

      if (forcedExit) return

      try {
        await withTimeout(deps.flushAsync(), flushTimeoutMs)
      } catch {
        runSafe(deps.flushSync)
      }

      if (forcedExit) return

      runSafe(deps.destroyChildResources)
      runSafe(deps.destroyTray)
      runSafe(deps.destroyMainWindow)

      quitReady = true
      const fallback = setTimeout(() => {
        if (!forcedExit) {
          forcedExit = true
          runSafe(() => deps.forceExitApp(0))
        }
      }, hardExitFallbackMs)
      fallback.unref?.()
      runSafe(deps.quitApp)
    })()
  }

  return {
    isQuitting: () => quitting,
    requestQuit: () => {
      if (quitReady) {
        runSafe(deps.quitApp)
        return
      }
      startGracefulShutdown()
    },
    handleBeforeQuit: (event) => {
      if (quitReady) return
      event.preventDefault()
      startGracefulShutdown()
    }
  }
}
