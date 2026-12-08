import fs from 'fs'
import path from 'path'
import { app, nativeImage, type BrowserWindow, type NativeImage } from 'electron'

export const APP_USER_MODEL_ID = 'com.sitesign.desktop'

function resolveResourceFile(fileName: string): string | undefined {
  const candidates = [
    path.join(process.resourcesPath || '', 'resources', fileName),
    path.join(process.resourcesPath || '', fileName),
    path.join(app.getAppPath(), 'resources', fileName),
    path.join(__dirname, '../../resources', fileName)
  ]
  return candidates.find((p) => p && fs.existsSync(p))
}

/**
 * Resolve the primary application icon path (prefers standard DIB+PNG .ico on Windows).
 */
export function resolveAppIconPath(): string | undefined {
  if (process.platform === 'win32') {
    return resolveResourceFile('icon.ico') ?? resolveResourceFile('icon.png')
  }
  return resolveResourceFile('icon.png')
}

export function resolveNotificationIconPath(): string | undefined {
  return resolveResourceFile('icon.png') ?? resolveResourceFile('icon.ico')
}

export function resolveTrayIconPath(): string | undefined {
  return resolveResourceFile('tray-icon.png') ?? resolveResourceFile('icon.png')
}

/**
 * Load a NativeImage from icon.png (most reliable across Electron BrowserWindow.setIcon on Windows)
 * with fallback to icon.ico.
 */
export function createAppWindowIcon(): NativeImage | undefined {
  const pngPath = resolveResourceFile('icon.png')
  if (pngPath) {
    const img = nativeImage.createFromPath(pngPath)
    if (!img.isEmpty()) return img
  }
  const icoPath = resolveResourceFile('icon.ico')
  if (icoPath) {
    const img = nativeImage.createFromPath(icoPath)
    if (!img.isEmpty()) return img
  }
  return undefined
}

/**
 * Explicitly apply window icon + Windows taskbar AppUserModelDetails so the taskbar
 * never falls back to the default Electron icon in either dev or packaged exe runs.
 */
export function applyWindowIcon(win: BrowserWindow): void {
  if (win.isDestroyed()) return
  const img = createAppWindowIcon()
  if (img && process.platform !== 'darwin') {
    win.setIcon(img)
  }
  if (process.platform === 'win32') {
    const icoPath = resolveResourceFile('icon.ico')
    win.setAppDetails({
      appId: APP_USER_MODEL_ID,
      appIconPath: icoPath ?? process.execPath,
      appIconIndex: 0
    })
  }
}

export function createTrayIconImage(): NativeImage {
  const iconPath = resolveTrayIconPath()
  if (!iconPath) return nativeImage.createEmpty()
  const img = nativeImage.createFromPath(iconPath)
  if (img.isEmpty()) return img
  if (process.platform === 'darwin') {
    return img.resize({ width: 18, height: 18, quality: 'best' })
  }
  return img
}
