import fsPromises from 'fs/promises'
import path from 'path'
import type { BrowserWindow } from 'electron'
import type { FailureEvidence } from '../../shared/types'
import { inspectOAuthDiagnostics } from './dom-helpers'
import { sanitizeUrlForLog } from './site-executor-utils'

export async function captureFailureEvidence(
  win: BrowserWindow | undefined,
  evidenceDir: string | undefined,
  siteId: string
): Promise<FailureEvidence | undefined> {
  if (!win || win.isDestroyed()) return undefined
  const capturedAt = new Date().toISOString()
  let url = ''
  try {
    url = win.webContents.getURL() || ''
  } catch {
    return undefined
  }

  const diag = await inspectOAuthDiagnostics(win)
  let screenshotFile: string | undefined

  if (evidenceDir) {
    try {
      const image = await Promise.race([
        win.webContents.capturePage(),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500))
      ])
      if (image && !image.isEmpty()) {
        const size = image.getSize()
        const resized = size.width > 960 ? image.resize({ width: 960 }) : image
        const png = resized.toPNG()
        if (png.length > 0) {
          await fsPromises.mkdir(evidenceDir, { recursive: true })
          const safeSite = siteId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12) || 'site'
          const fileName = `fail-${Date.now()}-${safeSite}.png`
          await fsPromises.writeFile(path.join(evidenceDir, fileName), png)
          screenshotFile = fileName
        }
      }
    } catch {
      // ignore screenshot errors on destroyed/unpainted views
    }
  }

  return {
    capturedAt,
    url: sanitizeUrlForLog(url),
    title: diag.title || undefined,
    screenshotFile,
    alerts: diag.alerts.length > 0 ? diag.alerts : undefined,
    visibleButtons: diag.buttons.length > 0 ? diag.buttons.slice(0, 6) : undefined,
    bodySnippet: diag.bodyTail || undefined
  }
}
