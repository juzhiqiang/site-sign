import type { PromptItem } from './types'

const zhCollator = new Intl.Collator('zh-CN')

export function normalizePromptTags(input?: string[] | string): string[] {
  const rawList = Array.isArray(input)
    ? input
    : typeof input === 'string'
      ? input.split(/[,，\n]/)
      : []
  const seenLower = new Set<string>()
  const result: string[] = []
  for (const item of rawList) {
    if (typeof item !== 'string') continue
    const clean = item.trim().slice(0, 32)
    if (!clean) continue
    const lower = clean.toLowerCase()
    if (seenLower.has(lower)) continue
    seenLower.add(lower)
    result.push(clean)
    if (result.length >= 20) break
  }
  return result
}

export function sortPrompts(prompts: readonly PromptItem[]): PromptItem[] {
  return [...prompts].sort((a, b) => {
    const pinA = a.pinned ? 1 : 0
    const pinB = b.pinned ? 1 : 0
    if (pinA !== pinB) return pinB - pinA
    if (a.updatedAt !== b.updatedAt) {
      return b.updatedAt > a.updatedAt ? 1 : -1
    }
    return zhCollator.compare(a.title, b.title)
  })
}

export function matchesPromptSearch(
  prompt: PromptItem,
  rawQuery: string,
  linkedSiteName?: string
): boolean {
  const tokens = rawQuery
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
  if (tokens.length === 0) return true

  const haystack = [
    prompt.title,
    prompt.content,
    ...(prompt.tags ?? []),
    linkedSiteName ?? '',
    prompt.siteId ? '' : '全局 通用 global'
  ]
    .join(' ')
    .toLowerCase()

  return tokens.every((tok) => haystack.includes(tok))
}

export function collectPromptTags(
  prompts: readonly PromptItem[]
): Array<{ tag: string; count: number }> {
  const counts = new Map<string, number>()
  for (const prompt of prompts) {
    for (const tag of prompt.tags ?? []) {
      if (!tag) continue
      counts.set(tag, (counts.get(tag) ?? 0) + 1)
    }
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || zhCollator.compare(a.tag, b.tag))
}
