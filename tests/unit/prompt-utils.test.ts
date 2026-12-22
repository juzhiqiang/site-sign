import { describe, expect, it } from 'vitest'
import {
  collectPromptTags,
  matchesPromptSearch,
  normalizePromptTags,
  sortPrompts
} from '../../src/shared/prompt-utils'
import { validatePromptInput } from '../../src/shared/validation-utils'
import type { PromptItem } from '../../src/shared/types'

function makePrompt(overrides: Partial<PromptItem>): PromptItem {
  return {
    id: overrides.id ?? 'p1',
    title: overrides.title ?? '代码审查',
    content: overrides.content ?? '请以资深架构师视角审查以下变更并指出风险',
    tags: overrides.tags,
    pinned: overrides.pinned,
    siteId: overrides.siteId,
    createdAt: overrides.createdAt ?? '2026-12-20T00:00:00.000Z',
    updatedAt: overrides.updatedAt ?? '2026-12-20T00:00:00.000Z'
  }
}

describe('prompt-utils & prompt validation', () => {
  it('normalizes comma/newline separated tags with deduplication and cap', () => {
    expect(normalizePromptTags([' 代码 ', 'AI', 'ai', '', '翻译'])).toEqual(['代码', 'AI', '翻译'])
    expect(normalizePromptTags('编程, 架构，调试\n编程')).toEqual(['编程', '架构', '调试'])
  })

  it('sorts pinned prompts first and then by newest updatedAt', () => {
    const items = [
      makePrompt({ id: 'old', updatedAt: '2026-12-19T00:00:00.000Z' }),
      makePrompt({ id: 'new', updatedAt: '2026-12-22T00:00:00.000Z' }),
      makePrompt({ id: 'pin-old', pinned: true, updatedAt: '2026-12-18T00:00:00.000Z' }),
      makePrompt({ id: 'pin-new', pinned: true, updatedAt: '2026-12-21T00:00:00.000Z' })
    ]
    expect(sortPrompts(items).map((p) => p.id)).toEqual(['pin-new', 'pin-old', 'new', 'old'])
  })

  it('supports multi-token case-insensitive search across title, content, tags, and linked site name', () => {
    const item = makePrompt({
      title: 'SQL 性能优化',
      content: '分析慢查询执行计划并给出索引建议',
      tags: ['数据库', 'PostgreSQL'],
      siteId: 's1'
    })
    expect(matchesPromptSearch(item, 'sql 索引')).toBe(true)
    expect(matchesPromptSearch(item, 'postgresql 执行计划')).toBe(true)
    expect(matchesPromptSearch(item, '中转站 sql', '公益中转站')).toBe(true)
    expect(matchesPromptSearch(item, '不存在的词')).toBe(false)
    expect(matchesPromptSearch(item, '   ')).toBe(true)
  })

  it('collects unique tags sorted by frequency then locale', () => {
    const tags = collectPromptTags([
      makePrompt({ id: '1', tags: ['开发', '翻译'] }),
      makePrompt({ id: '2', tags: ['开发', '写作'] }),
      makePrompt({ id: '3', tags: ['写作'] })
    ])
    expect(tags.map((t) => t.tag)).toEqual(['开发', '写作', '翻译'])
    expect(tags[0].count).toBe(2)
  })

  it('validates prompt upsert inputs strictly', () => {
    expect(() =>
      validatePromptInput({
        title: '翻译助手',
        content: '请将以下英文翻译为自然流畅的中文',
        tags: ['翻译', '润色'],
        pinned: true
      })
    ).not.toThrow()

    expect(() => validatePromptInput({ title: '', content: 'ok' })).toThrow()
    expect(() => validatePromptInput({ title: 'ok', content: '   ' })).toThrow()
    expect(() =>
      validatePromptInput({
        title: 'ok',
        content: 'body',
        tags: Array.from({ length: 21 }, (_, i) => `t${i}`)
      })
    ).toThrow()
    expect(() => validatePromptInput({ title: 'ok', content: 'body', pinned: 'yes' })).toThrow()
  })
})
