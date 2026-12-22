import fs from 'fs'
import fsPromises from 'fs/promises'
import path from 'path'
import { app, shell } from 'electron'
import type { AppUpdateState, UpdateReleaseEntry } from '../../shared/types'
import {
  compareSemver,
  deriveReleasesListApiUrl,
  extractInstallerVersionFromFileName,
  GITHUB_LATEST_RELEASE_API_URL,
  GITHUB_RELEASES_PAGE_URL,
  hasPotentialIntermediateReleases,
  isNewerVersion,
  isTrustedUpdateUrl,
  normalizeVersionString,
  parseSemver,
  sanitizeReleaseNotes,
  selectReleaseAssetForPlatform,
  type GithubReleaseAssetLike
} from '../../shared/update-utils'

interface GithubReleaseResponse {
  tag_name?: string
  name?: string
  html_url?: string
  body?: string
  published_at?: string
  draft?: boolean
  prerelease?: boolean
  assets?: GithubReleaseAssetLike[]
}

export interface AppUpdaterOptions {
  currentVersion?: string
  updatesDir?: string
  apiUrl?: string
  platform?: string
  arch?: string
  isPortableWin?: boolean
  fetchFn?: typeof fetch
  openPathFn?: (filePath: string) => Promise<string>
  showItemInFolderFn?: (filePath: string) => void
  openExternalFn?: (url: string) => Promise<void>
  onChange?: (state: AppUpdateState) => void
  onRequestQuitForInstall?: () => void
}

declare global {
  var sitesignE2eInstalledUpdatePath: string | undefined
}

export function resolveCurrentAppVersion(deps?: {
  isPackaged?: boolean
  appVersion?: string
  electronVersion?: string
  candidatePackageJsonPaths?: string[]
}): string {
  const isPackaged = deps?.isPackaged ?? Boolean(app?.isPackaged)
  const rawAppVersion =
    deps?.appVersion ?? (typeof app?.getVersion === 'function' ? app.getVersion() : '')
  const electronVersion = deps?.electronVersion ?? process.versions.electron

  if (isPackaged && rawAppVersion) {
    return normalizeVersionString(rawAppVersion)
  }

  const candidates = deps?.candidatePackageJsonPaths ?? [
    ...(typeof app?.getAppPath === 'function' ? [path.join(app.getAppPath(), 'package.json')] : []),
    path.resolve(__dirname, '../../package.json'),
    path.join(process.cwd(), 'package.json')
  ]

  for (const pkgPath of candidates) {
    try {
      if (!fs.existsSync(pkgPath)) continue
      const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as { version?: unknown }
      if (typeof parsed.version === 'string' && parsed.version.trim()) {
        return normalizeVersionString(parsed.version)
      }
    } catch {
      // try next candidate
    }
  }

  if (rawAppVersion && rawAppVersion !== electronVersion) {
    return normalizeVersionString(rawAppVersion)
  }
  return '0.0.0'
}

function sanitizeAssetFileName(rawName: string): string {
  const base = path.basename(rawName || '').trim()
  if (!base || base === '.' || base === '..' || /[\\/:*?"<>|]/.test(base)) {
    throw new Error('更新包文件名无效')
  }
  return base
}

export class AppUpdater {
  private readonly currentVersion: string
  private readonly updatesDir: string
  private readonly apiUrl: string
  private readonly allowLoopback: boolean
  private readonly platform: string
  private readonly arch: string
  private readonly isPortableWin: boolean
  private readonly fetchFn: typeof fetch
  private readonly openPathFn: (filePath: string) => Promise<string>
  private readonly hasCustomOpenPath: boolean
  private readonly showItemInFolderFn: (filePath: string) => void
  private readonly openExternalFn: (url: string) => Promise<void>
  private readonly onChange?: (state: AppUpdateState) => void
  private readonly onRequestQuitForInstall?: () => void

  private state: AppUpdateState
  private startupTimer: NodeJS.Timeout | null = null
  private cleanupTimer: NodeJS.Timeout | null = null
  private downloadAbort: AbortController | null = null
  private activeDownloadPartPath: string | null = null

  constructor(options: AppUpdaterOptions = {}) {
    const envApiUrl = process.env.SITESIGN_UPDATE_API_URL?.trim()
    this.currentVersion = normalizeVersionString(
      options.currentVersion ?? resolveCurrentAppVersion()
    )
    this.updatesDir =
      options.updatesDir ??
      (typeof app?.getPath === 'function'
        ? path.join(app.getPath('userData'), 'updates')
        : path.join(process.cwd(), 'updates'))
    this.apiUrl = options.apiUrl ?? envApiUrl ?? GITHUB_LATEST_RELEASE_API_URL
    this.allowLoopback = Boolean(envApiUrl || options.apiUrl)
    this.platform = options.platform ?? process.platform
    this.arch = options.arch ?? process.arch
    this.isPortableWin = options.isPortableWin ?? Boolean(process.env.PORTABLE_EXECUTABLE_FILE)
    this.fetchFn = options.fetchFn ?? fetch
    this.openPathFn = options.openPathFn ?? ((p) => shell.openPath(p))
    this.hasCustomOpenPath = Boolean(options.openPathFn)
    this.showItemInFolderFn = options.showItemInFolderFn ?? ((p) => shell.showItemInFolder(p))
    this.openExternalFn = options.openExternalFn ?? ((u) => shell.openExternal(u))
    this.onChange = options.onChange
    this.onRequestQuitForInstall = options.onRequestQuitForInstall

    this.state = {
      status: 'idle',
      currentVersion: this.currentVersion
    }
  }

  getState(): AppUpdateState {
    return {
      ...this.state,
      asset: this.state.asset ? { ...this.state.asset } : undefined,
      releaseHistory: this.state.releaseHistory?.map((entry) => ({ ...entry }))
    }
  }

  private setState(next: AppUpdateState): AppUpdateState {
    this.state = next
    this.onChange?.(this.getState())
    return this.getState()
  }

  startAutoCheck(getEnabled: () => boolean, delayMs: number = 12_000): void {
    this.stopStartupTimer()
    if (process.env.SITESIGN_E2E === '1') return
    this.startupTimer = setTimeout(() => {
      this.startupTimer = null
      if (!getEnabled()) return
      void this.checkForUpdates({ silent: true })
    }, delayMs)
  }

  /**
   * Schedules a deferred cleanup of historical installer binaries in updatesDir after app boot
   * (5s delay lets a freshly-exited Windows NSIS installer release its file handle).
   * Strictly touches only recognized SiteSign installer packages inside updatesDir.
   */
  scheduleStartupCleanup(delayMs: number = 5_000): void {
    this.stopCleanupTimer()
    this.cleanupTimer = setTimeout(() => {
      this.cleanupTimer = null
      void this.cleanupStaleInstallersAsync()
    }, delayMs)
  }

  private isStaleInstallerCandidate(
    entry: fs.Dirent,
    resolvedDir: string,
    keepLower: string | undefined,
    activePartResolved: string | null,
    hasValidThreshold: boolean,
    thresholdVersion: string
  ): string | null {
    // Never touch subdirectories, symlinks, or non-regular files
    if (!entry.isFile()) return null
    if (keepLower && entry.name.toLowerCase() === keepLower) return null

    const fullPath = path.resolve(resolvedDir, entry.name)
    if (!fullPath.startsWith(`${resolvedDir}${path.sep}`)) return null

    if (entry.name.toLowerCase().endsWith('.part')) {
      if (!this.downloadAbort && fullPath !== activePartResolved) {
        const baseName = entry.name.slice(0, -'.part'.length)
        if (extractInstallerVersionFromFileName(baseName) !== null) {
          return fullPath
        }
      }
      return null
    }

    if (hasValidThreshold) {
      const fileVersion = extractInstallerVersionFromFileName(entry.name)
      if (fileVersion && compareSemver(fileVersion, thresholdVersion) <= 0) {
        return fullPath
      }
    }
    return null
  }

  cleanupStaleInstallers(options?: {
    keepFileName?: string
    maxVersionToRemove?: string
  }): { removed: string[] } {
    const removed: string[] = []
    const resolvedDir = path.resolve(this.updatesDir)
    if (!fs.existsSync(resolvedDir)) return { removed }

    const thresholdVersion = normalizeVersionString(
      options?.maxVersionToRemove ?? this.currentVersion
    )
    const hasValidThreshold = Boolean(parseSemver(thresholdVersion))
    const keepLower = options?.keepFileName?.trim().toLowerCase()
    const activePartResolved = this.activeDownloadPartPath
      ? path.resolve(this.activeDownloadPartPath)
      : null

    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(resolvedDir, { withFileTypes: true })
    } catch {
      return { removed }
    }

    for (const entry of entries) {
      const fullPath = this.isStaleInstallerCandidate(
        entry,
        resolvedDir,
        keepLower,
        activePartResolved,
        hasValidThreshold,
        thresholdVersion
      )
      if (!fullPath) continue
      try {
        fs.rmSync(fullPath, { force: true })
        removed.push(entry.name)
      } catch {
        // Ignore transient OS locks (e.g. NSIS installer still exiting); retried on next check/boot
      }
    }

    return { removed }
  }

  async cleanupStaleInstallersAsync(options?: {
    keepFileName?: string
    maxVersionToRemove?: string
  }): Promise<{ removed: string[] }> {
    const removed: string[] = []
    const resolvedDir = path.resolve(this.updatesDir)

    let entries: fs.Dirent[]
    try {
      entries = await fsPromises.readdir(resolvedDir, { withFileTypes: true })
    } catch {
      return { removed }
    }

    const thresholdVersion = normalizeVersionString(
      options?.maxVersionToRemove ?? this.currentVersion
    )
    const hasValidThreshold = Boolean(parseSemver(thresholdVersion))
    const keepLower = options?.keepFileName?.trim().toLowerCase()
    const activePartResolved = this.activeDownloadPartPath
      ? path.resolve(this.activeDownloadPartPath)
      : null

    await Promise.all(
      entries.map(async (entry) => {
        const fullPath = this.isStaleInstallerCandidate(
          entry,
          resolvedDir,
          keepLower,
          activePartResolved,
          hasValidThreshold,
          thresholdVersion
        )
        if (!fullPath) return
        try {
          await fsPromises.rm(fullPath, { force: true })
          removed.push(entry.name)
        } catch {
          // Ignore transient OS locks; retried on next check/boot
        }
      })
    )

    return { removed }
  }

  private stopStartupTimer(): void {
    if (this.startupTimer) {
      clearTimeout(this.startupTimer)
      this.startupTimer = null
    }
  }

  private stopCleanupTimer(): void {
    if (this.cleanupTimer) {
      clearTimeout(this.cleanupTimer)
      this.cleanupTimer = null
    }
  }

  stop(): void {
    this.stopStartupTimer()
    this.stopCleanupTimer()
    if (this.downloadAbort && !this.downloadAbort.signal.aborted) {
      this.downloadAbort.abort()
    }
    this.downloadAbort = null
    this.activeDownloadPartPath = null
  }

  dismissNotice(): AppUpdateState {
    return this.setState({
      ...this.state,
      dismissed: true
    })
  }

  private async fetchReleaseHistoryBetween(
    latestEntry: UpdateReleaseEntry
  ): Promise<UpdateReleaseEntry[]> {
    if (!hasPotentialIntermediateReleases(this.currentVersion, latestEntry.version)) {
      return [latestEntry]
    }
    const listUrl = deriveReleasesListApiUrl(this.apiUrl)
    if (!listUrl) {
      return [latestEntry]
    }

    try {
      const res = await this.fetchFn(listUrl, {
        method: 'GET',
        signal: AbortSignal.timeout(8_000),
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `SiteSign-Updater/${this.currentVersion}`
        }
      })
      if (!res.ok) return [latestEntry]
      const list = (await res.json()) as unknown
      if (!Array.isArray(list)) return [latestEntry]

      const includePrerelease = Boolean(parseSemver(latestEntry.version)?.prerelease.length)
      const byVersion = new Map<string, UpdateReleaseEntry>([[latestEntry.version, latestEntry]])

      for (const item of list) {
        if (!item || typeof item !== 'object') continue
        const rel = item as GithubReleaseResponse
        if (rel.draft) continue
        if (rel.prerelease && !includePrerelease) continue
        const ver = normalizeVersionString((rel.tag_name || '').trim())
        if (!ver || !parseSemver(ver)) continue
        if (compareSemver(ver, this.currentVersion) <= 0) continue
        if (compareSemver(ver, latestEntry.version) > 0) continue
        if (byVersion.has(ver)) continue

        byVersion.set(ver, {
          version: ver,
          name: (rel.name || `SiteSign v${ver}`).trim(),
          publishedAt: rel.published_at,
          notes: sanitizeReleaseNotes(rel.body)
        })
      }

      return [...byVersion.values()]
        .sort((a, b) => compareSemver(b.version, a.version))
        .slice(0, 20)
    } catch {
      return [latestEntry]
    }
  }

  async checkForUpdates(options?: { silent?: boolean }): Promise<AppUpdateState> {
    if (this.state.status === 'checking' || this.state.status === 'downloading') {
      return this.getState()
    }

    const silent = Boolean(options?.silent)
    const prev = this.getState()
    if (!silent) {
      this.setState({
        ...prev,
        status: 'checking',
        error: undefined
      })
    }

    try {
      const res = await this.fetchFn(this.apiUrl, {
        method: 'GET',
        signal: AbortSignal.timeout(15_000),
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `SiteSign-Updater/${this.currentVersion}`
        }
      })

      if (res.status === 404) {
        if (silent) return this.getState()
        return this.setState({
          status: 'error',
          currentVersion: this.currentVersion,
          checkedAt: new Date().toISOString(),
          error: 'GitHub 仓库暂无已发布的正式版本'
        })
      }

      if (res.status === 403) {
        if (silent) return this.getState()
        return this.setState({
          status: 'error',
          currentVersion: this.currentVersion,
          checkedAt: new Date().toISOString(),
          error: 'GitHub API 访问受限，请稍后重试或直接打开发布页查看'
        })
      }

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`)
      }

      const data = (await res.json()) as GithubReleaseResponse
      const tagName = (data.tag_name || '').trim()
      const latestVersion = normalizeVersionString(tagName)
      const releaseUrl =
        data.html_url && isTrustedUpdateUrl(data.html_url, this.allowLoopback)
          ? data.html_url
          : GITHUB_RELEASES_PAGE_URL
      const checkedAt = new Date().toISOString()

      if (data.draft || !latestVersion || !isNewerVersion(latestVersion, this.currentVersion)) {
        await this.cleanupStaleInstallersAsync()
        return this.setState({
          status: 'up_to_date',
          currentVersion: this.currentVersion,
          latestVersion: latestVersion || this.currentVersion,
          releaseUrl,
          publishedAt: data.published_at,
          checkedAt
        })
      }

      const asset = selectReleaseAssetForPlatform(Array.isArray(data.assets) ? data.assets : [], {
        platform: this.platform,
        arch: this.arch,
        isPortableWin: this.isPortableWin,
        allowLoopback: this.allowLoopback
      })

      // Reuse already-downloaded verified file if user checked again
      let existingDownloadedPath: string | undefined
      if (asset) {
        try {
          const safeName = sanitizeAssetFileName(asset.name)
          const candidatePath = path.join(this.updatesDir, safeName)
          if (fs.existsSync(candidatePath)) {
            const stat = fs.statSync(candidatePath)
            if (stat.isFile() && stat.size > 0 && (asset.size === 0 || stat.size === asset.size)) {
              existingDownloadedPath = candidatePath
            }
          }
        } catch {
          existingDownloadedPath = undefined
        }
      }

      const keepDismissed = silent && prev.dismissed && prev.latestVersion === latestVersion
      await this.cleanupStaleInstallersAsync({
        keepFileName: existingDownloadedPath ? path.basename(existingDownloadedPath) : undefined
      })
      const releaseName = (data.name || `SiteSign v${latestVersion}`).trim()
      const releaseNotes = sanitizeReleaseNotes(data.body)
      const latestEntry: UpdateReleaseEntry = {
        version: latestVersion,
        name: releaseName,
        publishedAt: data.published_at,
        notes: releaseNotes
      }
      const releaseHistory = await this.fetchReleaseHistoryBetween(latestEntry)

      return this.setState({
        status: existingDownloadedPath ? 'downloaded' : 'available',
        currentVersion: this.currentVersion,
        latestVersion,
        releaseUrl,
        releaseName,
        releaseNotes,
        releaseHistory,
        publishedAt: data.published_at,
        asset,
        downloadedBytes: existingDownloadedPath ? asset?.size : undefined,
        totalBytes: asset?.size,
        progressPercent: existingDownloadedPath ? 100 : undefined,
        downloadedPath: existingDownloadedPath,
        dismissed: keepDismissed,
        checkedAt
      })
    } catch (err) {
      if (silent) {
        return this.getState()
      }
      const detail = err instanceof Error ? err.message : String(err)
      return this.setState({
        ...prev,
        status: 'error',
        currentVersion: this.currentVersion,
        checkedAt: new Date().toISOString(),
        error: `检查更新失败，请检查网络连接后重试 (${detail})`
      })
    }
  }

  private async streamResponseToPartFile(
    res: Response,
    partPath: string,
    totalBytes: number
  ): Promise<number> {
    const writer = fs.createWriteStream(partPath)
    const streamError = new Promise<never>((_resolve, reject) => {
      writer.once('error', reject)
    })

    let downloadedBytes = 0
    let lastEmitAt = 0
    let lastPct = -1

    const emitProgress = (force: boolean): void => {
      const now = Date.now()
      const pct =
        totalBytes > 0 ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)) : 0
      if (!force && now - lastEmitAt < 150 && pct === lastPct) return
      lastEmitAt = now
      lastPct = pct
      this.setState({
        ...this.state,
        status: 'downloading',
        downloadedBytes,
        totalBytes: totalBytes || undefined,
        progressPercent: pct
      })
    }

    try {
      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader()
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          if (value && value.byteLength > 0) {
            downloadedBytes += value.byteLength
            const canContinue = writer.write(Buffer.from(value))
            if (!canContinue) {
              await Promise.race([
                new Promise<void>((resolve) => writer.once('drain', resolve)),
                streamError
              ])
            }
            emitProgress(false)
          }
        }
      } else {
        const buf = Buffer.from(await res.arrayBuffer())
        downloadedBytes = buf.byteLength
        writer.write(buf)
      }

      await Promise.race([new Promise<void>((resolve) => writer.end(resolve)), streamError])
      return downloadedBytes
    } catch (err) {
      try {
        writer.destroy()
      } catch {
        // ignore
      }
      throw err
    }
  }

  async downloadUpdate(): Promise<AppUpdateState> {
    if (this.state.status === 'downloading') return this.getState()
    const asset = this.state.asset
    if (!asset) {
      return this.setState({
        ...this.state,
        status: 'error',
        error: '当前版本未找到适配本系统的安装包，请前往 GitHub 发布页手动下载'
      })
    }
    if (!isTrustedUpdateUrl(asset.downloadUrl, this.allowLoopback)) {
      return this.setState({
        ...this.state,
        status: 'error',
        error: '更新包下载地址不在受信任的 GitHub 域名范围内'
      })
    }

    let safeName: string
    try {
      safeName = sanitizeAssetFileName(asset.name)
    } catch (err) {
      return this.setState({
        ...this.state,
        status: 'error',
        error: err instanceof Error ? err.message : '更新包文件名无效'
      })
    }

    fs.mkdirSync(this.updatesDir, { recursive: true })
    const finalPath = path.join(this.updatesDir, safeName)
    const partPath = `${finalPath}.part`

    const controller = new AbortController()
    this.downloadAbort = controller
    this.activeDownloadPartPath = partPath

    this.setState({
      ...this.state,
      status: 'downloading',
      downloadedBytes: 0,
      totalBytes: asset.size || undefined,
      progressPercent: 0,
      downloadedPath: undefined,
      dismissed: false,
      error: undefined
    })

    try {
      const res = await this.fetchFn(asset.downloadUrl, {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'User-Agent': `SiteSign-Updater/${this.currentVersion}`
        }
      })
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`)
      }
      if (res.url && !isTrustedUpdateUrl(res.url, this.allowLoopback)) {
        throw new Error('下载跳转目标域名不受信任')
      }

      const headerLen = Number(res.headers.get('content-length') || '0')
      const totalBytes =
        Number.isFinite(headerLen) && headerLen > 0 ? headerLen : asset.size || 0

      const downloadedBytes = await this.streamResponseToPartFile(res, partPath, totalBytes)

      if (downloadedBytes <= 0 || (asset.size > 0 && downloadedBytes !== asset.size)) {
        throw new Error('下载文件大小校验不匹配，请重新下载')
      }

      if (fs.existsSync(finalPath)) {
        fs.rmSync(finalPath, { force: true })
      }
      fs.renameSync(partPath, finalPath)
      if (this.downloadAbort === controller) {
        this.downloadAbort = null
        this.activeDownloadPartPath = null
      }
      await this.cleanupStaleInstallersAsync({
        keepFileName: safeName,
        maxVersionToRemove:
          this.state.latestVersion ||
          extractInstallerVersionFromFileName(safeName) ||
          this.currentVersion
      })

      return this.setState({
        ...this.state,
        status: 'downloaded',
        downloadedBytes,
        totalBytes: totalBytes || downloadedBytes,
        progressPercent: 100,
        downloadedPath: finalPath,
        error: undefined
      })
    } catch (err) {
      try {
        if (fs.existsSync(partPath)) fs.rmSync(partPath, { force: true })
      } catch {
        // ignore
      }

      if (controller.signal.aborted) {
        return this.setState({
          ...this.state,
          status: 'available',
          downloadedBytes: undefined,
          progressPercent: undefined,
          error: undefined
        })
      }

      const msg = err instanceof Error ? err.message : String(err)
      return this.setState({
        ...this.state,
        status: 'error',
        downloadedBytes: undefined,
        progressPercent: undefined,
        error: `下载更新包失败 (${msg})`
      })
    } finally {
      if (this.downloadAbort === controller) {
        this.downloadAbort = null
        this.activeDownloadPartPath = null
      }
    }
  }

  cancelDownload(): AppUpdateState {
    if (this.downloadAbort && !this.downloadAbort.signal.aborted) {
      this.downloadAbort.abort()
    }
    if (this.state.status === 'downloading') {
      return this.setState({
        ...this.state,
        status: 'available',
        downloadedBytes: undefined,
        progressPercent: undefined,
        error: undefined
      })
    }
    return this.getState()
  }

  async installDownloadedUpdate(): Promise<{ launched: boolean; mode: 'installer' | 'folder' }> {
    const filePath = this.state.downloadedPath
    const asset = this.state.asset
    if (this.state.status !== 'downloaded' || !filePath || !fs.existsSync(filePath)) {
      throw new Error('更新包不存在，请重新下载')
    }

    // Strict containment check: only ever launch files inside updatesDir
    const resolvedDir = path.resolve(this.updatesDir)
    const resolvedFile = path.resolve(filePath)
    if (!resolvedFile.startsWith(`${resolvedDir}${path.sep}`)) {
      throw new Error('更新包路径异常')
    }

    const isDirectInstaller =
      (this.platform === 'win32' && asset?.kind === 'nsis') ||
      (this.platform === 'darwin' && asset?.kind === 'dmg')

    if (process.env.SITESIGN_E2E === '1' && !this.hasCustomOpenPath) {
      globalThis.sitesignE2eInstalledUpdatePath = resolvedFile
      return { launched: true, mode: isDirectInstaller ? 'installer' : 'folder' }
    }

    if (isDirectInstaller) {
      const openErr = await this.openPathFn(resolvedFile)
      if (openErr) {
        throw new Error(`启动安装程序失败: ${openErr}`)
      }
      if (this.platform === 'win32' && asset?.kind === 'nsis') {
        this.onRequestQuitForInstall?.()
      }
      return { launched: true, mode: 'installer' }
    }

    this.showItemInFolderFn(resolvedFile)
    return { launched: true, mode: 'folder' }
  }

  async openReleasePage(): Promise<void> {
    const target =
      this.state.releaseUrl && isTrustedUpdateUrl(this.state.releaseUrl, this.allowLoopback)
        ? this.state.releaseUrl
        : GITHUB_RELEASES_PAGE_URL
    await this.openExternalFn(target)
  }
}
