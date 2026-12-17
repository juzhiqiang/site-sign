import fs from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'

const STYLES_DIR = path.resolve(process.cwd(), 'src/renderer/styles')
const BRAND_ICON_PATH = path.resolve(process.cwd(), 'src/renderer/components/BrandIcon.tsx')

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

describe('design.md CSS specification compliance', () => {
  it('defines exact design.md palette, surface, radius, and blur tokens in tokens.css', () => {
    const tokensCss = fs.readFileSync(path.join(STYLES_DIR, 'tokens.css'), 'utf-8')

    // Exact Apple palette hexes from design.md
    for (const hex of [
      '#0066cc',
      '#0071e3',
      '#2997ff',
      '#1d1d1f',
      '#333333',
      '#7a7a7a',
      '#ffffff',
      '#cccccc',
      '#f0f0f0',
      '#e0e0e0',
      '#f5f5f7',
      '#fafafc',
      '#272729',
      '#2a2a2c',
      '#252527',
      '#000000'
    ]) {
      expect(tokensCss.toLowerCase(), `tokens.css should include ${hex}`).toContain(hex)
    }

    // Exact design.md sub-nav-frosted blur and single product shadow
    expect(tokensCss).toContain('saturate(180%) blur(20px)')
    expect(tokensCss).toContain('3px 5px 30px 0 rgba(0, 0, 0, 0.22)')

    // Sky Link Blue (#2997ff) must never be used as the light-mode arg of light-dark()
    expect(tokensCss).not.toMatch(/light-dark\(\s*#2997ff/i)

    // Must provide Forced Colors Mode fallback
    expect(tokensCss).toContain('@media (forced-colors: active)')
  })

  it('uses zero decorative CSS gradients across all renderer stylesheets', () => {
    const styles = readAllStyles()
    const violations: string[] = []
    for (const file of styles) {
      const matches = file.content.match(/(linear|radial|conic)-gradient\s*\(/gi)
      if (matches) {
        violations.push(`${file.name}: ${matches.join(', ')}`)
      }
    }
    expect(violations).toEqual([])
  })

  it('reserves box-shadow exclusively for photographic product imagery (--shadow-photo)', () => {
    const styles = readAllStyles()
    const violations: string[] = []
    for (const file of styles) {
      const lines = file.content.split(/\r?\n/)
      lines.forEach((line, idx) => {
        if (/box-shadow\s*:/i.test(line)) {
          const isPhotoShadow = /box-shadow\s*:\s*var\(--shadow-photo\)\s*;/i.test(line.trim())
          const isNone = /box-shadow\s*:\s*none\s*;/i.test(line.trim())
          if (!isPhotoShadow && !isNone) {
            violations.push(`${file.name}:${idx + 1}: ${line.trim()}`)
          }
        }
      })
    }
    expect(violations).toEqual([])
  })

  it('forbids font-weight 500 across all renderer stylesheets (Apple ladder is 300/400/600/700)', () => {
    const styles = readAllStyles()
    const violations: string[] = []
    for (const file of styles) {
      const lines = file.content.split(/\r?\n/)
      lines.forEach((line, idx) => {
        if (/font-weight\s*:\s*500\b/i.test(line)) {
          violations.push(`${file.name}:${idx + 1}: ${line.trim()}`)
        }
      })
    }
    expect(violations).toEqual([])
  })

  it('uses only the approved design.md border-radius scale (0, 5, 8, 11, 18, 9999px, 50%)', () => {
    const allowedPx = new Set([0, 5, 8, 11, 18, 9999])
    const styles = readAllStyles()
    const violations: string[] = []
    for (const file of styles) {
      const lines = file.content.split(/\r?\n/)
      lines.forEach((line, idx) => {
        if (!/border-radius\s*:/i.test(line)) return
        const pxMatches = [...line.matchAll(/(\d+(?:\.\d+)?)px/g)]
        for (const m of pxMatches) {
          const value = Number(m[1])
          if (!allowedPx.has(value)) {
            violations.push(`${file.name}:${idx + 1}: ${line.trim()}`)
          }
        }
      })
    }
    expect(violations).toEqual([])
  })

  it('keeps BrandIcon flat without decorative SVG gradients', () => {
    const svgSource = fs.readFileSync(BRAND_ICON_PATH, 'utf-8')
    expect(svgSource).not.toMatch(/linearGradient|radialGradient/i)
    expect(svgSource.toLowerCase()).toContain('#0066cc')
  })
})
