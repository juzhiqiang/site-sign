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
 * Load a NativeImage strictly <= 256x256 for Windows HICON compatibility.
 * Windows 11 taskbar / DWM silently rejects WM_SETICON handles larger than 256x256
 * (e.g. a raw 512x512 PNG), falling back to a default/cached icon.
 */
export function createAppWindowIcon(): NativeImage | undefined {
  if (process.platform === 'win32') {
    const icoPath = resolveResourceFile('icon.ico')
    if (icoPath) {
      const icoImg = nativeImage.createFromPath(icoPath)
      if (!icoImg.isEmpty()) {
        const { width, height } = icoImg.getSize()
        return width > 256 || height > 256
          ? icoImg.resize({ width: 256, height: 256, quality: 'best' })
          : icoImg
      }
    }
  }
  const pngPath = resolveResourceFile('icon.png')
  if (pngPath) {
    const img = nativeImage.createFromPath(pngPath)
    if (!img.isEmpty()) {
      const { width, height } = img.getSize()
      return width > 256 || height > 256
        ? img.resize({ width: 256, height: 256, quality: 'best' })
        : img
    }
  }
  return undefined
}

/**
 * Explicitly apply a valid <=256x256 window icon and complete Windows AppUserModelDetails
 * (including relaunchCommand + relaunchDisplayName required by Windows Shell for appIconPath).
 */
export function applyWindowIcon(win: BrowserWindow): void {
  if (win.isDestroyed()) return
  const img = createAppWindowIcon()
  if (img && process.platform !== 'darwin') {
    win.setIcon(img)
  }
  if (process.platform === 'win32') {
    const icoPath = resolveResourceFile('icon.ico')
    const relaunchCommand = app.isPackaged
      ? `"${process.execPath}"`
      : `"${process.execPath}" "${app.getAppPath()}"`
    win.setAppDetails({
      appId: APP_USER_MODEL_ID,
      appIconPath: app.isPackaged ? process.execPath : icoPath ?? process.execPath,
      appIconIndex: 0,
      relaunchCommand,
      relaunchDisplayName: 'SiteSign'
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
