import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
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
    delete env.HTTP_PROXY
    delete env.HTTPS_PROXY
    delete env.ALL_PROXY
    delete env.http_proxy
    delete env.https_proxy
    delete env.all_proxy
    app = await electron.launch({
      args: ['--no-proxy-server', path.resolve('out/main/index.js')],
      env
    })
    page = await app.firstWindow()
    await expect(page.locator('.brand-title')).toHaveText('SiteSign')
    await page.evaluate(async () =>
      (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi.updateSettings({
        scheduleEnabled: false,
        identityKeepAliveMinutes: 0
      })
    )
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
    await page.getByTestId('settings-nav-data').click()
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

  test('HTTP business confidence, strict balance baseline, bulk scope and independent account retry', async () => {
    const counts: Record<string, number> = {}
    let balanceReads = 0
    const server = http.createServer((req, res) => {
      req.resume()
      const key =
        (req.url ?? '') + ':' + (req.headers.cookie?.includes('account=bad') ? 'bad' : 'good')
      counts[key] = (counts[key] ?? 0) + 1
      const data =
        req.url === '/balance'
          ? ++balanceReads === 1
            ? {}
            : { balance: 3 }
          : req.url === '/unknown'
            ? {}
            : req.url === '/business' || req.headers.cookie?.includes('account=bad')
              ? { success: false, message: '签到成功但业务失败' }
              : { success: true }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(data))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    try {
      const ids = await page.evaluate(async (origin) => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        const common = {
          siteUrl: origin,
          authType: 'password' as const,
          enabled: true,
          loginRule: {},
          checkinRule: {
            mode: 'fetch' as const,
            fetchUrl: '/checkin',
            successKeywords: ['签到成功'],
            alreadySignedKeywords: []
          },
          rules: { directHttpEnabled: true }
        }
        const business = await api.upsertSite({
          ...common,
          name: '业务失败',
          checkinRule: { ...common.checkinRule, fetchUrl: '/business' }
        })
        const unknown = await api.upsertSite({
          ...common,
          name: '未确认',
          checkinRule: { ...common.checkinRule, fetchUrl: '/unknown' }
        })
        const balance = await api.upsertSite({
          ...common,
          name: '缺少基线',
          verify: {
            enabled: true,
            mode: 'fetch_json',
            url: '/balance',
            jsonPath: 'balance',
            requirePositiveDelta: true
          }
        })
        const dual = await api.upsertSite({
          ...common,
          name: '选中双账号',
          accounts: [
            {
              id: 'a',
              label: 'A',
              authType: 'password',
              enabled: true,
              partition: 'persist:maintenance-a'
            },
            {
              id: 'b',
              label: 'B',
              authType: 'password',
              enabled: true,
              partition: 'persist:maintenance-b'
            }
          ]
        })
        return { business: business.id, unknown: unknown.id, balance: balance.id, dual: dual.id }
      }, base)
      await page.reload()
      for (const [id, status] of [
        [ids.business, '签到失败'],
        [ids.unknown, '结果未验证'],
        [ids.balance, '结果未验证']
      ]) {
        await page.getByTestId(`btn-run-single-${id}`).click()
        await expect(page.getByTestId(`site-status-${id}`)).toHaveText(status)
        await expect
          .poll(
            async () =>
              !(
                await page.evaluate(async () =>
                  (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi.getSnapshot()
                )
              ).activeRun.running
          )
          .toBe(true)
      }
      expect(counts['/business:good']).toBe(1)
      expect(counts['/unknown:good']).toBe(1)
      expect(counts['/checkin:good']).toBe(1)
      await app.evaluate(async ({ session }, origin) => {
        await session
          .fromPartition('persist:maintenance-a')
          .cookies.set({ url: origin, name: 'account', value: 'bad' })
      }, base)
      await page.getByRole('checkbox', { name: '选择站点 选中双账号', exact: true }).check()
      await page.getByRole('button', { name: '运行选中站点', exact: true }).click()
      await expect(page.getByTestId(`site-status-${ids.dual}`)).toHaveText('签到失败')
      await expect(page.getByTestId(`site-row-${ids.dual}`)).toContainText('B: 已签到')
      await expect
        .poll(
          async () =>
            !(
              await page.evaluate(async () =>
                (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi.getSnapshot()
              )
            ).activeRun.running
        )
        .toBe(true)
      expect(counts['/checkin:bad']).toBe(1)
      expect(counts['/checkin:good']).toBe(2)
      await app.evaluate(async ({ session }, origin) => {
        await session
          .fromPartition('persist:maintenance-a')
          .cookies.set({ url: origin, name: 'account', value: 'good' })
      }, base)
      await page.getByRole('button', { name: '仅重试 选中双账号 的账号 A', exact: true }).click()
      await expect(page.getByTestId(`site-status-${ids.dual}`)).toHaveText('已签到')
      await expect
        .poll(
          async () =>
            !(
              await page.evaluate(async () =>
                (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi.getSnapshot()
              )
            ).activeRun.running
        )
        .toBe(true)
      expect(counts['/checkin:good']).toBe(3)
      const latest = await page.evaluate(async () =>
        (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi.getSnapshot()
      )
      expect(latest.runs[0].results.map((result) => result.accountId)).toEqual(['a'])
      await page.getByRole('button', { name: '停用选中', exact: true }).click()
      await expect(
        page.getByRole('switch', { name: '启用或停用 选中双账号', exact: true })
      ).toHaveAttribute('aria-checked', 'false')
      expect(counts['/business:good']).toBe(1)
      expect(counts['/unknown:good']).toBe(1)
    } finally {
      server.closeAllConnections?.()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  test('dirty close, Escape, backdrop and preset switching require explicit save or discard', async () => {
    await page.getByTestId('btn-add-site').click()
    await page.getByTestId('select-auth-type').selectOption('password')
    await page.getByTestId('input-site-name').fill('保留我的修改')
    await page.getByRole('button', { name: '关闭抽屉' }).click()
    await expect(page.getByRole('heading', { name: '尚有未保存的修改' })).toBeVisible()
    await page.getByRole('button', { name: '继续编辑', exact: true }).click()
    await expect(page.getByTestId('input-site-name')).toHaveValue('保留我的修改')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('heading', { name: '尚有未保存的修改' })).toBeVisible()
    await page.getByRole('button', { name: '继续编辑', exact: true }).click()
    await page.mouse.click(4, 4)
    await expect(page.getByRole('heading', { name: '尚有未保存的修改' })).toBeVisible()
    await page.getByRole('button', { name: '继续编辑', exact: true }).click()
    await page.locator('#preset-select').selectOption('collapsible-password-checkin')
    await expect(page.getByRole('heading', { name: '尚有未保存的修改' })).toBeVisible()
    await page.getByRole('button', { name: '继续编辑', exact: true }).click()
    await expect(page.getByTestId('input-site-name')).toHaveValue('保留我的修改')
    await page.getByTestId('input-site-url').fill('https://dirty.example.test')
    await page.getByTestId('input-password').fill('unsaved-secret')
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: '保存后继续', exact: true }).click()
    await expect(page.locator('.draft-guard-error')).toContainText('请填写登录账号')
    await page.getByRole('button', { name: '继续编辑', exact: true }).click()
    await page.getByTestId('input-username').fill('local-user')
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: '保存后继续', exact: true }).click()
    await expect(page.getByTestId('site-drawer')).toBeHidden()
    const snap = await page.evaluate(async () =>
      (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi.getSnapshot()
    )
    expect(snap.sites).toHaveLength(1)
    expect(snap.sites[0].name).toBe('保留我的修改')
    expect(JSON.stringify(snap)).not.toContain('unsaved-secret')
  })
})
