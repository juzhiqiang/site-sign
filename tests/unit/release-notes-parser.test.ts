import { describe, expect, it } from 'vitest'
import {
  formatReleaseSectionHeading,
  parseReleaseNotesMarkdown
} from '../../src/shared/release-notes-parser'

describe('release-notes-parser', () => {
  it('localizes standard Keep-a-Changelog headings while preserving custom titles', () => {
    expect(formatReleaseSectionHeading('Added')).toBe('新增功能')
    expect(formatReleaseSectionHeading('Fixed')).toBe('问题修复')
    expect(formatReleaseSectionHeading('Changed')).toBe('优化与变更')
    expect(formatReleaseSectionHeading('Security')).toBe('安全修复')
    expect(formatReleaseSectionHeading('Removed')).toBe('移除内容')
    expect(formatReleaseSectionHeading('其他亮点')).toBe('其他亮点')
  })

  it('parses headings, nested bullets, bold, inline code, and markdown links without leaving raw syntax', () => {
    const raw = [
      '### Fixed',
      '- **修复停止任务问题**：',
      '  - 在 [runner-window.ts](src/main/engine/runner-window.ts) 中透传 `AbortSignal` — 立即生效',
      '  - 修复 *部分场景* 下未恢复状态的问题',
      '',
      '### Added',
      '1. 支持查看 [发布说明](https://github.com/juzhiqiang/site-sign/releases) 详情',
      '',
      '普通段落说明，支持 `inline` 代码。'
    ].join('\n')

    const blocks = parseReleaseNotesMarkdown(raw)
    expect(blocks).toHaveLength(7)

    expect(blocks[0]).toEqual({ type: 'heading', level: 3, text: '问题修复' })

    expect(blocks[1]).toEqual({
      type: 'list_item',
      depth: 0,
      ordered: false,
      inlines: [
        { type: 'strong', text: '修复停止任务问题' },
        { type: 'text', text: '：' }
      ]
    })

    expect(blocks[2]).toEqual({
      type: 'list_item',
      depth: 1,
      ordered: false,
      inlines: [
        { type: 'text', text: '在 ' },
        { type: 'link', text: 'runner-window.ts', href: 'src/main/engine/runner-window.ts' },
        { type: 'text', text: ' 中透传 ' },
        { type: 'code', text: 'AbortSignal' },
        { type: 'text', text: ' - 立即生效' }
      ]
    })

    expect(blocks[3]).toEqual({
      type: 'list_item',
      depth: 1,
      ordered: false,
      inlines: [
        { type: 'text', text: '修复 ' },
        { type: 'em', text: '部分场景' },
        { type: 'text', text: ' 下未恢复状态的问题' }
      ]
    })

    expect(blocks[4]).toEqual({ type: 'heading', level: 3, text: '新增功能' })

    expect(blocks[5]).toEqual({
      type: 'list_item',
      depth: 0,
      ordered: true,
      inlines: [
        { type: 'text', text: '支持查看 ' },
        {
          type: 'link',
          text: '发布说明',
          href: 'https://github.com/juzhiqiang/site-sign/releases'
        },
        { type: 'text', text: ' 详情' }
      ]
    })

    expect(blocks[6]).toEqual({
      type: 'paragraph',
      inlines: [
        { type: 'text', text: '普通段落说明，支持 ' },
        { type: 'code', text: 'inline' },
        { type: 'text', text: ' 代码。' }
      ]
    })
  })

  it('ignores HTML comments, horizontal rules, and blank lines safely', () => {
    const raw = '<!-- auto generated -->\n---\n\n> 简要说明\n'
    const blocks = parseReleaseNotesMarkdown(raw)
    expect(blocks).toEqual([
      {
        type: 'paragraph',
        inlines: [{ type: 'text', text: '简要说明' }]
      }
    ])
  })
})
