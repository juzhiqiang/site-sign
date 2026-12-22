import { Fragment, memo } from 'react'
import {
  parseReleaseNotesMarkdown,
  type ReleaseNoteBlock,
  type ReleaseNoteInlineNode
} from '../../../shared/release-notes-parser'
import type { UpdateReleaseEntry } from '../../../shared/types'

interface ReleaseNotesViewProps {
  releaseNotes?: string
  releaseHistory?: UpdateReleaseEntry[]
  currentVersion?: string
}

function renderInlines(inlines: ReleaseNoteInlineNode[]) {
  return inlines.map((node, idx) => {
    switch (node.type) {
      case 'strong':
        return (
          <strong key={idx} className="release-notes-strong">
            {node.text}
          </strong>
        )
      case 'em':
        return <em key={idx}>{node.text}</em>
      case 'code':
        return (
          <code key={idx} className="release-inline-code">
            {node.text}
          </code>
        )
      case 'link': {
        const isRepoFile = !/^https?:\/\//i.test(node.href)
        if (isRepoFile) {
          return (
            <code key={idx} className="release-inline-code" title={node.href}>
              {node.text}
            </code>
          )
        }
        return (
          <span key={idx} className="release-inline-link" title={node.href}>
            {node.text}
          </span>
        )
      }
      default:
        return <Fragment key={idx}>{node.text}</Fragment>
    }
  })
}

function renderBlocks(blocks: ReleaseNoteBlock[], keyPrefix: string) {
  if (blocks.length === 0) {
    return <p className="release-notes-empty">该版本未附带详细更新说明。</p>
  }
  return (
    <div className="release-notes-blocks">
      {blocks.map((block, idx) => {
        const key = `${keyPrefix}-${idx}`
        if (block.type === 'heading') {
          return (
            <div key={key} className="release-notes-heading">
              {block.text}
            </div>
          )
        }
        if (block.type === 'list_item') {
          return (
            <div key={key} className={`release-notes-item depth-${block.depth}`}>
              <span
                className={`release-notes-bullet${block.depth > 0 ? ' is-sub' : ''}`}
                aria-hidden="true"
              />
              <span className="release-notes-item-text">{renderInlines(block.inlines)}</span>
            </div>
          )
        }
        return (
          <p key={key} className="release-notes-paragraph">
            {renderInlines(block.inlines)}
          </p>
        )
      })}
    </div>
  )
}

export const ReleaseNotesView = memo(function ReleaseNotesView({
  releaseNotes,
  releaseHistory,
  currentVersion
}: ReleaseNotesViewProps) {
  const entries: UpdateReleaseEntry[] =
    releaseHistory && releaseHistory.length > 0 ? releaseHistory : []

  if (entries.length === 0 && !releaseNotes) {
    return null
  }

  if (entries.length <= 1) {
    const raw = entries[0]?.notes ?? releaseNotes ?? ''
    const blocks = parseReleaseNotesMarkdown(raw)
    if (blocks.length === 0) return null
    return (
      <div className="update-release-notes" data-testid="update-release-notes">
        {renderBlocks(blocks, 'single')}
      </div>
    )
  }

  const [latest, ...intermediate] = entries

  return (
    <div className="update-release-notes" data-testid="update-release-notes">
      <section className="release-entry is-latest" data-testid={`release-entry-${latest.version}`}>
        <div className="release-entry-head">
          <span className="release-version-pill is-latest tabular">v{latest.version}</span>
          <span className="release-entry-tag">最新版本</span>
          {latest.publishedAt && (
            <span className="release-entry-date tabular">{latest.publishedAt.slice(0, 10)}</span>
          )}
        </div>
        {renderBlocks(parseReleaseNotesMarkdown(latest.notes), latest.version)}
      </section>

      <div className="release-history-divider" data-testid="release-intermediate-header">
        <span>
          同时包含中间 {intermediate.length} 个版本的历史更新
          {currentVersion ? `（v${currentVersion} 之后）` : ''}
        </span>
      </div>

      <div className="release-history-list">
        {intermediate.map((entry) => (
          <section
            key={entry.version}
            className="release-entry"
            data-testid={`release-entry-${entry.version}`}
          >
            <div className="release-entry-head">
              <span className="release-version-pill tabular">v{entry.version}</span>
              {entry.publishedAt && (
                <span className="release-entry-date tabular">{entry.publishedAt.slice(0, 10)}</span>
              )}
            </div>
            {renderBlocks(parseReleaseNotesMarkdown(entry.notes), entry.version)}
          </section>
        ))}
      </div>
    </div>
  )
})
