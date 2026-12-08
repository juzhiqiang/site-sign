import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowLeft, Check, ChevronLeft, ChevronRight, RotateCw, X } from 'lucide-react'
import type {
  EmbeddedBrowserBounds,
  EmbeddedBrowserState,
  SiteConfig,
  SiteDailyStatus
} from '../../shared/types'

interface EmbeddedBrowserViewProps {
  browser: EmbeddedBrowserState
  sites: SiteConfig[]
  dailyStatus: Record<string, SiteDailyStatus>
  onBackToSites: () => void
  onSelectSite: (siteId: string) => void
  onNavigate: (url: string) => void
  onAction: (action: 'back' | 'forward' | 'reload') => void
  onClose: () => void
  onMarkManualSigned: (siteId: string) => void
  onBoundsChange: (bounds: EmbeddedBrowserBounds) => void
}

export function EmbeddedBrowserView({
  browser,
  sites,
  dailyStatus,
  onBackToSites,
  onSelectSite,
  onNavigate,
  onAction,
  onClose,
  onMarkManualSigned,
  onBoundsChange
}: EmbeddedBrowserViewProps) {
  const stageRef = useRef<HTMLDivElement>(null)
  const [urlDraft, setUrlDraft] = useState<{ base: string; value: string } | null>(null)
  const urlInput = urlDraft && urlDraft.base === browser.url ? urlDraft.value : browser.url

  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return

    let rafId = 0
    const syncBounds = (): void => {
      cancelAnimationFrame(rafId)
      rafId = requestAnimationFrame(() => {
        const rect = stage.getBoundingClientRect()
        onBoundsChange({
          x: rect.left,
          y: rect.top,
          width: rect.width,
          height: rect.height
        })
      })
    }

    syncBounds()
    const observer = new ResizeObserver(syncBounds)
    observer.observe(stage)
    window.addEventListener('resize', syncBounds)

    return () => {
      cancelAnimationFrame(rafId)
      observer.disconnect()
      window.removeEventListener('resize', syncBounds)
    }
  }, [onBoundsChange])

  const currentSite = sites.find((s) => s.id === browser.siteId)
  const currentStatus = browser.siteId ? dailyStatus[browser.siteId]?.status : undefined
  const isManualPending =
    (currentSite?.authType === 'manual' ||
      currentSite?.checkinRule.mode === 'manual' ||
      currentStatus === 'need_manual') &&
    currentStatus !== 'success' &&
    currentStatus !== 'already_signed'

  const handleSubmitUrl = (e: FormEvent): void => {
    e.preventDefault()
    if (urlInput.trim()) {
      onNavigate(urlInput.trim())
    }
  }

  return (
    <main className="browser-workspace" data-testid="embedded-browser-view">
      <div className="browser-shell">
        <div className="browser-toolbar">
          <div className="browser-toolbar-left">
            <button
              type="button"
              className="btn-ghost"
              onClick={onBackToSites}
              data-testid="btn-browser-back-list"
            >
              <ArrowLeft size={15} strokeWidth={1.9} />
              <span>返回列表</span>
            </button>

            <span className="browser-sep" aria-hidden="true" />

            <button
              type="button"
              className="btn-icon-ghost"
              disabled={!browser.canGoBack}
              onClick={() => onAction('back')}
              aria-label="后退"
              title="后退"
            >
              <ChevronLeft size={16} strokeWidth={1.9} />
            </button>
            <button
              type="button"
              className="btn-icon-ghost"
              disabled={!browser.canGoForward}
              onClick={() => onAction('forward')}
              aria-label="前进"
              title="前进"
            >
              <ChevronRight size={16} strokeWidth={1.9} />
            </button>
            <button
              type="button"
              className="btn-icon-ghost"
              onClick={() => onAction('reload')}
              aria-label="刷新页面"
              title="刷新页面"
            >
              <RotateCw size={14} strokeWidth={1.9} className={browser.loading ? 'spin' : undefined} />
            </button>
          </div>

          <form className="browser-address-form" onSubmit={handleSubmitUrl}>
            <input
              type="text"
              className="browser-address-input"
              value={urlInput}
              onChange={(e) => setUrlDraft({ base: browser.url, value: e.target.value })}
              aria-label="站点地址栏"
              data-testid="embedded-browser-url"
            />
          </form>

          <div className="browser-toolbar-right">
            {sites.length > 0 && (
              <select
                className="browser-site-select"
                value={browser.siteId ?? ''}
                onChange={(e) => {
                  if (e.target.value) onSelectSite(e.target.value)
                }}
                aria-label="切换内置浏览站点"
              >
                {sites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            )}

            {isManualPending && browser.siteId && (
              <button
                type="button"
                className="btn-primary"
                onClick={() => onMarkManualSigned(browser.siteId!)}
                data-testid="btn-browser-mark-signed"
              >
                <Check size={14} strokeWidth={2.2} />
                <span>标记已签</span>
              </button>
            )}

            <button
              type="button"
              className="btn-icon-ghost"
              onClick={onClose}
              aria-label="关闭内置浏览"
              title="关闭内置浏览"
              data-testid="btn-browser-close"
            >
              <X size={16} strokeWidth={1.9} />
            </button>
          </div>
        </div>

        <div
          ref={stageRef}
          className="embedded-browser-stage"
          data-testid="embedded-browser-stage"
        />
      </div>
    </main>
  )
}
