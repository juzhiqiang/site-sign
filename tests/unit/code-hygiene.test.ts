import fs from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'

const SRC_DIR = path.resolve(process.cwd(), 'src')

function walkTsFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      walkTsFiles(full, out)
    } else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      out.push(full)
    }
  }
  return out
}

function relSrc(fullPath: string): string {
  return path.relative(process.cwd(), fullPath).replace(/\\/g, '/')
}

function findMatchingFiles(files: string[], pattern: RegExp): string[] {
  return files
    .filter((f) => pattern.test(fs.readFileSync(f, 'utf-8')))
    .map(relSrc)
    .sort()
}

describe('Code hygiene & architectural pitfall guards', () => {
  const allSrcFiles = walkTsFiles(SRC_DIR)
  const sharedFiles = walkTsFiles(path.join(SRC_DIR, 'shared'))
  const rendererFiles = walkTsFiles(path.join(SRC_DIR, 'renderer'))

  it('keeps src/shared and src/renderer free of Electron and Node built-in imports', () => {
    const forbiddenImport =
      /from\s+['"](?:electron|node:[^'"]+|fs(?:\/promises)?|path|os|crypto|child_process)['"]/
    expect(findMatchingFiles(sharedFiles, forbiddenImport)).toEqual([])
    expect(findMatchingFiles(rendererFiles, forbiddenImport)).toEqual([])
  })

  it('forbids @ts-ignore and @ts-expect-error escape hatches in src/', () => {
    const tsSuppress = /@ts-(?:ignore|expect-error)\b/
    expect(findMatchingFiles(allSrcFiles, tsSuppress)).toEqual([])
  })

  it('prevents spreading fake Electron host casts (as unknown as BrowserWindow/RunnerWindowManager)', () => {
    // Known cleanup item (B1): shrink this baseline to [] once site-login/cloudflare accept a narrow WebContents host interface.
    const KNOWN_DEBT_FILES = new Set(['src/main/engine/embedded-browser-login.ts'])
    const hits = findMatchingFiles(
      allSrcFiles,
      /as\s+unknown\s+as\s+(?:BrowserWindow|RunnerWindowManager)\b/
    )
    const unexpected = hits.filter((file) => !KNOWN_DEBT_FILES.has(file))
    expect(unexpected, 'Do not introduce new fake Electron host casts; narrow the target interface instead').toEqual([])
  })

  it('prevents spreading Chinese display-copy branching (message.includes("幂等跳过"))', () => {
    // Known cleanup item (B2): shrink this baseline to [] once SiteRunResult/SiteDailyStatus carry an explicit skippedIdempotent flag.
    const KNOWN_DEBT_FILES = new Set([
      'src/shared/autonomy.ts',
      'src/shared/diagnostics.ts',
      'src/shared/resources.ts'
    ])
    const hits = findMatchingFiles(allSrcFiles, /\.message\.includes\(\s*['"]幂等跳过['"]\s*\)/)
    const unexpected = hits.filter((file) => !KNOWN_DEBT_FILES.has(file))
    expect(unexpected, 'Use a structured boolean field instead of branching on Chinese display copy').toEqual([])
  })

  it('prevents duplicating the in-page collectShadowRoots helper into a 3rd file', () => {
    // Known cleanup item (A1): shrink this baseline to ['src/main/engine/dom-scripts.ts'] once embedded-browser-scripts reuses dom-scripts.
    const KNOWN_DEBT_FILES = new Set([
      'src/main/engine/dom-scripts.ts',
      'src/main/engine/embedded-browser-scripts.ts'
    ])
    const hits = findMatchingFiles(allSrcFiles, /const\s+collectShadowRoots\s*=/)
    const unexpected = hits.filter((file) => !KNOWN_DEBT_FILES.has(file))
    expect(unexpected, 'Reuse SHADOW_DOM_QUERY_HELPER_JS from src/main/engine/dom-scripts.ts').toEqual([])
  })

  it('prevents duplicating Chromium navigation ERR_ABORTED handling into a 3rd file', () => {
    // Known cleanup item (A2): extract a shared navigateWebContents() helper and shrink this baseline to 1 file.
    const KNOWN_DEBT_FILES = new Set([
      'src/main/engine/runner-window.ts',
      'src/main/engine/embedded-browser-login.ts'
    ])
    const hits = findMatchingFiles(
      allSrcFiles,
      /ERR_ABORTED[\s\S]{0,80}ERR_HTTP_RESPONSE_CODE_FAILURE/
    )
    const unexpected = hits.filter((file) => !KNOWN_DEBT_FILES.has(file))
    expect(unexpected, 'Share a single navigation helper instead of copying ERR_ABORTED handling').toEqual([])
  })
})
