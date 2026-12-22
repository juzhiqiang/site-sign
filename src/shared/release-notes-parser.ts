export type ReleaseNoteInlineNode =
  | { type: 'text'; text: string }
  | { type: 'strong'; text: string }
  | { type: 'em'; text: string }
  | { type: 'code'; text: string }
  | { type: 'link'; text: string; href: string }

export type ReleaseNoteBlock =
  | { type: 'heading'; level: number; text: string }
  | { type: 'list_item'; depth: number; ordered: boolean; inlines: ReleaseNoteInlineNode[] }
  | { type: 'paragraph'; inlines: ReleaseNoteInlineNode[] }

const SECTION_HEADING_MAP: Record<string, string> = {
  added: '新增功能',
  fixed: '问题修复',
  changed: '优化与变更',
  security: '安全修复',
  deprecated: '已弃用',
  removed: '移除内容',
  "what's changed": '更新内容',
  'whats changed': '更新内容',
  changelog: '更新日志'
}

function normalizeTypography(text: string): string {
  return text.replace(/—/g, '-').replace(/ – /g, ' - ')
}

export function formatReleaseSectionHeading(rawHeading: string): string {
  const clean = normalizeTypography(rawHeading || '')
    .replace(/^#+\s*/, '')
    .replace(/\s+#+$/, '')
    .trim()
  const mapped = SECTION_HEADING_MAP[clean.toLowerCase()]
  return mapped ?? clean
}

const INLINE_TOKEN_RE =
  /`([^`\n]+)`|\[([^\]\n]+)\]\(([^)\s]+)\)|\*\*([^*\n]+)\*\*|__([^_\n]+)__|~~([^~\n]+)~~|\*([^*\n]+)\*/g

function pushTextNode(nodes: ReleaseNoteInlineNode[], text: string): void {
  if (!text) return
  const last = nodes[nodes.length - 1]
  if (last && last.type === 'text') {
    last.text += text
    return
  }
  nodes.push({ type: 'text', text })
}

export function parseReleaseNoteInlines(raw: string): ReleaseNoteInlineNode[] {
  const normalized = normalizeTypography(raw)
  const nodes: ReleaseNoteInlineNode[] = []
  let lastIndex = 0

  INLINE_TOKEN_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = INLINE_TOKEN_RE.exec(normalized)) !== null) {
    if (match.index > lastIndex) {
      pushTextNode(nodes, normalized.slice(lastIndex, match.index))
    }
    if (match[1] !== undefined) {
      nodes.push({ type: 'code', text: match[1] })
    } else if (match[2] !== undefined && match[3] !== undefined) {
      nodes.push({ type: 'link', text: match[2], href: match[3] })
    } else if (match[4] !== undefined) {
      nodes.push({ type: 'strong', text: match[4] })
    } else if (match[5] !== undefined) {
      nodes.push({ type: 'strong', text: match[5] })
    } else if (match[6] !== undefined) {
      pushTextNode(nodes, match[6])
    } else if (match[7] !== undefined) {
      nodes.push({ type: 'em', text: match[7] })
    }
    lastIndex = INLINE_TOKEN_RE.lastIndex
  }

  if (lastIndex < normalized.length) {
    pushTextNode(nodes, normalized.slice(lastIndex))
  }
  return nodes
}

/**
 * Parses GitHub Release / Keep-a-Changelog Markdown into safe structured AST blocks
 * so the renderer can display crisp, readable UI without raw Markdown markers or innerHTML.
 */
export function parseReleaseNotesMarkdown(raw?: string): ReleaseNoteBlock[] {
  if (!raw) return []
  const cleaned = raw
    .replace(/\r\n/g, '\n')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim()
  if (!cleaned) return []

  const blocks: ReleaseNoteBlock[] = []
  const lines = cleaned.split('\n')
  let inCodeFence = false

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (/^```/.test(trimmed)) {
      inCodeFence = !inCodeFence
      continue
    }
    if (inCodeFence) {
      if (trimmed) {
        blocks.push({
          type: 'paragraph',
          inlines: [{ type: 'code', text: trimmed }]
        })
      }
      continue
    }
    if (!trimmed) continue
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) continue

    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/)
    if (headingMatch) {
      const text = formatReleaseSectionHeading(headingMatch[2])
      if (text) {
        blocks.push({
          type: 'heading',
          level: headingMatch[1].length,
          text
        })
      }
      continue
    }

    const unorderedMatch = rawLine.match(/^(\s*)[-*+]\s+(.+)$/)
    if (unorderedMatch) {
      const indentSpaces = unorderedMatch[1].replace(/\t/g, '  ').length
      const depth = Math.min(2, Math.floor(indentSpaces / 2))
      const inlines = parseReleaseNoteInlines(unorderedMatch[2].trim())
      if (inlines.length > 0) {
        blocks.push({ type: 'list_item', depth, ordered: false, inlines })
      }
      continue
    }

    const orderedMatch = rawLine.match(/^(\s*)\d+[.)]\s+(.+)$/)
    if (orderedMatch) {
      const indentSpaces = orderedMatch[1].replace(/\t/g, '  ').length
      const depth = Math.min(2, Math.floor(indentSpaces / 2))
      const inlines = parseReleaseNoteInlines(orderedMatch[2].trim())
      if (inlines.length > 0) {
        blocks.push({ type: 'list_item', depth, ordered: true, inlines })
      }
      continue
    }

    const strippedQuote = trimmed.replace(/^>\s?/, '').trim()
    if (!strippedQuote) continue
    const inlines = parseReleaseNoteInlines(strippedQuote)
    if (inlines.length > 0) {
      blocks.push({ type: 'paragraph', inlines })
    }
  }

  return blocks
}
