import { dialog, shell, type BrowserWindow, type WebContents } from 'electron'

export type NavigationUrlKind = 'web' | 'internal' | 'external_app' | 'blocked'

export type ExternalOpenOutcome = 'opened' | 'cancelled' | 'blocked' | 'deduped' | 'failed'

const MAX_EXTERNAL_URL_LENGTH = 4096
// Require >= 2 characters before `:` so single-letter Windows drive paths (C:\..., d:/...)
// are never misclassified as custom application protocols.
const VALID_PROTOCOL_RE = /^[a-z][a-z0-9+.-]{1,63}:$/i

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

const BLOCKED_PROTOCOLS = new Set<string>([
  // Browser & scripting
  'javascript:',
  'vbscript:',
  'jscript:',
  'livescript:',
  'mocha:',
  'view-source:',
  'chrome:',
  'chrome-extension:',
  'chrome-error:',
  'chrome-search:',
  'chrome-untrusted:',
  'devtools:',
  'edge:',
  'electron:',
  'ws:',
  'wss:',
  'filesystem:',
  'intent:',
  'mhtml:',
  'mk:',
  'res:',
  'its:',
  'ms-its:',
  // Local / network filesystems
  'file:',
  'smb:',
  'cifs:',
  'ftp:',
  'ftps:',
  'sftp:',
  'dav:',
  'webdav:',
  'nfs:',
  'afp:',
  'tftp:',
  // Windows shell / Office / exploit / remote admin protocols
  'cmd:',
  'command:',
  'powershell:',
  'pwsh:',
  'shell:',
  'wscript:',
  'cscript:',
  'hta:',
  'reg:',
  'ms-msdt:',
  'search-ms:',
  'search:',
  'ms-appinstaller:',
  'ms-officecmd:',
  'ms-cxh:',
  'ms-help:',
  'ms-word:',
  'ms-excel:',
  'ms-powerpoint:',
  'ms-access:',
  'ms-visio:',
  'ms-project:',
  'ms-publisher:',
  'ms-spd:',
  'ms-settings:',
  'ms-windows-store-internal:',
  'ldap:',
  'ldaps:',
  'telnet:',
  'rlogin:',
  'ssh:',
  'slogin:',
  'rdp:',
  'vnc:'
])

export function classifyNavigationUrl(rawUrl: string): NavigationUrlKind {
  const trimmed = (rawUrl || '').trim()
  if (!trimmed || trimmed.length > MAX_EXTERNAL_URL_LENGTH || hasControlChar(trimmed)) {
    return 'blocked'
  }
  if (trimmed.startsWith('\\\\') || /^[a-zA-Z]:[\\/]/.test(trimmed)) {
    return 'blocked'
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return 'blocked'
  }

  const protocol = parsed.protocol.toLowerCase()
  if (protocol === 'http:' || protocol === 'https:') {
    return 'web'
  }
  if (protocol === 'about:' || protocol === 'blob:' || protocol === 'data:') {
    return 'internal'
  }
  if (!VALID_PROTOCOL_RE.test(protocol) || BLOCKED_PROTOCOLS.has(protocol)) {
    return 'blocked'
  }
  return 'external_app'
}

export function formatExternalUrlPreview(rawUrl: string, maxLen: number = 160): string {
  const clean = (rawUrl || '').trim().replace(/\s+/g, ' ')
  if (clean.length <= maxLen) return clean
  return `${clean.slice(0, maxLen)}…`
}

function extractOriginLabel(sourceUrl?: string): string {
  if (!sourceUrl) return ''
  try {
    const parsed = new URL(sourceUrl)
    if (parsed.origin && parsed.origin !== 'null') return parsed.origin
  } catch {
    // ignore
  }
  return ''
}

export interface ExternalProtocolConfirmParams {
  protocol: string
  url: string
  previewUrl: string
  sourceOrigin: string
}

export interface ExternalProtocolLauncherOptions {
  getParentWindow?: () => BrowserWindow | null
  openExternal?: (url: string) => Promise<void>
  confirm?: (
    params: ExternalProtocolConfirmParams
  ) => Promise<{ confirmed: boolean; remember: boolean }>
  onNotice?: (message: string) => void
  now?: () => number
  dedupeWindowMs?: number
}

declare global {
  var sitesignE2eExternalOpens: Array<{ url: string; sourceOrigin: string }> | undefined
}

export class ExternalProtocolLauncher {
  private readonly getParentWindow?: () => BrowserWindow | null
  private readonly openExternalFn?: (url: string) => Promise<void>
  private readonly confirmFn?: (
    params: ExternalProtocolConfirmParams
  ) => Promise<{ confirmed: boolean; remember: boolean }>
  private readonly onNotice?: (message: string) => void
  private readonly now: () => number
  private readonly dedupeWindowMs: number
  private readonly trustedSessionKeys = new Set<string>()
  private readonly recentAttempts = new Map<string, number>()
  private readonly inFlightPrompts = new Set<string>()

  constructor(options: ExternalProtocolLauncherOptions = {}) {
    this.getParentWindow = options.getParentWindow
    this.openExternalFn = options.openExternal
    this.confirmFn = options.confirm
    this.onNotice = options.onNotice
    this.now = options.now ?? (() => Date.now())
    this.dedupeWindowMs = options.dedupeWindowMs ?? 800
  }

  async requestOpen(rawUrl: string, sourceUrl?: string): Promise<ExternalOpenOutcome> {
    const url = (rawUrl || '').trim()
    if (classifyNavigationUrl(url) !== 'external_app') {
      return 'blocked'
    }

    const protocol = new URL(url).protocol.toLowerCase()
    const sourceOrigin = extractOriginLabel(sourceUrl)
    const nowTs = this.now()

    const prevTs = this.recentAttempts.get(url)
    if (prevTs !== undefined && nowTs - prevTs < this.dedupeWindowMs) {
      return 'deduped'
    }
    this.recentAttempts.set(url, nowTs)
    if (this.recentAttempts.size > 64) {
      for (const [k, ts] of this.recentAttempts) {
        if (nowTs - ts >= this.dedupeWindowMs * 4) {
          this.recentAttempts.delete(k)
        }
      }
    }

    const trustKey = `${sourceOrigin || '*'}|${protocol}`

    // In E2E test runs without an injected mock, record external app invocations cleanly
    // without blocking headless tests on native OS dialogs or launching local OS apps.
    if (process.env.SITESIGN_E2E === '1' && !this.openExternalFn && !this.confirmFn) {
      globalThis.sitesignE2eExternalOpens ||= []
      globalThis.sitesignE2eExternalOpens.push({ url, sourceOrigin })
      return 'opened'
    }

    if (!this.trustedSessionKeys.has(trustKey)) {
      if (this.inFlightPrompts.has(trustKey)) {
        return 'deduped'
      }
      this.inFlightPrompts.add(trustKey)
      try {
        const previewUrl = formatExternalUrlPreview(url)
        const decision = this.confirmFn
          ? await this.confirmFn({ protocol, url, previewUrl, sourceOrigin })
          : await this.showNativeConfirmDialog({ protocol, url, previewUrl, sourceOrigin })
        if (!decision.confirmed) {
          return 'cancelled'
        }
        if (decision.remember) {
          this.trustedSessionKeys.add(trustKey)
        }
      } finally {
        this.inFlightPrompts.delete(trustKey)
      }
    }

    try {
      const openFn = this.openExternalFn ?? ((target: string) => shell.openExternal(target))
      await openFn(url)
      return 'opened'
    } catch {
      this.onNotice?.(`无法打开外部应用 (${protocol})，请确认本机已安装对应软件并注册协议`)
      return 'failed'
    }
  }

  private async showNativeConfirmDialog(
    params: ExternalProtocolConfirmParams
  ): Promise<{ confirmed: boolean; remember: boolean }> {
    const parent = this.getParentWindow?.()
    const detailLines: string[] = []
    if (params.sourceOrigin) {
      detailLines.push(`来源站点: ${params.sourceOrigin}`)
    }
    detailLines.push(`目标链接: ${params.previewUrl}`)

    const options: Electron.MessageBoxOptions = {
      type: 'question',
      title: '打开外部应用',
      message: `当前网页请求打开外部应用 (${params.protocol})`,
      detail: detailLines.join('\n'),
      buttons: ['打开外部应用', '取消'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
      checkboxLabel: `本次运行期间允许此站点直接打开 ${params.protocol} 链接`,
      checkboxChecked: false
    }

    const res =
      parent && !parent.isDestroyed()
        ? await dialog.showMessageBox(parent, options)
        : await dialog.showMessageBox(options)
    return {
      confirmed: res.response === 0,
      remember: Boolean(res.checkboxChecked)
    }
  }
}

export function attachExternalProtocolGuards(
  webContents: WebContents,
  options: {
    launcher: ExternalProtocolLauncher
    canOpenExternal: () => boolean
  }
): void {
  const handleNavigation = (event: { preventDefault: () => void }, url: string): void => {
    const kind = classifyNavigationUrl(url)
    if (kind === 'web' || kind === 'internal') return
    event.preventDefault()
    if (kind === 'external_app' && options.canOpenExternal()) {
      const sourceUrl = !webContents.isDestroyed() ? webContents.getURL() : ''
      void options.launcher.requestOpen(url, sourceUrl)
    }
  }

  webContents.on('will-frame-navigate', (details) => {
    handleNavigation(details, details.url)
  })

  webContents.on('will-redirect', (details) => {
    handleNavigation(details, details.url)
  })

  // Safety net: if Chromium emits ERR_UNKNOWN_URL_SCHEME (-302) for a custom app scheme
  // (e.g., certain iframe/script navigations), still hand it off cleanly (deduplicated).
  webContents.on('did-fail-load', (_event, errorCode, _errorDescription, validatedURL) => {
    if (errorCode !== -302) return
    if (classifyNavigationUrl(validatedURL) === 'external_app' && options.canOpenExternal()) {
      const sourceUrl = !webContents.isDestroyed() ? webContents.getURL() : ''
      void options.launcher.requestOpen(validatedURL, sourceUrl)
    }
  })
}
