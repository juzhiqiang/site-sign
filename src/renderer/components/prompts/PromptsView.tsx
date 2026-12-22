import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, Copy, MessageSquareText, Pencil, Pin, Plus, Search, Trash2, X } from 'lucide-react'
import {
  collectPromptTags,
  matchesPromptSearch,
  sortPrompts
} from '../../../shared/prompt-utils'
import type { PromptItem, PromptUpsertInput, SiteConfig } from '../../../shared/types'

type PromptScopeFilter = 'all' | 'global' | 'pinned' | `tag:${string}`

interface PromptsViewProps {
  prompts: PromptItem[]
  sites: SiteConfig[]
  onCreatePrompt: () => void
  onEditPrompt: (prompt: PromptItem) => void
  onUpsertPrompt: (input: PromptUpsertInput) => Promise<PromptItem>
  onDeletePrompt: (promptId: string) => Promise<void>
}

export function PromptsView({
  prompts,
  sites,
  onCreatePrompt,
  onEditPrompt,
  onUpsertPrompt,
  onDeletePrompt
}: PromptsViewProps) {
  const [searchQuery, setSearchQuery] = useState('')
  const [scopeFilter, setScopeFilter] = useState<PromptScopeFilter>('all')
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [copyError, setCopyError] = useState<string | null>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const copyTimerRef = useRef<number | null>(null)

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        searchInputRef.current?.focus()
        searchInputRef.current?.select()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
    },
    []
  )

  const siteNameById = useMemo(() => new Map(sites.map((s) => [s.id, s.name])), [sites])
  const sortedPrompts = useMemo(() => sortPrompts(prompts), [prompts])
  const allTags = useMemo(() => collectPromptTags(sortedPrompts), [sortedPrompts])

  const searchMatched = useMemo(() => {
    if (!searchQuery.trim()) return sortedPrompts
    return sortedPrompts.filter((p) =>
      matchesPromptSearch(p, searchQuery, p.siteId ? siteNameById.get(p.siteId) : undefined)
    )
  }, [sortedPrompts, searchQuery, siteNameById])

  const filteredPrompts = useMemo(() => {
    if (scopeFilter === 'all') return searchMatched
    if (scopeFilter === 'global') return searchMatched.filter((p) => !p.siteId)
    if (scopeFilter === 'pinned') return searchMatched.filter((p) => Boolean(p.pinned))
    if (scopeFilter.startsWith('tag:')) {
      const targetTag = scopeFilter.slice(4)
      return searchMatched.filter((p) => p.tags?.includes(targetTag))
    }
    return searchMatched
  }, [searchMatched, scopeFilter])

  const globalCount = useMemo(
    () => searchMatched.filter((p) => !p.siteId).length,
    [searchMatched]
  )
  const pinnedCount = useMemo(
    () => searchMatched.filter((p) => Boolean(p.pinned)).length,
    [searchMatched]
  )

  const handleCopyPrompt = useCallback(async (prompt: PromptItem): Promise<void> => {
    setCopyError(null)
    try {
      await navigator.clipboard.writeText(prompt.content)
      setCopiedId(prompt.id)
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedId(null)
        copyTimerRef.current = null
      }, 1800)
    } catch {
      setCopyError('写入系统剪贴板失败，请点编辑手动复制')
    }
  }, [])

  const handleTogglePin = useCallback(
    async (prompt: PromptItem): Promise<void> => {
      await onUpsertPrompt({
        id: prompt.id,
        title: prompt.title,
        content: prompt.content,
        tags: prompt.tags,
        pinned: !prompt.pinned,
        siteId: prompt.siteId
      })
    },
    [onUpsertPrompt]
  )

  const handleDelete = useCallback(
    (prompt: PromptItem): void => {
      if (window.confirm(`确定要删除提示词「${prompt.title}」吗？此操作无法撤销。`)) {
        void onDeletePrompt(prompt.id)
      }
    },
    [onDeletePrompt]
  )

  return (
    <main className="workspace" data-testid="prompts-view">
      <div className="workspace-toolbar">
        <div className="site-search-box">
          <Search size={14} strokeWidth={2} className="site-search-icon" aria-hidden="true" />
          <input
            ref={searchInputRef}
            type="text"
            className="site-search-input"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && searchQuery) {
                e.preventDefault()
                setSearchQuery('')
              }
            }}
            placeholder="搜索提示词标题 / 正文 / 标签 (Ctrl+K)"
            aria-label="搜索已保存的提示词"
            data-testid="input-prompt-search"
          />
          {searchQuery && (
            <button
              type="button"
              className="site-search-clear"
              onClick={() => {
                setSearchQuery('')
                searchInputRef.current?.focus()
              }}
              aria-label="清空提示词搜索"
              data-testid="btn-clear-prompt-search"
            >
              <X size={13} strokeWidth={2} />
            </button>
          )}
        </div>

        <div className="segmented" role="tablist" aria-label="按范围筛选提示词">
          <button
            type="button"
            role="tab"
            className="segmented-item tabular"
            aria-selected={scopeFilter === 'all'}
            onClick={() => setScopeFilter('all')}
          >
            全部 ({searchMatched.length})
          </button>
          <button
            type="button"
            role="tab"
            className="segmented-item tabular"
            aria-selected={scopeFilter === 'global'}
            onClick={() => setScopeFilter('global')}
          >
            全局通用 ({globalCount})
          </button>
          <button
            type="button"
            role="tab"
            className="segmented-item tabular"
            aria-selected={scopeFilter === 'pinned'}
            onClick={() => setScopeFilter('pinned')}
          >
            已置顶 ({pinnedCount})
          </button>
        </div>
      </div>

      {allTags.length > 0 && (
        <div className="prompt-tags-bar" aria-label="按标签快速筛选">
          {allTags.map(({ tag, count }) => {
            const key: PromptScopeFilter = `tag:${tag}`
            const active = scopeFilter === key
            return (
              <button
                key={tag}
                type="button"
                className={`prompt-tag-filter${active ? ' is-active' : ''}`}
                aria-pressed={active}
                onClick={() => setScopeFilter(active ? 'all' : key)}
                data-testid={`prompt-tag-filter-${tag}`}
              >
                <span>#{tag}</span>
                <span className="tabular">{count}</span>
              </button>
            )
          })}
        </div>
      )}

      {copyError && (
        <div className="action-banner danger" role="alert">
          <span>{copyError}</span>
        </div>
      )}

      {filteredPrompts.length === 0 ? (
        <div className="table-shell">
          <div className="empty-state">
            <MessageSquareText size={32} strokeWidth={1.6} className="prompt-empty-icon" />
            <h2 className="empty-title">
              {prompts.length === 0 ? '还没有保存的 AI 提示词' : '没有匹配的提示词'}
            </h2>
            <p className="empty-desc">
              {prompts.length === 0
                ? '把常用的系统提示词、代码审查模板、翻译润色指令保存在这里，需要时一键复制给任意 AI 工具。'
                : '可以尝试更换关键词或切换筛选条件。'}
            </p>
            {prompts.length === 0 ? (
              <button
                type="button"
                className="btn-primary"
                onClick={onCreatePrompt}
                data-testid="btn-empty-add-prompt"
              >
                <Plus size={14} strokeWidth={2.2} />
                <span>新建第一条提示词</span>
              </button>
            ) : (
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  setSearchQuery('')
                  setScopeFilter('all')
                }}
              >
                重置筛选
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="prompt-cards-grid" data-testid="prompt-cards-grid">
          {filteredPrompts.map((prompt) => {
            const isCopied = copiedId === prompt.id
            const linkedSiteName = prompt.siteId ? siteNameById.get(prompt.siteId) : undefined
            return (
              <article
                key={prompt.id}
                className={`prompt-card${prompt.pinned ? ' is-pinned' : ''}`}
                data-testid={`prompt-card-${prompt.id}`}
              >
                <div className="prompt-card-head">
                  <div className="prompt-card-title-wrap">
                    {prompt.pinned && (
                      <Pin
                        size={13}
                        strokeWidth={2.1}
                        className="prompt-pin-icon"
                        aria-label="已置顶"
                      />
                    )}
                    <h3 className="prompt-card-title" title={prompt.title}>
                      {prompt.title}
                    </h3>
                  </div>

                  <div className="prompt-card-tools">
                    <button
                      type="button"
                      className={`btn-ghost row-icon-btn${prompt.pinned ? ' is-pinned-btn' : ''}`}
                      onClick={() => void handleTogglePin(prompt)}
                      aria-label={prompt.pinned ? `取消置顶 ${prompt.title}` : `置顶 ${prompt.title}`}
                      title={prompt.pinned ? '取消置顶' : '置顶'}
                      data-testid={`btn-pin-prompt-${prompt.id}`}
                    >
                      <Pin size={14} strokeWidth={1.85} />
                    </button>
                    <button
                      type="button"
                      className="btn-ghost row-icon-btn"
                      onClick={() => onEditPrompt(prompt)}
                      aria-label={`编辑 ${prompt.title}`}
                      title="编辑"
                      data-testid={`btn-edit-prompt-${prompt.id}`}
                    >
                      <Pencil size={14} strokeWidth={1.85} />
                    </button>
                    <button
                      type="button"
                      className="btn-ghost row-icon-btn btn-ghost-danger"
                      onClick={() => handleDelete(prompt)}
                      aria-label={`删除 ${prompt.title}`}
                      title="删除"
                      data-testid={`btn-delete-prompt-${prompt.id}`}
                    >
                      <Trash2 size={14} strokeWidth={1.85} />
                    </button>
                  </div>
                </div>

                <p className="prompt-card-preview">{prompt.content}</p>

                <div className="prompt-card-footer">
                  <div className="prompt-card-meta">
                    {linkedSiteName && (
                      <span className="prompt-site-badge" title={`关联站点：${linkedSiteName}`}>
                        {linkedSiteName}
                      </span>
                    )}
                    {(prompt.tags ?? []).map((tag) => (
                      <span key={tag} className="prompt-tag-chip">
                        #{tag}
                      </span>
                    ))}
                    <span className="prompt-char-count tabular">{prompt.content.length} 字</span>
                  </div>

                  <button
                    type="button"
                    className={isCopied ? 'btn-secondary prompt-copy-btn is-copied' : 'btn-primary prompt-copy-btn'}
                    onClick={() => void handleCopyPrompt(prompt)}
                    data-testid={`btn-copy-prompt-${prompt.id}`}
                  >
                    {isCopied ? (
                      <>
                        <Check size={14} strokeWidth={2.2} />
                        <span>已复制</span>
                      </>
                    ) : (
                      <>
                        <Copy size={14} strokeWidth={2} />
                        <span>一键复制</span>
                      </>
                    )}
                  </button>
                </div>
              </article>
            )
          })}
        </div>
      )}
    </main>
  )
}
