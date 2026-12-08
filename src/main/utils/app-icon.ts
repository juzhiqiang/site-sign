import fs from 'fs'
import path from 'path'
import { app, nativeImage, type NativeImage } from 'electron'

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
 * Resolve the primary application icon path.
 * On Windows, prefer the multi-resolution .ico for crisp taskbar & titlebar rendering.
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
