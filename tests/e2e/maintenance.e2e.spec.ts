import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  _electron as electron,
  test,
  expect,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import type { SiteSignApi } from '../../src/shared/ipc'

test.describe('Maintenance and IPC boundaries', () => {
  let app: ElectronApplication
  let page: Page
  let dataDir: string

  test.beforeEach(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sitesign-maintenance-e2e-'))
    const env: Record<string, string> = {
      ...Object.fromEntries(
        Object.entries(process.env).filter(
          (entry): entry is [string, string] => entry[1] !== undefined
        )
      ),
      SITESIGN_E2E: '1',
      SITESIGN_DISABLE_TRAY: '1',
      SITESIGN_DISABLE_STARTUP_CATCHUP: '1',
      SITESIGN_USER_DATA_DIR: dataDir
    }
    delete env.ELECTRON_RUN_AS_NODE
    app = await electron.launch({ args: [path.resolve('out/main/index.js')], env })
    page = await app.firstWindow()
    await expect(page.locator('.brand-title')).toHaveText('SiteSign')
  })

  test.afterEach(async () => {
    if (app) await app.close()
    if (dataDir && path.dirname(dataDir) === os.tmpdir())
      fs.rmSync(dataDir, { recursive: true, force: true })
  })

  test('backup preview cancellation writes nothing; confirmed migration and checkpoint restore are real', async () => {
    const original = await page.evaluate(async () => {
      const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
      const site = await api.upsertSite({
        name: '迁移前站点',
        siteUrl: 'https://example.test',
        authType: 'password',
        enabled: true,
        loginRule: { password: 'local-secret' },
        checkinRule: { mode: 'visit', successKeywords: [], alreadySignedKeywords: [] }
      })
      return { site, settings: (await api.getSnapshot()).settings }
    })
    const beforeSites = fs.readFileSync(path.join(dataDir, 'data', 'sites.json'), 'utf8')
    const settingsPath = path.join(dataDir, 'data', 'settings.json')
    const beforeSettings = fs.existsSync(settingsPath)
      ? fs.readFileSync(settingsPath, 'utf8')
      : null
    const backup = JSON.stringify({
      version: 2,
      sites: [
        {
          name: '迁移前站点',
          siteUrl: 'https://example.test',
          authType: 'password',
          enabled: false,
          loginRule: {},
          checkinRule: { mode: 'visit', successKeywords: [], alreadySignedKeywords: [] }
        },
        {
          name: '新增站点',
          siteUrl: 'https://new.example.test',
          authType: 'manual',
          enabled: true,
          loginRule: {},
          checkinRule: { mode: 'manual', successKeywords: [], alreadySignedKeywords: [] }
        }
      ],
      settings: { batchConcurrency: 3 }
    })
    await page.getByRole('tab', { name: '定时与设置' }).click()
    const upload = page.getByLabel('选择站点或设置备份文件')
    const file = { name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(backup) }
    await upload.setInputFiles(file)
    await expect(page.getByTestId('backup-preview')).toContainText('新增 1 个，已有 1 个')
    await page.getByTestId('btn-cancel-backup-import').click()
    await expect(page.getByTestId('backup-preview')).toBeHidden()
    expect(fs.readFileSync(path.join(dataDir, 'data', 'sites.json'), 'utf8')).toBe(beforeSites)
    expect(fs.existsSync(settingsPath) ? fs.readFileSync(settingsPath, 'utf8') : null).toBe(
      beforeSettings
    )
    expect(fs.existsSync(path.join(dataDir, 'data', 'migration-checkpoint.json'))).toBe(false)

    await upload.setInputFiles(file)
    await page.getByTestId('btn-confirm-backup-import').click()
    await expect(page.getByTestId('backup-preview')).toBeHidden()
    const migrated = await page.evaluate(async () =>
      (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi.getSnapshot()
    )
    expect(migrated.sites).toHaveLength(2)
    expect(migrated.sites.find((s) => s.id === original.site.id)?.enabled).toBe(false)
    expect(migrated.settings.batchConcurrency).toBe(3)
    expect(migrated.sites[0].loginRule.encryptedPassword).toBeUndefined()
    await page.getByRole('button', { name: '恢复迁移前检查点', exact: true }).click()
    await page.getByRole('button', { name: '确认恢复', exact: true }).click()
    await expect(page.getByRole('button', { name: '确认恢复', exact: true })).toBeHidden()
    const restored = await page.evaluate(async () =>
      (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi.getSnapshot()
    )
    expect(restored.sites).toHaveLength(1)
    expect(restored.sites[0].id).toBe(original.site.id)
    expect(restored.sites[0].enabled).toBe(true)
    expect(restored.sites[0].loginRule.hasPassword).toBe(true)
    expect(restored.settings).toEqual(original.settings)

    await upload.setInputFiles({
      name: 'bad.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ version: 99, sites: [] }))
    })
    await expect(page.getByTestId('btn-confirm-backup-import')).toBeDisabled()
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(960, 640)
    })
    await page.getByTestId('btn-theme-toggle').click()
    const audit = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - innerWidth,
      fonts: Array.from(
        document.querySelectorAll(
          '.migration-preview p, .migration-preview button, .migration-preview label'
        )
      ).map((el) => Number.parseFloat(getComputedStyle(el).fontSize))
    }))
    expect(audit.overflow).toBeLessThanOrEqual(1)
    expect(audit.fonts.every((size) => size >= 13)).toBe(true)
  })

  test('invalid arguments and other renderer windows cannot use privileged IPC', async () => {
    const error = await page.evaluate(async () => {
      const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
      try {
        await api.toggleSelected(['missing'], 'yes' as unknown as boolean)
        return ''
      } catch (err) {
        return String(err)
      }
    })
    expect(error).toContain('IPC 参数无效')
    const rejection = await app.evaluate(async ({ BrowserWindow }, preload) => {
      const other = new BrowserWindow({
        show: false,
        webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false }
      })
      try {
        await other.loadURL('data:text/html,<html><body>untrusted</body></html>')
        return (await other.webContents.executeJavaScript(
          "window.siteSignApi.getSnapshot().then(() => 'accepted', error => String(error))"
        )) as string
      } finally {
        other.destroy()
      }
    }, path.resolve('out/preload/index.cjs'))
    expect(rejection).toContain('拒绝非主界面 IPC 请求')
  })
})
