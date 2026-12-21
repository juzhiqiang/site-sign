import { memo, type KeyboardEvent, type RefObject } from 'react'
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react'
import type { EmbeddedBrowserFindState } from '../../../shared/types'

interface BrowserFindBarProps {
  inputRef: RefObject<HTMLInputElement | null>
  findDraft: string
  findState?: EmbeddedBrowserFindState
  onChange: (val: string) => void
  onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => void
  onFindStep: (forward: boolean) => void
  onClose: () => void
}

export const BrowserFindBar = memo(function BrowserFindBar({
  inputRef,
  findDraft,
  findState,
  onChange,
  onKeyDown,
  onFindStep,
  onClose
}: BrowserFindBarProps) {
  return (
    <div className="browser-find-bar" data-testid="browser-find-bar">
      <Search size={14} strokeWidth={1.9} className="browser-find-icon" aria-hidden="true" />
      <input
        ref={inputRef}
        type="text"
        className="browser-find-input"
        value={findDraft}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder="在当前页面查找文本..."
        aria-label="页内查找关键词"
        data-testid="input-browser-find"
      />
      <span className="browser-find-count tabular" data-testid="browser-find-count">
        {findDraft.trim()
          ? `${findState?.activeMatchOrdinal ?? 0} / ${findState?.matches ?? 0}`
          : '输入关键词'}
      </span>
      <button
        type="button"
        className="btn-icon-ghost"
        disabled={!findDraft.trim()}
        onClick={() => onFindStep(false)}
        aria-label="上一个匹配项"
        title="上一个 (Shift+Enter)"
      >
        <ChevronUp size={15} strokeWidth={2} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="btn-icon-ghost"
        disabled={!findDraft.trim()}
        onClick={() => onFindStep(true)}
        aria-label="下一个匹配项"
        title="下一个 (Enter)"
      >
        <ChevronDown size={15} strokeWidth={2} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="btn-icon-ghost"
        onClick={onClose}
        aria-label="关闭页内查找"
        title="关闭 (Esc)"
        data-testid="btn-close-find"
      >
        <X size={14} strokeWidth={2} aria-hidden="true" />
      </button>
    </div>
  )
})
