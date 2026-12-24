import { memo } from 'react'
import { Circle, Square, Undo2 } from 'lucide-react'
import type { RecipeStep, SiteConfig } from '../../../shared/types'

function summarizeStep(step: RecipeStep): string {
  if (step.type === 'click') {
    const label = step.text || step.selector || '元素'
    return `点击 ${label.slice(0, 18)}`
  }
  if (step.type === 'fill') {
    return `填写 ${(step.selector || '输入框').slice(0, 18)}`
  }
  if (step.type === 'extract_text') {
    return `提取 ${(step.selector || '文本').slice(0, 18)}`
  }
  if (step.type === 'wait') {
    return `等待 ${step.ms}ms`
  }
  return step.type
}

interface BrowserRecordingBarProps {
  recordingActive: boolean
  recordedSteps: RecipeStep[]
  currentSite?: SiteConfig
  onToggleRecording: (enabled: boolean) => void
  onEditRecording: (action: 'undo' | 'clear') => void
  onSaveRecorded: (target: 'steps' | 'preLoginSteps') => void
}

export const BrowserRecordingBar = memo(function BrowserRecordingBar({
  recordingActive,
  recordedSteps,
  currentSite,
  onToggleRecording,
  onEditRecording,
  onSaveRecorded
}: BrowserRecordingBarProps) {
  return (
    <div className="browser-recording-bar" data-testid="browser-recording-bar">
      <div className="browser-recording-top">
        <div className="browser-recording-info">
          <span
            className={`browser-record-dot${recordingActive ? ' is-live' : ''}`}
            aria-hidden="true"
          />
          <span className="browser-recording-title">
            {recordingActive
              ? `正在录制步骤（已录 ${recordedSteps.length} 步）：请正常点击按钮或输入内容`
              : `录制已暂停（共 ${recordedSteps.length} 步）`}
          </span>
        </div>

        <div className="browser-recording-actions">
          <button
            type="button"
            className="btn-secondary"
            onClick={() => onToggleRecording(!recordingActive)}
            data-testid="btn-record-toggle-state"
          >
            {recordingActive ? (
              <>
                <Square size={12} strokeWidth={2.2} aria-hidden="true" />
                <span>停止录制</span>
              </>
            ) : (
              <>
                <Circle size={12} strokeWidth={2.2} aria-hidden="true" />
                <span>继续录制</span>
              </>
            )}
          </button>
          <button
            type="button"
            className="btn-ghost"
            disabled={recordedSteps.length === 0}
            onClick={() => onEditRecording('undo')}
            data-testid="btn-record-undo"
          >
            <Undo2 size={13} strokeWidth={1.9} aria-hidden="true" />
            <span>撤销</span>
          </button>
          <button
            type="button"
            className="btn-ghost"
            disabled={recordedSteps.length === 0}
            onClick={() => onEditRecording('clear')}
            data-testid="btn-record-clear"
          >
            <span>清空</span>
          </button>
          {currentSite && (
            <>
              {currentSite.checkinRule.mode !== 'manual' && (
                <button
                  type="button"
                  className="btn-primary"
                  disabled={recordedSteps.length === 0}
                  onClick={() => onSaveRecorded('steps')}
                  data-testid="btn-record-save-steps"
                >
                  <span>保存为动作链</span>
                </button>
              )}
              {currentSite.authType !== 'manual' && (
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={recordedSteps.length === 0}
                  onClick={() => onSaveRecorded('preLoginSteps')}
                  data-testid="btn-record-save-prelogin"
                >
                  <span>保存为登录前步骤</span>
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {recordedSteps.length > 0 && (
        <div className="browser-recorded-chips" data-testid="recorded-steps-list">
          {recordedSteps.map((step, idx) => (
            <span key={`${step.type}-${idx}`} className="browser-recorded-chip tabular">
              {idx + 1}. {summarizeStep(step)}
            </span>
          ))}
        </div>
      )}
    </div>
  )
})
