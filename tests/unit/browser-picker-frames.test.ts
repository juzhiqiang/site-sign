import type { WebContents } from 'electron'
import { expect, it, vi } from 'vitest'
import { EmbeddedBrowserInspector } from '../../src/main/engine/embedded-browser-inspector'
import {
  CLEANUP_PICKER_SCRIPT,
  CLEAR_HIGHLIGHT_SCRIPT,
  PICKER_INJECT_SCRIPT,
  READ_PICKER_STATE_SCRIPT
} from '../../src/main/engine/embedded-browser-scripts'
import { getInteractableFrames } from '../../src/main/engine/frame-utils'

const origin = 'https://site.test'
function inspectorFixture(recordOrigin?: string) {
  const frame = (frameTreeNodeId: number, url: string) => ({
    frameTreeNodeId,
    url,
    isDestroyed: () => false,
    executeJavaScript: vi.fn(async (code: string) => {
      if (code === READ_PICKER_STATE_SCRIPT)
        return {
          payload: { tagName: 'div', text: '', candidates: [], fallbackPath: '#sample' },
          cancelled: false
        }
      if (code.includes('matchCount')) return { matchCount: 1 }
    })
  })
  const main = frame(1, origin)
  const widget = frame(
    2,
    'https://challenges.cloudflare.com/cdn-cgi/challenge-platform/turnstile?test=private'
  )
  const captcha = frame(3, 'https://www.google.com/recaptcha/api2/anchor')
  const wc = {
    mainFrame: Object.assign(main, { framesInSubtree: [main, widget, captcha] }),
    isDestroyed: () => false,
    getURL: () => origin,
    executeJavaScriptInIsolatedWorld: async () => undefined
  } as unknown as WebContents
  const setLastPicked = vi.fn()
  const tab = { webContents: wc, setLastPicked, recordOrigin }
  const inspector = new EmbeddedBrowserInspector({
    getActiveTab: () => tab,
    isVisible: () => false,
    onStateChanged: vi.fn()
  })
  return { inspector, wc, widget, captcha, setLastPicked }
}

it('allows Turnstile manual inspection through injection, polling, cleanup and highlighting', async () => {
  const { inspector, wc, widget, captcha, setLastPicked } = inspectorFixture()
  expect(getInteractableFrames(wc).map((frame) => frame.id)).toEqual([1])
  await inspector.setPickerActive(true)
  await inspector.collectPickedElement()
  const selector = 'iframe[src*="challenges.cloudflare.com"] >>> #sample'
  expect(widget.executeJavaScript).toHaveBeenCalledWith(PICKER_INJECT_SCRIPT, true)
  expect(setLastPicked).toHaveBeenLastCalledWith(
    expect.objectContaining({ selector, inspectionOnly: true })
  )
  expect(widget.executeJavaScript).toHaveBeenCalledWith(CLEANUP_PICKER_SCRIPT, true)
  expect(inspector.isPickerActive()).toBe(false)
  expect(await inspector.highlightSelector(selector)).toMatchObject({ matchCount: 1 })
  await inspector.highlightSelector('')
  expect(widget.executeJavaScript).toHaveBeenLastCalledWith(CLEAR_HIGHLIGHT_SCRIPT, true)
  expect(captcha.executeJavaScript).not.toHaveBeenCalled()
})

it('keeps cross-origin verification out of workflow picking, lessons and recording', async () => {
  for (const lesson of [true, false]) {
    const { inspector, widget } = inspectorFixture(lesson ? origin : undefined)
    await inspector.setPickerActive(true, lesson ? undefined : origin)
    await inspector.collectPickedElement()
    await inspector.setPickerActive(false)
    expect(widget.executeJavaScript).not.toHaveBeenCalled()
    await inspector.setRecordingActive(true)
    await inspector.drainRecordedSteps()
    await inspector.setRecordingActive(false)
    expect(widget.executeJavaScript).not.toHaveBeenCalled()
  }
})
