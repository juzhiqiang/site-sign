import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Pin, X } from 'lucide-react'
import { normalizePromptTags } from '../../../shared/prompt-utils'
import type { PromptItem, PromptUpsertInput, SiteConfig } from '../../../shared/types'

interface PromptEditorDialogProps {
  open: boolean
  editingPrompt: PromptItem | null
  defaultSiteId?: string
  sites: SiteConfig[]
  onClose: () => void
  onSave: (input: PromptUpsertInput) => Promise<void>
}

export function PromptEditorDialog({
  open,
  editingPrompt,
  defaultSiteId,
  sites,
  onClose,
  onSave
}: PromptEditorDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const titleInputRef = useRef<HTMLInputElement>(null)

  const [title, setTitle] = useState(() => editingPrompt?.title ?? '')
  const [content, setContent] = useState(() => editingPrompt?.content ?? '')
  const [tagsText, setTagsText] = useState(() => (editingPrompt?.tags ?? []).join(', '))
  const [pinned, setPinned] = useState(() => Boolean(editingPrompt?.pinned))
  const [siteId, setSiteId] = useState(() => editingPrompt?.siteId ?? defaultSiteId ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open) {
      if (!dialog.open) dialog.showModal()
      requestAnimationFrame(() => titleInputRef.current?.focus())
    } else if (dialog.open) {
      dialog.close()
    }
  }, [open])

  const handleSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    if (saving) return
    const cleanTitle = title.trim()
    const cleanContent = content.trim()
    if (!cleanTitle) {
      setError('请填写提示词标题')
      return
    }
    if (!cleanContent) {
      setError('请填写提示词正文内容')
      return
    }
    setSaving(true)
    setError(null)
    try {
      const tags = normalizePromptTags(tagsText)
      await onSave({
        id: editingPrompt?.id,
        title: cleanTitle,
        content: cleanContent,
        tags: tags.length > 0 ? tags : undefined,
        pinned: pinned || undefined,
        siteId: siteId || undefined
      })
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存提示词失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="prompt-dialog"
      aria-labelledby="prompt-dialog-heading"
      data-testid="prompt-editor-dialog"
      onCancel={(e) => {
        e.preventDefault()
        if (!saving) onClose()
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current && !saving) {
          onClose()
        }
      }}
    >
      {open && (
        <form className="prompt-dialog-form" onSubmit={(e) => void handleSubmit(e)}>
          <div className="prompt-dialog-header">
            <h2 id="prompt-dialog-heading" className="drawer-title">
              {editingPrompt ? '编辑提示词' : '新建提示词'}
            </h2>
            <button
              type="button"
              className="btn-icon-ghost"
              disabled={saving}
              onClick={onClose}
              aria-label="关闭提示词编辑弹窗"
            >
              <X size={16} strokeWidth={1.9} />
            </button>
          </div>

          <div className="prompt-dialog-body">
            <div className="field">
              <label className="field-label" htmlFor="prompt-title">
                提示词标题
              </label>
              <input
                ref={titleInputRef}
                id="prompt-title"
                className="text-input"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例如：代码架构审查、中英技术翻译、周报提炼"
                maxLength={120}
                required
                data-testid="input-prompt-title"
              />
            </div>

            <div className="field">
              <div className="prompt-field-head">
                <label className="field-label" htmlFor="prompt-content">
                  提示词内容（复制给 AI 工具使用）
                </label>
                <span className="field-hint tabular">{content.length} 字</span>
              </div>
              <textarea
                id="prompt-content"
                className="textarea-input prompt-content-textarea"
                rows={9}
                value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder="在这里输入完整提示词、系统角色设定或常用指令模板..."
                required
                data-testid="textarea-prompt-content"
              />
            </div>

            <div className="field-row">
              <div className="field">
                <label className="field-label" htmlFor="prompt-tags">
                  标签（可选，逗号分隔）
                </label>
                <input
                  id="prompt-tags"
                  className="text-input"
                  value={tagsText}
                  onChange={(e) => setTagsText(e.target.value)}
                  placeholder="例如：开发, 翻译, Claude"
                  data-testid="input-prompt-tags"
                />
              </div>

              <div className="field">
                <label className="field-label" htmlFor="prompt-site">
                  关联站点（可选）
                </label>
                <select
                  id="prompt-site"
                  className="select-input"
                  value={siteId}
                  onChange={(e) => setSiteId(e.target.value)}
                  data-testid="select-prompt-site"
                >
                  <option value="">全局通用（不关联站点）</option>
                  {sites.map((site) => (
                    <option key={site.id} value={site.id}>
                      {site.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={pinned}
                onChange={(e) => setPinned(e.target.checked)}
                data-testid="checkbox-prompt-pinned"
              />
              <Pin size={14} strokeWidth={1.9} aria-hidden="true" />
              <span>置顶该提示词（在提示词库顶部优先展示）</span>
            </label>

            {error && (
              <div className="action-banner danger" role="alert">
                <span>{error}</span>
              </div>
            )}
          </div>

          <div className="prompt-dialog-footer">
            <button
              type="button"
              className="btn-secondary"
              disabled={saving}
              onClick={onClose}
            >
              取消
            </button>
            <button
              type="submit"
              className="btn-primary"
              disabled={saving}
              data-testid="btn-save-prompt"
            >
              {saving ? '保存中...' : '保存提示词'}
            </button>
          </div>
        </form>
      )}
    </dialog>
  )
}
