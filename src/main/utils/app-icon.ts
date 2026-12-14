import fs from 'fs'
import path from 'path'
import { app, nativeImage, shell, type BrowserWindow, type NativeImage } from 'electron'

export const APP_USER_MODEL_ID = 'com.sitesign.desktop'

/**
 * Use a dedicated dev AppUserModelId when running unpackaged under electron.exe
 * so Electron's auto-created Start Menu shortcut (`Electron.lnk`) never hijacks
 * the packaged `com.sitesign.desktop` taskbar icon on Windows 11.
 */
export function getEffectiveAppUserModelId(): string {
  return app.isPackaged ? APP_USER_MODEL_ID : `${APP_USER_MODEL_ID}.dev`
}

const resourceFileCache = new Map<string, string | undefined>()
let cachedAppWindowIcon: NativeImage | undefined
let hasLoadedAppWindowIcon = false
let cachedTrayIcon: NativeImage | undefined

function resolveResourceFile(fileName: string): string | undefined {
  if (resourceFileCache.has(fileName)) {
    return resourceFileCache.get(fileName)
  }
  const candidates = [
    path.join(process.resourcesPath || '', 'resources', fileName),
    path.join(process.resourcesPath || '', fileName),
    path.join(app.getAppPath(), 'resources', fileName),
    path.join(__dirname, '../../resources', fileName)
  ]
  const resolved = candidates.find((p) => p && fs.existsSync(p))
  resourceFileCache.set(fileName, resolved)
  return resolved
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
 */
export function createAppWindowIcon(): NativeImage | undefined {
  if (hasLoadedAppWindowIcon) return cachedAppWindowIcon
  hasLoadedAppWindowIcon = true
  if (process.platform === 'win32') {
    const icoPath = resolveResourceFile('icon.ico')
    if (icoPath) {
      const icoImg = nativeImage.createFromPath(icoPath)
      if (!icoImg.isEmpty()) {
        const { width, height } = icoImg.getSize()
        cachedAppWindowIcon =
          width > 256 || height > 256
            ? icoImg.resize({ width: 256, height: 256, quality: 'best' })
            : icoImg
        return cachedAppWindowIcon
      }
    }
  }
  const pngPath = resolveResourceFile('icon.png')
  if (pngPath) {
    const img = nativeImage.createFromPath(pngPath)
    if (!img.isEmpty()) {
      const { width, height } = img.getSize()
      cachedAppWindowIcon =
        width > 256 || height > 256
          ? img.resize({ width: 256, height: 256, quality: 'best' })
          : img
      return cachedAppWindowIcon
    }
  }
  cachedAppWindowIcon = undefined
  return undefined
}

/**
 * Keep the Windows Start Menu `Electron.lnk` shortcut synchronized with our custom
 * `resources/icon.ico` in unpackaged dev mode (`!app.isPackaged`).
 *
 * Why this is required on Windows 11:
 * Electron's Windows Toast Notification presenter automatically creates
 * `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Electron.lnk` bound to the
 * current AppUserModelId (`com.sitesign.desktop.dev`) with an empty icon path,
 * which makes Windows Shell override `WM_SETICON` and render electron.exe's atom
 * icon on the taskbar. Setting `icon` on that dev shortcut permanently restores
 * the custom SiteSign taskbar & notification icon without touching the packaged
 * `SiteSign.lnk` (`com.sitesign.desktop`).
 */
export function syncWindowsDevStartMenuShortcut(): void {
  if (process.platform !== 'win32' || app.isPackaged || process.env.SITESIGN_E2E === '1') {
    return
  }
  const appData = process.env.APPDATA
  const icoPath = resolveAppIconPath()
  if (!appData || !icoPath) return

  const shortcutPath = path.join(
    appData,
    'Microsoft',
    'Windows',
    'Start Menu',
    'Programs',
    'Electron.lnk'
  )
  const devAumid = getEffectiveAppUserModelId()

  let existing: Electron.ShortcutDetails | null = null
  if (fs.existsSync(shortcutPath)) {
    try {
      existing = shell.readShortcutLink(shortcutPath)
    } catch {
      existing = null
    }
  }

  // Only manage Electron.lnk if it does not exist yet or belongs to this project's electron.exe / dev AUMID
  if (existing) {
    const sameAumid = existing.appUserModelId === devAumid
    const sameTarget = existing.target?.toLowerCase() === process.execPath.toLowerCase()
    if (!sameAumid && !sameTarget) {
      return
    }
    const alreadySynced =
      sameAumid &&
      existing.icon?.toLowerCase() === icoPath.toLowerCase() &&
      existing.iconIndex === 0
    if (alreadySynced) {
      return
    }
  }

  try {
    shell.writeShortcutLink(shortcutPath, existing ? 'update' : 'create', {
      target: process.execPath,
      cwd: path.dirname(process.execPath),
      args: existing?.args ?? '',
      description: 'SiteSign (Dev)',
      icon: icoPath,
      iconIndex: 0,
      appUserModelId: devAumid,
      toastActivatorClsid: existing?.toastActivatorClsid
    })
  } catch {
    // Never fail startup if Start Menu shortcut cannot be updated
  }
}

/**
 * Apply the <=256x256 window icon to BrowserWindow and bind Windows AppUserModelDetails
 * for both packaged (`com.sitesign.desktop`) and dev (`com.sitesign.desktop.dev`) builds.
 */
export function applyWindowIcon(win: BrowserWindow): void {
  if (win.isDestroyed()) return
  const img = createAppWindowIcon()
  if (img && process.platform !== 'darwin') {
    win.setIcon(img)
  }
  if (process.platform === 'win32') {
    const effectiveAumid = getEffectiveAppUserModelId()
    const icoPath = resolveAppIconPath()
    win.setAppDetails({
      appId: effectiveAumid,
      appIconPath: app.isPackaged ? process.execPath : icoPath ?? process.execPath,
      appIconIndex: 0,
      relaunchCommand: app.isPackaged
        ? `"${process.execPath}"`
        : `"${process.execPath}" "${app.getAppPath()}"`,
      relaunchDisplayName: 'SiteSign'
    })
  }
}

export function createTrayIconImage(): NativeImage {
  if (cachedTrayIcon) return cachedTrayIcon
  const iconPath = resolveTrayIconPath()
  if (!iconPath) return nativeImage.createEmpty()
  const img = nativeImage.createFromPath(iconPath)
  if (img.isEmpty()) return img
  cachedTrayIcon =
    process.platform === 'darwin' ? img.resize({ width: 18, height: 18, quality: 'best' }) : img
  return cachedTrayIcon
}
