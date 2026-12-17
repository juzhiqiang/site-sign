import fs from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'

const STYLES_DIR = path.resolve(process.cwd(), 'src/renderer/styles')

function readAllStyles(): Array<{ name: string; content: string }> {
  return fs
    .readdirSync(STYLES_DIR)
    .filter((f) => f.endsWith('.css'))
    .sort()
    .map((name) => ({
      name,
      content: fs.readFileSync(path.join(STYLES_DIR, name), 'utf-8')
    }))
}

describe('macOS Desktop Design System CSS compliance', () => {
  it('defines layered light porcelain and dark obsidian surface + elevation tokens in tokens.css', () => {
    const tokensCss = fs.readFileSync(path.join(STYLES_DIR, 'tokens.css'), 'utf-8')

    // Layered surfaces (Sidebar -> Canvas -> Card -> Recessed -> Active Pill)
    for (const token of [
      '--surface-sidebar',
      '--bg-canvas',
      '--surface-card',
      '--surface-chrome',
      '--surface-control',
      '--surface-active-pill',
      '--switch-on-bg',
      '--shadow-card',
      '--shadow-pill',
      '--shadow-btn-primary',
      '--shadow-sheet',
      '--shadow-photo',
      '--blur-chrome'
    ]) {
      expect(tokensCss, `tokens.css should define ${token}`).toContain(token)
    }

    // Refined dark obsidian hierarchy (no harsh pure #000000 canvas)
    expect(tokensCss.toLowerCase()).toContain('#191a1e')
    expect(tokensCss.toLowerCase()).toContain('#141518')
    expect(tokensCss.toLowerCase()).toContain('#202227')

    // Accessibility fallbacks
    expect(tokensCss).toContain('@media (prefers-reduced-transparency: reduce)')
    expect(tokensCss).toContain('@media (prefers-contrast: more)')
    expect(tokensCss).toContain('@media (forced-colors: active)')

    // Sky Link Blue (#2997ff) must never be the light-mode color
    expect(tokensCss).not.toMatch(/light-dark\(\s*#2997ff/i)
  })

  it('never duplicates -webkit-backdrop-filter (which Vite 8 / LightningCSS strips standard backdrop-filter for)', () => {
    const styles = readAllStyles()
    const violations: string[] = []
    for (const file of styles) {
      if (/-webkit-backdrop-filter\s*:/i.test(file.content)) {
        violations.push(file.name)
      }
    }
    expect(violations).toEqual([])
  })

  it('never uses transition: all across stylesheets', () => {
    const styles = readAllStyles()
    const violations: string[] = []
    for (const file of styles) {
      if (/transition\s*:\s*all\b/i.test(file.content)) {
        violations.push(file.name)
      }
    }
    expect(violations).toEqual([])
  })

  it('uses tokenized box-shadows outside tokens.css (no ad-hoc multi-layer magic shadows in components)', () => {
    const styles = readAllStyles().filter((f) => f.name !== 'tokens.css')
    const violations: string[] = []
    for (const file of styles) {
      const lines = file.content.split(/\r?\n/)
      lines.forEach((line, idx) => {
        if (!/box-shadow\s*:/i.test(line)) return
        const trimmed = line.trim()
        const isTokenOrNone =
          /^box-shadow\s*:\s*(none|var\(--shadow-[a-z0-9-]+\))\s*;$/i.test(trimmed)
        if (!isTokenOrNone) {
          violations.push(`${file.name}:${idx + 1}: ${trimmed}`)
        }
      })
    }
    expect(violations).toEqual([])
  })

  it('avoids body background-image decorative gradients and negative CJK body letter-spacing', () => {
    const baseCss = fs.readFileSync(path.join(STYLES_DIR, 'base.css'), 'utf-8')
    expect(baseCss).not.toMatch(/radial-gradient|linear-gradient/i)
    expect(baseCss).toMatch(/body\s*\{[^}]*letter-spacing\s*:\s*0\s*;/i)
  })
})
