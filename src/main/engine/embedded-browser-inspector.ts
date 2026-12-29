import { isWorkflowPage } from '../../shared/workflow-origin'
import type { WebContents, WebFrameMain } from 'electron'
import { lessonUrl } from '../../shared/guided'
import { appendRecordedStep } from '../../shared/embedded-browser-utils'
import {
  applyIframePrefixToPickedPayload,
  buildIframeSelectorPrefix,
  buildPickedElementResult,
  orderFramesForSelector,
  parseIframeSelector,
  type RawPickedElementPayload
} from '../../shared/selector-utils'
import type { PickedElementResult, RecipeStep, SelectorHighlightResult } from '../../shared/types'
import {
  buildHighlightSelectorScript,
  CLEANUP_PICKER_SCRIPT,
  CLEANUP_RECORDER_SCRIPT,
  CLEAR_HIGHLIGHT_SCRIPT,
  DRAIN_RECORDED_QUEUE_SCRIPT,
  EMBEDDED_ISOLATED_WORLD_ID,
  PICKER_INJECT_SCRIPT,
  READ_PICKER_STATE_SCRIPT,
  buildRecorderScript
} from './embedded-browser-scripts'
import {
  getInteractableFrames,
  isVerificationFrame,
  safeExecuteInFrame,
  type ExecutableFrame
} from './frame-utils'

interface RawRecordedEvent {
  action: 'click' | 'fill'
  payload: RawPickedElementPayload
  value?: string
}

export interface InspectorTargetTab {
  recordOrigin?: string
  webContents: WebContents
  setLastPicked: (picked: PickedElementResult | undefined) => void
}

export class EmbeddedBrowserInspector {
  private workflowOrigin?: string
  private pickerActive = false
  private recordingActive = false
  private recordingStartUrl?: string
  private recordingOwner?: WebContents
  private recordedSteps: RecipeStep[] = []
  private interactivePollTimer: NodeJS.Timeout | null = null
  private collectingPicker = false
  private drainingRecorder = false

  private readonly getActiveTab: () => InspectorTargetTab | undefined
  private readonly isVisible: () => boolean
  private readonly onStateChanged: () => void

  constructor(params: {
    getActiveTab: () => InspectorTargetTab | undefined
    isVisible: () => boolean
    onStateChanged: () => void
  }) {
    this.getActiveTab = params.getActiveTab
    this.isVisible = params.isVisible
    this.onStateChanged = params.onStateChanged
  }

  isPickerActive(): boolean {
    return this.pickerActive
  }

  isRecordingActive(): boolean {
    return this.recordingActive
  }

  getRecordingStartUrl(): string | undefined {
    return this.recordingOwner === this.getActiveTab()?.webContents
      ? this.recordingStartUrl
      : undefined
  }

  getRecordedSteps(): RecipeStep[] | undefined {
    if (this.recordingOwner !== this.getActiveTab()?.webContents) return
    return this.recordingActive || this.recordedSteps.length > 0
      ? [...this.recordedSteps]
      : undefined
  }

  private allowed(tab: InspectorTargetTab, frameUrl: string): boolean {
    if (this.workflowOrigin) {
      return (
        isWorkflowPage(this.workflowOrigin, tab.webContents.getURL()) &&
        isWorkflowPage(this.workflowOrigin, frameUrl)
      )
    }
    return (
      !tab.recordOrigin ||
      Boolean(
        lessonUrl(tab.webContents.getURL(), tab.recordOrigin) &&
        lessonUrl(frameUrl, tab.recordOrigin)
      )
    )
  }

  // Console notifications only prioritize an eligible frame. They must never
  // add a frame the picker or recorder would have excluded during polling.
  private frames(wc: WebContents, inspect: boolean, source?: WebFrameMain) {
    const inspection = inspect && !this.workflowOrigin && !this.getActiveTab()?.recordOrigin
    const frames = getInteractableFrames(wc, inspection ? 'inspection' : 'automation')
    if (source && !source.isDestroyed() && !source.detached) {
      const index = frames.findIndex((f) => f.id === source.frameTreeNodeId)
      if (index > 0) frames.unshift(...frames.splice(index, 1))
    }
    return frames
  }

  private async execInFrame<T>(
    wc: WebContents,
    frame: ExecutableFrame,
    code: string
  ): Promise<T | undefined> {
    if (wc.isDestroyed()) return undefined
    if (frame.isMainFrame) {
      try {
        return (await wc.executeJavaScriptInIsolatedWorld(
          EMBEDDED_ISOLATED_WORLD_ID,
          [{ code }],
          true
        )) as T
      } catch {
        return await safeExecuteInFrame<T>(frame, code)
      }
    }
    return await safeExecuteInFrame<T>(frame, code)
  }

  private async runOnAllFrames(
    wc: WebContents,
    script: string,
    scope?: InspectorTargetTab
  ): Promise<void> {
    if (wc.isDestroyed()) return
    const inspect =
      script === PICKER_INJECT_SCRIPT ||
      script === CLEANUP_PICKER_SCRIPT ||
      script === CLEAR_HIGHLIGHT_SCRIPT
    const frames = this.frames(wc, inspect).filter((f) => !scope || this.allowed(scope, f.url))
    // The frame can navigate after enumeration but before script execution.
    const code =
      scope && this.workflowOrigin
        ? `if (location.origin === ${JSON.stringify(this.workflowOrigin)}) { ${script} }`
        : script
    await Promise.all(frames.map((frame) => this.execInFrame(wc, frame, code)))
  }

  async injectActiveOverlays(wc: WebContents): Promise<void> {
    const tab = this.getActiveTab()
    if (tab?.webContents !== wc) return
    if (this.workflowOrigin && !this.allowed(tab, wc.getURL())) {
      if (this.pickerActive) this.cancelPickerFromPage(wc)
      if (this.recordingActive) await this.setRecordingActive(false)
      return
    }
    if (this.pickerActive) await this.runOnAllFrames(wc, PICKER_INJECT_SCRIPT, tab)
    if (this.recordingActive && this.recordingOwner === wc)
      await this.runOnAllFrames(
        wc,
        buildRecorderScript(!!tab.recordOrigin || !!this.workflowOrigin),
        tab
      )
  }

  async cleanupOnTabSwitch(wc: WebContents): Promise<void> {
    if (this.pickerActive) {
      this.pickerActive = false
      await this.runOnAllFrames(wc, CLEANUP_PICKER_SCRIPT)
    }
    if (this.recordingActive) {
      this.recordingActive = false
      await this.runOnAllFrames(wc, CLEANUP_RECORDER_SCRIPT)
    }
    await this.runOnAllFrames(wc, CLEAR_HIGHLIGHT_SCRIPT)
  }

  updatePoller(): void {
    const shouldPoll =
      this.isVisible() &&
      (this.pickerActive || this.recordingActive) &&
      Boolean(this.getActiveTab())
    if (shouldPoll && !this.interactivePollTimer) {
      // console-message sentinels deliver instant notifications; this timer only acts as an isolated-world fallback.
      this.interactivePollTimer = setInterval(() => {
        if (this.pickerActive) {
          void this.collectPickedElement()
        }
        if (this.recordingActive) {
          void this.drainRecordedSteps()
        }
      }, 400)
    } else if (!shouldPoll && this.interactivePollTimer) {
      clearInterval(this.interactivePollTimer)
      this.interactivePollTimer = null
    }
  }

  async highlightSelector(rawSelector: string): Promise<SelectorHighlightResult> {
    const tab = this.getActiveTab()
    const clean = (rawSelector || '').trim()
    if (!tab || tab.webContents.isDestroyed()) {
      return { selector: clean, matchCount: 0, frameCount: 0 }
    }
    if (!clean) {
      await this.runOnAllFrames(tab.webContents, CLEAR_HIGHLIGHT_SCRIPT)
      return { selector: '', matchCount: 0, frameCount: 0 }
    }

    const wc = tab.webContents
    const parsed = parseIframeSelector(clean)
    const allFrames = this.frames(wc, true)
    const targetFrames = orderFramesForSelector(allFrames, parsed).filter(
      (frame) =>
        frame.isMainFrame ||
        !isVerificationFrame(frame.url) ||
        parsed.frameUrlHints.includes(new URL(frame.url).host)
    )
    const targetSet = new Set(targetFrames)

    await Promise.all(
      allFrames
        .filter((f) => !targetSet.has(f))
        .map((f) => this.execInFrame(wc, f, CLEAR_HIGHLIGHT_SCRIPT))
    )

    const highlightScript = buildHighlightSelectorScript(parsed.innerSelector)
    let totalMatches = 0
    let matchedFrames = 0
    let firstError: string | undefined

    const results = await Promise.all(
      targetFrames.map((frame) =>
        this.execInFrame<{ matchCount?: number; error?: string }>(wc, frame, highlightScript)
      )
    )
    for (const res of results) {
      if (!res) continue
      if (res.error && !firstError) firstError = res.error
      if (typeof res.matchCount === 'number' && res.matchCount > 0) {
        totalMatches += res.matchCount
        matchedFrames += 1
      }
    }

    return {
      selector: clean,
      matchCount: totalMatches,
      frameCount: matchedFrames,
      error: firstError
    }
  }

  private pickedElement(
    raw: RawPickedElementPayload,
    mainUrl: string,
    subframe?: { url: string; name: string }
  ) {
    if (!subframe) return buildPickedElementResult(raw)
    const prefix = this.workflowOrigin
      ? raw.workflowFramePrefix
      : buildIframeSelectorPrefix(subframe.url, mainUrl, subframe.name)
    if (!prefix) return
    const picked = buildPickedElementResult(applyIframePrefixToPickedPayload(raw, prefix))
    if (isVerificationFrame(subframe.url)) {
      picked.inspectionOnly = true
      picked.warning = '验证组件仅供手动检查。请手动完成验证后，在流程中标记本站的结果元素。'
    }
    return picked
  }

  async collectPickedElement(sourceFrame?: WebFrameMain): Promise<void> {
    if (this.collectingPicker) return
    const tab = this.getActiveTab()
    if (!tab || tab.webContents.isDestroyed() || !this.pickerActive) return

    this.collectingPicker = true
    try {
      const wc = tab.webContents
      const mainFrame = wc.mainFrame
      const mainFrameUrl = mainFrame?.url || wc.getURL() || ''
      let raw: RawPickedElementPayload | null = null
      let cancelled = false
      let subframe: { url: string; name: string } | undefined

      for (const frame of this.frames(wc, true, sourceFrame)) {
        if (!this.allowed(tab, frame.url)) continue
        const res = await this.execInFrame<{
          payload: RawPickedElementPayload | null
          cancelled: boolean
        }>(wc, frame, READ_PICKER_STATE_SCRIPT)
        if (res?.payload) {
          raw = res.payload
          if (!frame.isMainFrame) subframe = frame
          break
        }
        if (res?.cancelled) {
          cancelled = true
          break
        }
      }

      if (!raw && !cancelled) return

      await this.runOnAllFrames(wc, CLEANUP_PICKER_SCRIPT)
      this.pickerActive = false
      this.updatePoller()

      if (cancelled || !raw || !this.allowed(tab, mainFrameUrl)) {
        this.onStateChanged()
        return
      }

      tab.setLastPicked(this.pickedElement(raw, mainFrameUrl, subframe))
      this.onStateChanged()
    } catch {
      this.pickerActive = false
      this.updatePoller()
      await this.runOnAllFrames(tab.webContents, CLEANUP_PICKER_SCRIPT)
      this.onStateChanged()
    } finally {
      this.collectingPicker = false
    }
  }

  cancelPickerFromPage(wc: WebContents): void {
    if (!this.pickerActive) return
    this.pickerActive = false
    void this.runOnAllFrames(wc, CLEANUP_PICKER_SCRIPT)
    this.updatePoller()
    this.onStateChanged()
  }

  async drainRecordedSteps(sourceFrame?: WebFrameMain): Promise<void> {
    if (this.drainingRecorder) return
    const tab = this.getActiveTab()
    if (!tab || tab.webContents.isDestroyed() || !this.recordingActive) return

    this.drainingRecorder = true
    try {
      const wc = tab.webContents
      const mainFrame = wc.mainFrame
      const mainFrameUrl = mainFrame?.url || wc.getURL() || ''
      const frames = this.frames(wc, false, sourceFrame)

      let added = false
      for (const frame of frames) {
        if (!this.allowed(tab, frame.url)) continue
        const events = await this.execInFrame<RawRecordedEvent[]>(
          wc,
          frame,
          DRAIN_RECORDED_QUEUE_SCRIPT
        )
        if (wc !== this.recordingOwner || wc !== this.getActiveTab()?.webContents) return
        if (!Array.isArray(events) || events.length === 0) continue

        for (const ev of events) {
          if (
            !ev ||
            !ev.payload ||
            ((tab.recordOrigin || this.workflowOrigin) && ev.action !== 'click')
          )
            continue
          const picked = this.pickedElement(
            ev.payload,
            mainFrameUrl,
            frame.isMainFrame ? undefined : frame
          )
          if (!picked) continue
          const step: RecipeStep =
            ev.action === 'fill'
              ? {
                  type: 'fill',
                  selector: picked.selector,
                  value: ev.value ?? ''
                }
              : picked.text && picked.text.length <= 24
                ? {
                    type: 'click',
                    alternatives: picked.alternatives.slice(0, 4),
                    selector: picked.selector,
                    text: picked.text
                  }
                : {
                    type: 'click',
                    alternatives: picked.alternatives.slice(0, 4),
                    selector: picked.selector
                  }
          this.recordedSteps = appendRecordedStep(this.recordedSteps, step)
          added = true
        }
      }

      if (added) {
        this.onStateChanged()
      }
    } finally {
      this.drainingRecorder = false
    }
  }

  async setPickerActive(enabled: boolean, workflowOrigin?: string): Promise<void> {
    const tab = this.getActiveTab()
    if (!tab || tab.webContents.isDestroyed()) {
      this.pickerActive = false
      this.updatePoller()
      this.onStateChanged()
      return
    }
    if (enabled) {
      this.workflowOrigin = workflowOrigin
      if (!this.allowed(tab, tab.webContents.getURL())) throw new Error('请返回本站再拾取')
      if (this.recordingActive) {
        this.recordingActive = false
        await this.runOnAllFrames(tab.webContents, CLEANUP_RECORDER_SCRIPT)
      }
      await this.runOnAllFrames(tab.webContents, CLEAR_HIGHLIGHT_SCRIPT)
      this.pickerActive = true
      tab.setLastPicked(undefined)
      await this.runOnAllFrames(tab.webContents, PICKER_INJECT_SCRIPT, tab)
      this.updatePoller()
      this.onStateChanged()
    } else {
      this.pickerActive = false
      tab.setLastPicked(undefined)
      this.updatePoller()
      await this.runOnAllFrames(tab.webContents, CLEANUP_PICKER_SCRIPT)
      await this.runOnAllFrames(tab.webContents, CLEAR_HIGHLIGHT_SCRIPT)
      this.onStateChanged()
    }
  }

  async setRecordingActive(enabled: boolean, workflowOrigin?: string): Promise<void> {
    const tab = this.getActiveTab()
    if (!tab || tab.webContents.isDestroyed()) {
      this.recordingActive = false
      this.updatePoller()
      this.onStateChanged()
      return
    }
    if (enabled) {
      const start = tab.recordOrigin
        ? lessonUrl(tab.webContents.getURL(), tab.recordOrigin)
        : undefined
      if (tab.recordOrigin && !start) throw new Error('请返回本站签到页再开始演示')
      if (this.pickerActive) {
        this.pickerActive = false
        await this.runOnAllFrames(tab.webContents, CLEANUP_PICKER_SCRIPT)
      }
      await this.runOnAllFrames(tab.webContents, CLEAR_HIGHLIGHT_SCRIPT)
      this.workflowOrigin = workflowOrigin
      this.recordingActive = true
      if (this.recordingOwner !== tab.webContents) this.recordedSteps = []
      if (!this.recordedSteps.length) this.recordingStartUrl = start
      this.recordingOwner = tab.webContents
      await this.runOnAllFrames(
        tab.webContents,
        buildRecorderScript(!!tab.recordOrigin || !!this.workflowOrigin),
        tab
      )
      this.updatePoller()
      this.onStateChanged()
    } else {
      await this.drainRecordedSteps()
      this.recordingActive = false
      this.updatePoller()
      await this.runOnAllFrames(tab.webContents, CLEANUP_RECORDER_SCRIPT)
      this.onStateChanged()
    }
  }

  editRecording(action: 'undo' | 'clear'): void {
    this.recordedSteps = action === 'undo' ? this.recordedSteps.slice(0, -1) : []
    this.onStateChanged()
  }

  reset(clearSteps: boolean): void {
    if (this.interactivePollTimer) {
      clearInterval(this.interactivePollTimer)
      this.interactivePollTimer = null
    }
    this.workflowOrigin = undefined
    this.pickerActive = false
    this.recordingActive = false
    if (clearSteps) {
      this.recordingOwner = undefined
      this.recordingStartUrl = undefined
      this.recordedSteps = []
    }
  }
}
