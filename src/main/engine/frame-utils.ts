import type { WebContents, WebFrameMain } from 'electron'

export interface ExecutableFrame {
  readonly id: number
  readonly url: string
  readonly name: string
  readonly isMainFrame: boolean
  isDestroyed(): boolean
  readonly detached?: boolean
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>
}

const EXCLUDED_SUBFRAME_PATTERNS = [
  'challenges.cloudflare.com',
  'hcaptcha.com',
  'recaptcha.net',
  'google.com/recaptcha',
  'recaptcha.google.com',
  'geetest.com',
  'arkoselabs.com',
  'funcaptcha.com',
  'googletagmanager.com',
  'doubleclick.net',
  'googlesyndication.com'
]

/**
 * Exclude anti-bot challenge, CAPTCHA, tracker, and browser-internal error subframes
 * from both picker injection and DOM automation.
 */
export function isExcludedSubframeUrl(url: string): boolean {
  const lower = (url || '').trim().toLowerCase()
  if (!lower) return false
  if (
    lower.startsWith('chrome-error://') ||
    lower.startsWith('devtools://') ||
    lower.startsWith('javascript:')
  ) {
    return true
  }
  return EXCLUDED_SUBFRAME_PATTERNS.some((pattern) => lower.includes(pattern))
}

function wrapWebFrameMain(frame: WebFrameMain, isMainFrame: boolean): ExecutableFrame {
  return {
    id: frame.frameTreeNodeId,
    url: frame.url || '',
    name: frame.name || '',
    isMainFrame,
    detached: frame.detached,
    isDestroyed: () => frame.isDestroyed(),
    executeJavaScript: (code: string, userGesture: boolean = true) =>
      frame.executeJavaScript(code, userGesture)
  }
}

/**
 * Return mainFrame followed by all interactable non-CAPTCHA descendant iframes
 * (both same-origin and cross-origin). Gracefully falls back to webContents.executeJavaScript
 * for lightweight unit-test mocks that do not populate `mainFrame`.
 */
export function getInteractableFrames(webContents: WebContents): ExecutableFrame[] {
  try {
    const mainFrame = webContents.mainFrame
    if (mainFrame && Array.isArray(mainFrame.framesInSubtree)) {
      const result: ExecutableFrame[] = []
      const seen = new Set<number>()
      if (!mainFrame.isDestroyed() && !mainFrame.detached) {
        seen.add(mainFrame.frameTreeNodeId)
        result.push(wrapWebFrameMain(mainFrame, true))
      }
      for (const frame of mainFrame.framesInSubtree) {
        if (!frame || frame === mainFrame) continue
        if (frame.isDestroyed() || frame.detached) continue
        if (seen.has(frame.frameTreeNodeId)) continue
        if (isExcludedSubframeUrl(frame.url || '')) continue
        seen.add(frame.frameTreeNodeId)
        result.push(wrapWebFrameMain(frame, false))
      }
      if (result.length > 0) return result
    }
  } catch {
    // fall through to webContents direct fallback
  }

  return [
    {
      id: 0,
      url: typeof webContents.getURL === 'function' ? webContents.getURL() || '' : '',
      name: '',
      isMainFrame: true,
      detached: false,
      isDestroyed: () => (typeof webContents.isDestroyed === 'function' ? webContents.isDestroyed() : false),
      executeJavaScript: (code: string, userGesture: boolean = true) =>
        webContents.executeJavaScript(code, userGesture)
    }
  ]
}

export function getInteractableFramesSignature(webContents: WebContents): string {
  const frames = getInteractableFrames(webContents)
  return frames.map((f) => `${f.id}:${f.url}`).join('|')
}

export async function safeExecuteInFrame<T>(
  frame: ExecutableFrame,
  code: string
): Promise<T | undefined> {
  if (frame.isDestroyed() || frame.detached) return undefined
  try {
    return (await frame.executeJavaScript(code, true)) as T
  } catch {
    return undefined
  }
}
