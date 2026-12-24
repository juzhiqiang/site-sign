import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getVersion: () => '45.6.1',
    getAppPath: () => process.cwd(),
    getPath: () => os.tmpdir()
  },
  shell: {
    openExternal: vi.fn(async () => {}),
    openPath: vi.fn(async () => ''),
    showItemInFolder: vi.fn()
  }
}))

import {
  compareSemver,
  deriveReleasesListApiUrl,
  extractInstallerVersionFromFileName,
  formatBytes,
  hasPotentialIntermediateReleases,
  isNewerVersion,
  isTrustedUpdateUrl,
  selectReleaseAssetForPlatform
} from '../../src/shared/update-utils'
import { AppUpdater, resolveCurrentAppVersion } from '../../src/main/utils/app-updater'

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sitesign-updater-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('update-utils SemVer comparison, asset selection, and URL trust', () => {
  it('compares SemVer versions accurately including v-prefixes and prereleases', () => {
    expect(compareSemver('v1.5.0', '1.4.0')).toBeGreaterThan(0)
    expect(compareSemver('1.4.10', '1.4.2')).toBeGreaterThan(0)
    expect(compareSemver('1.5.0', '1.5.0-rc.1')).toBeGreaterThan(0)
    expect(compareSemver('1.5.0-beta.2', '1.5.0-beta.1')).toBeGreaterThan(0)
    expect(compareSemver('1.4.0', 'v1.4.0')).toBe(0)

    expect(isNewerVersion('v1.5.0', '1.4.0')).toBe(true)
    expect(isNewerVersion('v1.4.0', '1.4.0')).toBe(false)
    expect(isNewerVersion('v1.3.9', '1.4.0')).toBe(false)
    expect(isNewerVersion('not-a-version', '1.4.0')).toBe(false)
  })

  it('matches the right release artifact for Windows NSIS, Windows Portable, macOS arm64/x64, and Linux', () => {
    const assets = [
      {
        name: 'SiteSign-1.5.0-win-x64-setup.exe',
        browser_download_url: 'https://github.com/juzhiqiang/site-sign/releases/download/v1.5.0/SiteSign-1.5.0-win-x64-setup.exe',
        size: 82_000_000
      },
      {
        name: 'SiteSign-1.5.0-win-x64-portable.exe',
        browser_download_url: 'https://github.com/juzhiqiang/site-sign/releases/download/v1.5.0/SiteSign-1.5.0-win-x64-portable.exe',
        size: 81_000_000
      },
      {
        name: 'SiteSign-1.5.0-mac-arm64.dmg',
        browser_download_url: 'https://github.com/juzhiqiang/site-sign/releases/download/v1.5.0/SiteSign-1.5.0-mac-arm64.dmg',
        size: 95_000_000
      },
      {
        name: 'SiteSign-1.5.0-mac-x64.dmg',
        browser_download_url: 'https://github.com/juzhiqiang/site-sign/releases/download/v1.5.0/SiteSign-1.5.0-mac-x64.dmg',
        size: 98_000_000
      },
      {
        name: 'SiteSign-1.5.0-linux-x64.AppImage',
        browser_download_url: 'https://github.com/juzhiqiang/site-sign/releases/download/v1.5.0/SiteSign-1.5.0-linux-x64.AppImage',
        size: 90_000_000
      },
      {
        name: 'SiteSign-1.5.0-linux-x64.deb',
        browser_download_url: 'https://github.com/juzhiqiang/site-sign/releases/download/v1.5.0/SiteSign-1.5.0-linux-x64.deb',
        size: 65_000_000
      }
    ]

    expect(
      selectReleaseAssetForPlatform(assets, { platform: 'win32', arch: 'x64', isPortableWin: false })
    ).toMatchObject({ name: 'SiteSign-1.5.0-win-x64-setup.exe', kind: 'nsis' })

    expect(
      selectReleaseAssetForPlatform(assets, { platform: 'win32', arch: 'x64', isPortableWin: true })
    ).toMatchObject({ name: 'SiteSign-1.5.0-win-x64-portable.exe', kind: 'portable' })

    expect(
      selectReleaseAssetForPlatform(assets, { platform: 'darwin', arch: 'arm64' })
    ).toMatchObject({ name: 'SiteSign-1.5.0-mac-arm64.dmg', kind: 'dmg' })

    expect(
      selectReleaseAssetForPlatform(assets, { platform: 'darwin', arch: 'x64' })
    ).toMatchObject({ name: 'SiteSign-1.5.0-mac-x64.dmg', kind: 'dmg' })

    expect(
      selectReleaseAssetForPlatform(assets, { platform: 'linux', arch: 'x64' })
    ).toMatchObject({ name: 'SiteSign-1.5.0-linux-x64.AppImage', kind: 'appimage' })
  })

  it('restricts update URLs to trusted GitHub hosts and formats byte sizes cleanly', () => {
    expect(isTrustedUpdateUrl('https://github.com/juzhiqiang/site-sign/releases/tag/v1.5.0')).toBe(true)
    expect(
      isTrustedUpdateUrl('https://objects.githubusercontent.com/github-production-release-asset/foo')
    ).toBe(true)
    expect(isTrustedUpdateUrl('https://evil.example.com/SiteSign-setup.exe')).toBe(false)
    expect(isTrustedUpdateUrl('http://github.com/juzhiqiang/site-sign')).toBe(false)
    expect(isTrustedUpdateUrl('file:///C:/Windows/calc.exe')).toBe(false)
    expect(isTrustedUpdateUrl('http://127.0.0.1:9999/release.exe', true)).toBe(true)

    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(2048)).toBe('2.0 KB')
    expect(formatBytes(15 * 1024 * 1024)).toBe('15.0 MB')
  })

  it('resolves package.json version instead of Electron runtime version when unpackaged', () => {
    const dir = makeTempDir()
    const pkgPath = path.join(dir, 'package.json')
    fs.writeFileSync(pkgPath, JSON.stringify({ name: 'site-sign', version: '1.4.0' }), 'utf-8')

    expect(
      resolveCurrentAppVersion({
        isPackaged: false,
        appVersion: '45.6.1',
        electronVersion: '45.6.1',
        candidatePackageJsonPaths: [pkgPath]
      })
    ).toBe('1.4.0')

    expect(
      resolveCurrentAppVersion({
        isPackaged: true,
        appVersion: '1.5.0',
        electronVersion: '45.6.1',
        candidatePackageJsonPaths: [pkgPath]
      })
    ).toBe('1.5.0')
  })
})

describe('AppUpdater check, download, cancel, and install workflow', () => {
  it('checks GitHub Releases, downloads asset atomically with progress, and launches NSIS installer then requests quit', async () => {
    const dir = makeTempDir()
    const payload = Buffer.from('SITESIGN-FAKE-INSTALLER-PAYLOAD-BYTES')
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/releases/latest')) {
        return new Response(
          JSON.stringify({
            tag_name: 'v1.6.0',
            name: 'SiteSign v1.6.0',
            html_url: 'https://github.com/juzhiqiang/site-sign/releases/tag/v1.6.0',
            body: '### Added\n- 新增应用内检查更新与下载安装',
            published_at: '2026-12-16T06:00:00Z',
            assets: [
              {
                name: 'SiteSign-1.6.0-win-x64-setup.exe',
                browser_download_url:
                  'https://github.com/juzhiqiang/site-sign/releases/download/v1.6.0/SiteSign-1.6.0-win-x64-setup.exe',
                size: payload.byteLength
              }
            ]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      return new Response(payload, {
        status: 200,
        headers: { 'content-length': String(payload.byteLength) }
      })
    })

    const launchedPaths: string[] = []
    const onRequestQuitForInstall = vi.fn()
    const onChange = vi.fn()

    const updater = new AppUpdater({
      currentVersion: '1.4.0',
      updatesDir: dir,
      platform: 'win32',
      arch: 'x64',
      isPortableWin: false,
      fetchFn: fetchMock as unknown as typeof fetch,
      openPathFn: async (p) => {
        launchedPaths.push(p)
        return ''
      },
      showItemInFolderFn: vi.fn(),
      openExternalFn: vi.fn(async () => {}),
      onChange,
      onRequestQuitForInstall
    })

    const checked = await updater.checkForUpdates()
    expect(checked.status).toBe('available')
    expect(checked.latestVersion).toBe('1.6.0')
    expect(checked.asset?.name).toBe('SiteSign-1.6.0-win-x64-setup.exe')

    const downloaded = await updater.downloadUpdate()
    expect(downloaded.status).toBe('downloaded')
    expect(downloaded.progressPercent).toBe(100)
    expect(downloaded.downloadedPath).toBe(path.join(dir, 'SiteSign-1.6.0-win-x64-setup.exe'))
    expect(fs.readFileSync(downloaded.downloadedPath!).equals(payload)).toBe(true)

    const installRes = await updater.installDownloadedUpdate()
    expect(installRes).toEqual({ launched: true, mode: 'installer' })
    expect(launchedPaths).toEqual([downloaded.downloadedPath])
    expect(onRequestQuitForInstall).toHaveBeenCalledTimes(1)
  })

  it('reports up_to_date when remote version equals or is older than local version, and stays silent on startup errors', async () => {
    const dir = makeTempDir()
    const updaterSame = new AppUpdater({
      currentVersion: '1.5.0',
      updatesDir: dir,
      fetchFn: (async () =>
        new Response(
          JSON.stringify({
            tag_name: 'v1.5.0',
            html_url: 'https://github.com/juzhiqiang/site-sign/releases/tag/v1.5.0',
            assets: []
          }),
          { status: 200 }
        )) as unknown as typeof fetch,
      onChange: vi.fn()
    })
    const st = await updaterSame.checkForUpdates()
    expect(st.status).toBe('up_to_date')

    const updaterErr = new AppUpdater({
      currentVersion: '1.5.0',
      updatesDir: dir,
      fetchFn: (async () => {
        throw new Error('offline')
      }) as unknown as typeof fetch,
      onChange: vi.fn()
    })
    const silentRes = await updaterErr.checkForUpdates({ silent: true })
    expect(silentRes.status).toBe('idle')
    expect(silentRes.error).toBeUndefined()

    const manualRes = await updaterErr.checkForUpdates({ silent: false })
    expect(manualRes.status).toBe('error')
    expect(manualRes.error).toContain('检查更新失败')
  })

  it('reveals downloaded portable executable in folder without forcing quit', async () => {
    const dir = makeTempDir()
    const payload = Buffer.from('PORTABLE-BINARY')
    const showItemInFolderFn = vi.fn()
    const onRequestQuitForInstall = vi.fn()

    const updater = new AppUpdater({
      currentVersion: '1.4.0',
      updatesDir: dir,
      platform: 'win32',
      arch: 'x64',
      isPortableWin: true,
      fetchFn: (async (url: string) => {
        if (url.includes('/releases/latest')) {
          return new Response(
            JSON.stringify({
              tag_name: 'v1.5.0',
              html_url: 'https://github.com/juzhiqiang/site-sign/releases/tag/v1.5.0',
              assets: [
                {
                  name: 'SiteSign-1.5.0-win-x64-portable.exe',
                  browser_download_url:
                    'https://github.com/juzhiqiang/site-sign/releases/download/v1.5.0/SiteSign-1.5.0-win-x64-portable.exe',
                  size: payload.byteLength
                }
              ]
            }),
            { status: 200 }
          )
        }
        return new Response(payload, { status: 200 })
      }) as unknown as typeof fetch,
      showItemInFolderFn,
      onRequestQuitForInstall,
      onChange: vi.fn()
    })

    await updater.checkForUpdates()
    await updater.downloadUpdate()
    const res = await updater.installDownloadedUpdate()
    expect(res).toEqual({ launched: true, mode: 'folder' })
    expect(showItemInFolderFn).toHaveBeenCalledTimes(1)
    expect(onRequestQuitForInstall).not.toHaveBeenCalled()
  })

  it('extracts SemVer only from SiteSign installer filenames and ignores unrelated or data files', () => {
    expect(extractInstallerVersionFromFileName('SiteSign-1.7.1-win-x64-setup.exe')).toBe('1.7.1')
    expect(extractInstallerVersionFromFileName('SiteSign-1.7.1-win-x64-portable.exe')).toBe('1.7.1')
    expect(extractInstallerVersionFromFileName('SiteSign-1.7.1-mac-arm64.dmg')).toBe('1.7.1')
    expect(extractInstallerVersionFromFileName('SiteSign-1.7.1-linux-x64.AppImage')).toBe('1.7.1')
    expect(extractInstallerVersionFromFileName('SiteSign-1.7.1-linux-x64.deb')).toBe('1.7.1')
    expect(extractInstallerVersionFromFileName('SiteSign-v1.8.0-rc.1-win-x64-setup.exe')).toBe(
      '1.8.0-rc.1'
    )

    expect(extractInstallerVersionFromFileName('sites.json')).toBeNull()
    expect(extractInstallerVersionFromFileName('settings.json')).toBeNull()
    expect(extractInstallerVersionFromFileName('SiteSign-1.7.1-backup.json')).toBeNull()
    expect(extractInstallerVersionFromFileName('OtherApp-1.0.0-win-x64-setup.exe')).toBeNull()
    expect(extractInstallerVersionFromFileName('notes.txt')).toBeNull()
  })

  it('cleans up historical installers (<= currentVersion) and stale SiteSign .part files without touching user data or newer caches', async () => {
    const dir = makeTempDir()
    const oldWin = path.join(dir, 'SiteSign-1.6.0-win-x64-setup.exe')
    const currentWin = path.join(dir, 'SiteSign-1.7.1-win-x64-setup.exe')
    const currentMac = path.join(dir, 'SiteSign-1.7.1-mac-arm64.dmg')
    const stalePart = path.join(dir, 'SiteSign-1.8.0-win-x64-setup.exe.part')
    const newerCached = path.join(dir, 'SiteSign-1.8.0-win-x64-setup.exe')
    const userDataFile = path.join(dir, 'sites.json')
    const otherExe = path.join(dir, 'OtherTool-1.0.0.exe')
    const otherPart = path.join(dir, 'custom.part')
    const subDir = path.join(dir, 'nested')
    const nestedInstaller = path.join(subDir, 'SiteSign-1.5.0-win-x64-setup.exe')

    fs.mkdirSync(subDir, { recursive: true })
    for (const f of [
      oldWin,
      currentWin,
      currentMac,
      stalePart,
      newerCached,
      userDataFile,
      otherExe,
      otherPart,
      nestedInstaller
    ]) {
      fs.writeFileSync(f, 'test-bytes')
    }

    const updater = new AppUpdater({
      currentVersion: '1.7.1',
      updatesDir: dir,
      onChange: vi.fn()
    })

    const result = await updater.cleanupStaleInstallersAsync()
    expect(result.removed.sort()).toEqual([
      'SiteSign-1.6.0-win-x64-setup.exe',
      'SiteSign-1.7.1-mac-arm64.dmg',
      'SiteSign-1.7.1-win-x64-setup.exe',
      'SiteSign-1.8.0-win-x64-setup.exe.part'
    ])

    expect(fs.existsSync(oldWin)).toBe(false)
    expect(fs.existsSync(currentWin)).toBe(false)
    expect(fs.existsSync(currentMac)).toBe(false)
    expect(fs.existsSync(stalePart)).toBe(false)

    // Newer installer cache, non-installer files, and nested directories remain untouched
    expect(fs.existsSync(newerCached)).toBe(true)
    expect(fs.existsSync(userDataFile)).toBe(true)
    expect(fs.existsSync(otherExe)).toBe(true)
    expect(fs.existsSync(otherPart)).toBe(true)
    expect(fs.existsSync(nestedInstaller)).toBe(true)
  })

  it('prunes older cached installers automatically after downloading a newer release', async () => {
    const dir = makeTempDir()
    const olderCached = path.join(dir, 'SiteSign-1.8.0-win-x64-setup.exe')
    const evenOlder = path.join(dir, 'SiteSign-1.6.0-win-x64-setup.exe')
    const keepJson = path.join(dir, 'sites.json')
    fs.writeFileSync(olderCached, 'old-1.8.0')
    fs.writeFileSync(evenOlder, 'old-1.6.0')
    fs.writeFileSync(keepJson, '{"sites":[]}')

    const payload = Buffer.from('SITESIGN-1.9.0-INSTALLER')
    const updater = new AppUpdater({
      currentVersion: '1.7.1',
      updatesDir: dir,
      platform: 'win32',
      arch: 'x64',
      isPortableWin: false,
      fetchFn: (async (url: string) => {
        if (url.includes('/releases/latest')) {
          return new Response(
            JSON.stringify({
              tag_name: 'v1.9.0',
              html_url: 'https://github.com/juzhiqiang/site-sign/releases/tag/v1.9.0',
              assets: [
                {
                  name: 'SiteSign-1.9.0-win-x64-setup.exe',
                  browser_download_url:
                    'https://github.com/juzhiqiang/site-sign/releases/download/v1.9.0/SiteSign-1.9.0-win-x64-setup.exe',
                  size: payload.byteLength
                }
              ]
            }),
            { status: 200 }
          )
        }
        return new Response(payload, {
          status: 200,
          headers: { 'content-length': String(payload.byteLength) }
        })
      }) as unknown as typeof fetch,
      onChange: vi.fn()
    })

    await updater.checkForUpdates()
    const downloaded = await updater.downloadUpdate()
    expect(downloaded.status).toBe('downloaded')
    expect(fs.existsSync(path.join(dir, 'SiteSign-1.9.0-win-x64-setup.exe'))).toBe(true)
    expect(fs.existsSync(olderCached)).toBe(false)
    expect(fs.existsSync(evenOlder)).toBe(false)
    expect(fs.existsSync(keepJson)).toBe(true)
  })

  it('collects all intermediate releases between currentVersion and latestVersion ordered newest-first', async () => {
    expect(
      deriveReleasesListApiUrl('https://api.github.com/repos/juzhiqiang/site-sign/releases/latest')
    ).toBe('https://api.github.com/repos/juzhiqiang/site-sign/releases?per_page=30')
    expect(hasPotentialIntermediateReleases('1.8.3', '1.8.4')).toBe(false)
    expect(hasPotentialIntermediateReleases('1.8.2', '1.8.4')).toBe(true)
    expect(hasPotentialIntermediateReleases('1.7.2', '1.8.0')).toBe(true)

    const dir = makeTempDir()
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/releases/latest')) {
        return new Response(
          JSON.stringify({
            tag_name: 'v1.9.0',
            name: 'SiteSign v1.9.0',
            html_url: 'https://github.com/juzhiqiang/site-sign/releases/tag/v1.9.0',
            body: '### Added\n- 最新功能 1.9.0',
            published_at: '2026-12-22T08:00:00Z',
            assets: []
          }),
          { status: 200 }
        )
      }
      if (url.includes('/releases?per_page=')) {
        return new Response(
          JSON.stringify([
            {
              tag_name: 'v1.9.0',
              name: 'SiteSign v1.9.0',
              body: '### Added\n- 最新功能 1.9.0',
              published_at: '2026-12-22T08:00:00Z'
            },
            {
              tag_name: 'v1.9.0-beta.1',
              name: 'Beta',
              prerelease: true,
              body: 'beta'
            },
            {
              tag_name: 'v1.8.5',
              name: 'Draft',
              draft: true,
              body: 'draft'
            },
            {
              tag_name: 'v1.8.0',
              name: 'SiteSign v1.8.0',
              body: '### Changed\n- 中间大版本 1.8.0',
              published_at: '2026-12-17T08:00:00Z'
            },
            {
              tag_name: 'v1.7.2',
              name: 'SiteSign v1.7.2',
              body: '### Fixed\n- 中间修复 1.7.2',
              published_at: '2026-12-16T08:00:00Z'
            },
            {
              tag_name: 'v1.7.0',
              name: 'SiteSign v1.7.0',
              body: '### Added\n- 当前版本，不应出现',
              published_at: '2026-12-15T08:00:00Z'
            },
            {
              tag_name: 'v1.6.0',
              name: 'SiteSign v1.6.0',
              body: '### Added\n- 更早版本，不应出现'
            }
          ]),
          { status: 200 }
        )
      }
      return new Response('not found', { status: 404 })
    })

    const updater = new AppUpdater({
      currentVersion: '1.7.0',
      updatesDir: dir,
      fetchFn: fetchMock as unknown as typeof fetch,
      onChange: vi.fn()
    })

    const state = await updater.checkForUpdates()
    expect(state.status).toBe('available')
    expect(state.releaseHistory?.map((r) => r.version)).toEqual(['1.9.0', '1.8.0', '1.7.2'])
    expect(state.releaseHistory?.[1].notes).toContain('中间大版本 1.8.0')
    expect(state.releaseHistory?.[2].notes).toContain('中间修复 1.7.2')
  })

  it('skips extra releases list fetch for adjacent single-patch updates and falls back cleanly on list errors', async () => {
    const dir = makeTempDir()
    const singlePatchFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          tag_name: 'v1.8.4',
          name: 'SiteSign v1.8.4',
          body: '### Fixed\n- 托盘退出修复',
          published_at: '2026-12-22T08:00:00Z',
          assets: []
        }),
        { status: 200 }
      )
    )
    const updaterA = new AppUpdater({
      currentVersion: '1.8.3',
      updatesDir: dir,
      fetchFn: singlePatchFetch as unknown as typeof fetch,
      onChange: vi.fn()
    })
    const stateA = await updaterA.checkForUpdates()
    expect(singlePatchFetch).toHaveBeenCalledTimes(1)
    expect(stateA.releaseHistory?.map((r) => r.version)).toEqual(['1.8.4'])

    const listFailingFetch = vi.fn(async (url: string) => {
      if (url.includes('/releases/latest')) {
        return new Response(
          JSON.stringify({
            tag_name: 'v2.0.0',
            name: 'SiteSign v2.0.0',
            body: '### Added\n- 2.0 升级',
            assets: []
          }),
          { status: 200 }
        )
      }
      return new Response('rate limited', { status: 403 })
    })
    const updaterB = new AppUpdater({
      currentVersion: '1.8.0',
      updatesDir: dir,
      fetchFn: listFailingFetch as unknown as typeof fetch,
      onChange: vi.fn()
    })
    const stateB = await updaterB.checkForUpdates()
    expect(stateB.status).toBe('available')
    expect(stateB.releaseHistory?.map((r) => r.version)).toEqual(['2.0.0'])
  })
})
