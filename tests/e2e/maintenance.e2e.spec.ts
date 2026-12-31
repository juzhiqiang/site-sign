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
    await launch()
  })
  async function launch() {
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
  }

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

  test('HTTP business confidence, balance snapshot, bulk scope and independent account retry', async () => {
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
        [ids.balance, '已签到']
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
      const balance = page.getByRole('button', { name: '登记余额 缺少基线' })
      await expect(balance).toHaveText('余额 3')
      await balance.click()
      const editor = page.getByRole('dialog', { name: /缺少基线/ })
      await editor.getByLabel('手动登记余额').fill('8')
      await editor.getByLabel('到期日').fill('2000-01-01')
      await editor.getByText('保存资源').click()
      await expect(balance).toContainText('余额 8')
      await expect(balance).toContainText('已过期')
      await page.getByRole('tab', { name: '资源管理' }).click()
      const resource = page.getByTestId('resource-' + ids.balance)
      await expect(resource).toContainText('手录')
      await resource.getByLabel('编辑资源').click()
      await editor.getByLabel('清除本地登记值').check()
      await editor.getByLabel('到期日').fill('')
      await editor.getByText('保存资源').click()
      await expect(resource).toContainText('签到读取')
      await page.getByRole('tab', { name: '签到管理' }).click()
      await expect(balance).toHaveText('余额 3')
      await expect(page.getByTestId('site-status-' + ids.balance)).toHaveText('已签到')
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

  test('waits for late alternate targets and transfers duplicates to manual without a click', async () => {
    let submitted = 0
    const server = http.createServer((req, res) => {
      if (req.url === '/submit') {
        submitted++
        res.end('ok')
        return
      }
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      res.end(`<p>规则说明，签到成功后可查看奖励</p><div id="buttons"></div><div id="msg"></div>
        <script>setTimeout(()=>{
          for(let i=0;i<${req.url === '/ambiguous' ? 2 : 1};i++){
            const btn=document.createElement('button')
            btn.className='claim'
            btn.disabled=true
            btn.innerText='领取'
            btn.onclick=async()=>{await fetch('/submit',{method:'POST'});setTimeout(()=>document.querySelector('#msg').textContent='签到成功',370)}
            document.querySelector('#buttons').appendChild(btn)
            setTimeout(()=>btn.disabled=false,650)
          }
        },650)</script>`)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    try {
      const run = (url: string) =>
        page.evaluate(async (siteUrl) => {
          const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
          return api.dryRunSite({
            name: '动态签到',
            siteUrl,
            enabled: true,
            authType: 'password',
            loginRule: { username: 'local', password: 'example' },
            checkinRule: {
              mode: 'steps',
              successKeywords: ['签到成功'],
              alreadySignedKeywords: []
            },
            steps: [{ type: 'click', selector: '#old', text: '旧按钮', alternatives: ['.claim'] }]
          })
        }, url)
      expect(await run(origin + '/dynamic')).toMatchObject({
        status: 'success',
        verification: 'action_verified'
      })
      expect(submitted).toBe(1)
      expect(await run(origin + '/ambiguous')).toMatchObject({
        status: 'need_manual',
        submitted: false
      })
      expect(submitted).toBe(1)
    } finally {
      server.close()
    }
  })

  test('continuous queue handles accounts independently and ignores static success text', async () => {
    const server = http.createServer((_req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      res.end(
        '<p>规则说明，签到成功后请勿重复签到</p><button id="daily" onclick="this.textContent=&quot;签到失败，请阅读签到成功条件&quot;">每日签到</button>'
      )
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    try {
      const id = await page.evaluate(async (siteUrl) => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        const site = await api.upsertSite({
          name: '连续处理',
          siteUrl,
          enabled: true,
          authType: 'password',
          loginRule: {},
          accounts: ['A', 'B'].map((key) => ({
            id: key,
            label: key,
            authType: 'password',
            enabled: true,
            partition: 'persist:local-' + key
          })),
          checkinRule: {
            mode: 'manual',
            successKeywords: ['签到成功'],
            alreadySignedKeywords: ['重复签到'],
            failureKeywords: ['签到失败']
          }
        })
        return site.id
      }, origin)
      await page.reload()
      await page.getByTestId('btn-run-all').click()
      const state = () =>
        page.evaluate(async () =>
          (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi.getSnapshot()
        )
      await expect.poll(async () => (await state()).activeRun.manualQueue.length).toBe(2)
      await page.getByTestId('start-queue').click()
      const controls = page.getByTestId('queue-controls')
      await expect(controls).toContainText('连续处理 · A')
      await expect
        .poll(() =>
          app.evaluate(async ({ webContents }) => {
            const wc = webContents
              .getAllWebContents()
              .find((w) => w.getURL().startsWith('http://127.0.0.1:'))
            return wc?.executeJavaScript('Boolean(window.__siteSignManual)')
          })
        )
        .toBe(true)
      await app.evaluate(async ({ webContents }) => {
        const wc = webContents
          .getAllWebContents()
          .find((w) => w.getURL().startsWith('http://127.0.0.1:'))
        await wc!.executeJavaScript("document.querySelector('#daily').click()", true)
      })
      await page.waitForTimeout(1500)
      expect((await state()).dailyStatus[id + '::A'].status).toBe('need_manual')
      await controls.getByText('稍后处理').click()
      await expect(controls).toContainText('连续处理 · B')
      await controls.getByText('上一项').click()
      await expect(controls).toContainText('连续处理 · A')
      await controls.getByText('暂停').click()
      await page.waitForTimeout(1500)
      expect((await state()).activeRun.manualQueue).toHaveLength(2)
      await page.getByTestId('btn-browser-mark-signed').click()
      await expect.poll(async () => (await state()).dailyStatus[id + '::A']?.status).toBe('success')
      expect((await state()).dailyStatus[id + '::B'].status).toBe('need_manual')
      await controls.getByText('继续').click()
      await expect(controls).toContainText('连续处理 · B')
      await page.getByTestId('btn-browser-mark-signed').click()
      await expect.poll(async () => (await state()).activeRun.manualQueue.length).toBe(0)
      await expect(page.getByTestId('site-status-' + id)).toHaveText('已签到')
    } finally {
      server.close()
    }
  })

  test('reserves a debug action only on dispatch and blocks repeat clicks', async () => {
    let submits = 0
    const server = http.createServer((req, res) => {
      if (req.url === '/hit') submits++
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      res.end(`<button id="do" onclick="fetch('/hit')">确认</button>`)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const siteUrl = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    try {
      const { id, tabId } = await page.evaluate(async (url) => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        const site = await api.upsertSite({
          name: '单步',
          siteUrl: url,
          enabled: true,
          authType: 'password',
          loginRule: {},
          checkinRule: { mode: 'steps', successKeywords: [], alreadySignedKeywords: [] },
          steps: [
            { type: 'click', selector: '#missing' },
            { type: 'click', selector: '#do' }
          ]
        })
        const tab = await api.openSiteInBrowser(site.id)
        return { id: site.id, tabId: tab.activeTabId! }
      }, siteUrl)
      const debug = (index: number, execute = true) =>
        page.evaluate(
          async (args) =>
            (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi.debugClick(
              args.tabId,
              'steps',
              args.index,
              args.execute
            ),
          { tabId, index, execute }
        )
      await expect
        .poll(async () => (await debug(1, false).catch(() => ({ count: 0 }))).count)
        .toBe(1)
      const showTab = (visible: boolean) =>
        page.evaluate(
          (show) =>
            (
              window as unknown as { siteSignApi: SiteSignApi }
            ).siteSignApi.setEmbeddedBrowserVisible(show),
          visible
        )
      await showTab(false)
      await expect(debug(1, false)).rejects.toThrow(/可见/)
      await showTab(true)
      expect((await debug(0)).clicked).toBe(false)
      const status = () =>
        page.evaluate(
          async (key) =>
            (await (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi.getSnapshot())
              .dailyStatus[key],
          id
        )
      expect((await status())?.submitted).toBeFalsy()
      expect((await debug(1)).clicked).toBe(true)
      expect((await status()).submitted).toBe(true)
      await expect(debug(1)).rejects.toThrow(/核实/)
      await expect.poll(() => submits).toBe(1)
    } finally {
      server.close()
    }
  })

  test('resource center isolates accounts, reloads alerts and refreshes only a configured GET', async () => {
    const calls: string[] = []
    const server = http.createServer((req, res) => {
      calls.push(req.method + ' ' + req.url)
      res.setHeader('Content-Type', 'application/json')
      res.end('{"balance":42}')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
      const id = await page.evaluate(async (siteUrl) => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        return (
          await api.upsertSite({
            name: '资源演示',
            siteUrl,
            enabled: true,
            authType: 'password',
            loginRule: {},
            accounts: ['a', 'b'].map((key) => ({
              id: key,
              label: key,
              enabled: true,
              authType: 'password'
            })),
            verify: {
              enabled: true,
              mode: 'fetch_json',
              url: '/balance',
              jsonPath: 'balance',
              unitLabel: '积分'
            },
            checkinRule: {
              mode: 'fetch',
              fetchUrl: '/sign',
              successKeywords: [],
              alreadySignedKeywords: []
            }
          })
        ).id
      }, origin)
      await page.reload()
      const sidebar = page.getByTestId('app-sidebar')
      await expect(sidebar.getByRole('tab', { name: '站点工作台' })).toBeVisible()
      await expect(sidebar.getByRole('tab', { name: /资源/ })).toHaveCount(0)
      const checkins = page.getByRole('tab', { name: '签到管理' })
      const resources = page.getByRole('tab', { name: '资源管理' })
      await expect(checkins).toHaveAttribute('aria-selected', 'true')
      const site = page.getByTestId('site-row-' + id)
      const balanceA = site.getByRole('button', { name: '登记余额 资源演示 · a' })
      const balanceB = site.getByRole('button', { name: '登记余额 资源演示 · b' })
      await balanceA.click()
      const editor = page.getByRole('dialog', { name: /资源演示 · a/ })
      await editor.getByLabel('资源用途').fill('翻译')
      await editor.getByLabel('手动登记余额').fill('0')
      await editor.getByLabel('余额预警线').fill('5')
      await editor.getByText('保存资源').click()
      await expect(balanceA).toContainText('0 积分')
      await expect(balanceA).toContainText('余额不足')
      await expect(balanceB).toHaveText('登记余额')
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].setContentSize(960, 640)
      )
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(960)
      await expect.poll(() => balanceA.evaluate((el) => el.clientWidth)).toBeGreaterThanOrEqual(100)
      await expect(checkins).toHaveAttribute('aria-selected', 'true')
      await page.reload()
      await expect(balanceA).toContainText('0 积分')
      const search = page.getByTestId('input-site-search')
      await site.getByRole('checkbox').check()
      await page.getByRole('tab', { name: /账号密码/ }).click()
      await search.fill('资源演示 翻译')
      await expect(site).toBeVisible()
      await resources.click()
      await expect(page.getByText('运行选中站点')).toBeHidden()
      await expect(search).toHaveValue('资源演示 翻译')
      const a = page.getByTestId('resource-' + id + '::a')
      const b = page.getByTestId('resource-' + id + '::b')
      await expect(a).toContainText('0 积分')
      await expect(b).toBeHidden()
      await page.keyboard.press('Control+k')
      await expect(search).toBeFocused()
      await search.press('Escape')
      await expect(b).toContainText('余额未记录')
      await a.getByLabel('编辑资源').click()
      await expect(editor.getByLabel('资源用途')).toHaveValue('翻译')
      await editor.getByRole('button', { name: '取消' }).click()
      await page.getByRole('button', { name: /余额不足 1/ }).click()
      await search.fill('积分')
      await checkins.click()
      await expect(search).toHaveValue('积分')
      await expect(site.getByRole('checkbox')).toBeChecked()
      await expect(page.getByRole('tab', { name: /账号密码/ })).toHaveAttribute(
        'aria-selected',
        'true'
      )
      await resources.click()
      await expect(b).toBeHidden()
      await page.getByRole('button', { name: '全部 2' }).click()
      expect(calls).toEqual([])
      await a.getByText('刷新余额').click()
      await expect(a).toContainText('42 积分')
      await expect(a).not.toContainText('余额不足')
      expect(calls).toEqual(['GET /balance'])
      await checkins.click()
      await expect(balanceA).toContainText('42 积分')
      await expect(balanceA).not.toContainText('余额不足')
      await expect(balanceB).toHaveText('登记余额')
      await resources.click()
      const snap = await page.evaluate(async () =>
        (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi.getSnapshot()
      )
      expect(snap.runs).toEqual([])
      expect(snap.dailyStatus).toEqual({})
      for (const theme of [0, 1]) {
        if (theme) await page.getByTestId('btn-theme-toggle').click()
        await app.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0].setContentSize(960, 640)
        )
        await expect
          .poll(() =>
            page.evaluate(
              () =>
                document.documentElement.scrollWidth <= innerWidth &&
                document.querySelector('.resource-list')!.scrollWidth <=
                  document.querySelector('.resource-list')!.clientWidth
            )
          )
          .toBe(true)
      }
    } finally {
      server.close()
    }
  })

  test('browser quick setup inspects a locally simulated Turnstile frame without activating or applying it', async () => {
    const server = http.createServer((_req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      res.end('<div id="host"></div>')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/'
      const id = await page.evaluate(async (siteUrl) => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        return (
          await api.upsertSite({
            name: '模拟检查',
            siteUrl,
            enabled: true,
            authType: 'password',
            loginRule: {},
            checkinRule: { mode: 'visit', successKeywords: [], alreadySignedKeywords: [] }
          })
        ).id
      }, url)
      await page.reload()
      await page.getByTestId('btn-open-site-' + id).click()
      await expect(page.getByTestId('btn-browser-picker')).toBeVisible()
      await expect
        .poll(() =>
          app.evaluate(
            ({ webContents }, address) =>
              webContents
                .getAllWebContents()
                .some((w) => w.getURL() === address && !w.isLoadingMainFrame()),
            url
          )
        )
        .toBe(true)
      await app.evaluate(async ({ webContents }, address) => {
        const wc = webContents.getAllWebContents().find((w) => w.getURL() === address)!
        // Intercept the entire HTTPS scheme in this isolated fixture before mounting the iframe.
        wc.session.protocol.handle(
          'https',
          () =>
            new Response('<button id="sample" onclick="this.textContent=123">sample</button>', {
              headers: { 'content-type': 'text/html' }
            })
        )
        await wc.executeJavaScript(
          `document.querySelector('#host').innerHTML='<iframe src="https://challenges.cloudflare.com/fixture?test=PRIVATE_QUERY"></iframe>'`
        )
      }, url)
      const frame = (code: string) =>
        app.evaluate(
          ({ webContents }, args) =>
            webContents
              .getAllWebContents()
              .find((w) => w.getURL() === args.url)
              ?.mainFrame.frames[0]?.executeJavaScript(args.code),
          { url, code }
        )
      await expect
        .poll(() => frame("document.querySelector('#sample')?.textContent"))
        .toBe('sample')
      await page.getByTestId('btn-browser-picker').click()
      const active = "!!document.querySelector('#__sitesign_picker_overlay')"
      await expect.poll(() => frame(active)).toBe(true)
      await frame("document.querySelector('#sample').click()")
      await expect(page.getByTestId('picked-selector-value')).toHaveText(
        'iframe[src*="challenges.cloudflare.com"] >>> #sample'
      )
      await expect(page.getByTestId('picker-match-count')).toContainText('唯一命中')
      await expect(page.getByText(/验证组件仅供手动检查/)).toBeVisible()
      await expect(page.getByTestId('btn-apply-checkin-btn')).toHaveCount(0)
      expect(await frame("document.querySelector('#sample').textContent")).toBe('sample')
      await page.getByTestId('workflow-toggle').click()
      await page.getByTestId('workflow-pick').click()
      await expect(page.getByTestId('workflow-pick')).toBeDisabled()
      expect(await frame(active)).toBe(false)
    } finally {
      server.close()
    }
  })

  test('full workflow test and list run both start fresh and wait for successive button states', async () => {
    let visits = 0
    let claims = 0
    let wrongClicks = 0
    const server = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      res.setHeader('Cache-Control', 'no-store')
      if (req.url === '/claim') {
        claims++
        return res.end('完成')
      }
      if (req.url === '/wrong') wrongClicks++
      if (req.url !== '/start') return res.end()
      visits++
      res.end(`<button id="open">打开面板</button>
        <button id="fallback" onclick="fetch('/wrong')">领取</button>
        <script>
          const delay = ${visits === 1 ? 0 : claims ? 210 : 430}
          document.querySelector('#open').onclick = () => {
            const button = document.createElement('button')
            button.id = 'play'
            button.textContent = '加载中'
            button.onclick = async () => {button.textContent = await (await fetch('/claim')).text()}
            setTimeout(() => document.body.append(button), delay)
            setTimeout(() => button.textContent = '${visits === 1 || claims > 0 ? '今日已签' : '抽一次'}', delay * 2)
          }
        </script>`)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/start'
      const id = await page.evaluate(async (siteUrl) => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        return (
          await api.upsertSite({
            name: '延迟面板',
            siteUrl,
            enabled: true,
            authType: 'manual',
            loginRule: {},
            checkinRule: { mode: 'manual', successKeywords: [], alreadySignedKeywords: [] }
          })
        ).id
      }, url)
      await page.reload()
      await page.getByRole('tab', { name: '资源管理' }).click()
      await page
        .getByTestId('resource-' + id)
        .getByText('打开')
        .click()
      await page.getByTestId('workflow-toggle').click()
      await expect(page.getByTestId('workflow-pick')).toBeEnabled()
      await page.evaluate(async () => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        const tab = (await api.getSnapshot()).embeddedBrowser.activeTabId!
        await api.saveWorkflows(tab, {
          mode: 'custom',
          login: [],
          balance: [],
          checkin: [
            { id: 'open', name: '打开面板', action: 'click', selector: '#open' },
            {
              id: 'done',
              name: '判断已签',
              action: 'branch',
              selector: '#play',
              frameScope: 'exact',
              text: '今日已签',
              to: 'signed',
              timeout: 600
            },
            {
              id: 'ready',
              name: '判断可领取',
              action: 'branch',
              selector: '#play',
              text: '抽一次',
              to: 'play'
            },
            { id: 'other', name: '错误分支', action: 'click', selector: '#fallback', to: 'failed' },
            { id: 'failed', name: '不应走到这里', action: 'fail' },
            { id: 'play', name: '领取', action: 'submit', selector: '#play' },
            {
              id: 'success',
              name: '完成',
              action: 'success',
              selector: '#play',
              text: '完成',
              to: null
            },
            {
              id: 'signed',
              name: '今日已签',
              action: 'signed',
              selector: '#play',
              text: '今日已签'
            }
          ]
        })
      })
      const output = page.getByTestId('workflow-output')
      await page.getByTestId('workflow-all').click()
      await expect(page.getByTestId('workflow-one')).toBeVisible()
      await expect.soft(output).toContainText('已命中签到成功标识', { timeout: 3500 })
      expect.soft(visits).toBe(2)
      await page.getByRole('tab', { name: '站点工作台' }).click()
      await page.getByRole('tab', { name: '签到管理' }).click()
      await page.getByTestId('btn-run-single-' + id).click()
      await expect
        .soft(page.getByTestId('site-status-' + id))
        .toHaveText('今日已签', { timeout: 5000 })
      expect.soft(visits).toBe(3)
      expect.soft(wrongClicks).toBe(0)
      expect.soft(claims).toBe(1)
      await page.getByTestId('tab-embedded-browser').click()
      if (!(await page.getByTestId('workflow-list').isVisible()))
        await page.getByTestId('workflow-toggle').click()
      await page.getByTestId('workflow-node-1').click()
      await expect(page.getByLabel('超时 (秒)')).toHaveValue('0.6', { timeout: 1500 })
      await page.getByTestId('workflow-one').click()
      await expect(output).toContainText('可见 1，符合 0')
      expect(visits).toBe(3)
    } finally {
      server.close()
    }
  })

  test('workflow popup condition opens a missing dialog once and waits for automatic popups', async () => {
    let automatic = false
    const server = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      res.setHeader('Cache-Control', 'no-store')
      if (req.url === '/outer') return res.end('<iframe src="/inner"></iframe>')
      if (req.url === '/inner')
        return res.end(`<div id="host"></div><script>
          document.querySelector('#host').attachShadow({mode:'open'}).innerHTML='<b id="title">已签到</b>'
        </script>`)
      res.end(`<button id="open">打开</button><dialog><b id="title">已签到</b></dialog>
        <div id="slot"></div>
        <script>
          window.opens=0
          window.mount=()=>document.querySelector('#slot').innerHTML='<iframe id="panel" src="/outer"></iframe>'
          document.querySelector('#open').onclick=()=>{window.opens++;window.mount()}
          if (${automatic}) {
            document.querySelector('#open').remove()
            setTimeout(window.mount, 120)
          }
        </script>`)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/'
      const id = await page.evaluate(async (siteUrl) => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        return (
          await api.upsertSite({
            name: '可选弹窗',
            siteUrl,
            enabled: true,
            authType: 'manual',
            loginRule: {},
            checkinRule: { mode: 'manual', successKeywords: [], alreadySignedKeywords: [] }
          })
        ).id
      }, url)
      await page.reload()
      await page.getByRole('tab', { name: '资源管理' }).click()
      await page
        .getByTestId('resource-' + id)
        .getByText('打开')
        .click()
      await page.getByTestId('workflow-toggle').click()
      await expect(page.getByTestId('workflow-pick')).toBeEnabled()
      const web = (code: string) =>
        app.evaluate(
          ({ webContents }, args) =>
            webContents
              .getAllWebContents()
              .find((w) => w.getURL() === args.url)!
              .executeJavaScript(args.code),
          { url, code }
        )
      const selector = 'iframe#panel >>> iframe[src="/inner"] >>> #host >>> #title'
      await page.evaluate(async (target) => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        const tab = (await api.getSnapshot()).embeddedBrowser.activeTabId!
        await api.saveWorkflows(tab, {
          mode: 'custom',
          login: [],
          balance: [],
          checkin: [
            {
              id: 'test',
              name: '检查面板',
              action: 'branch',
              selector: target,
              frameScope: 'exact',
              timeout: 500,
              to: 'proof',
              otherwise: 'open'
            },
            {
              id: 'open',
              name: '打开面板',
              action: 'click',
              selector: '#open',
              frameScope: 'exact'
            },
            {
              id: 'proof',
              name: '检查结果',
              action: 'signed',
              selector: target,
              text: '已签到',
              frameScope: 'exact',
              timeout: 1500
            }
          ]
        })
      }, selector)
      const run = (target?: string) =>
        page.evaluate(async (marker) => {
          const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
          const snapshot = await api.getSnapshot()
          const flow = snapshot.sites[0].workflows!
          if (marker) flow.checkin[0].selector = flow.checkin[2].selector = marker
          return api.testWorkflow(snapshot.embeddedBrowser.activeTabId!, flow, {
            flow: 'checkin',
            startId: 'test'
          })
        }, target)
      // An ordinary status check must still stop when its page cannot be located.
      expect((await run()).status).toBe('failed')
      expect(await web('window.opens')).toBe(0)
      await page.getByTestId('workflow-node-0').click()
      await expect(page.getByLabel('判断方式')).toBeVisible({ timeout: 2000 })
      await page.getByLabel('判断方式').selectOption('popup')
      await page.getByTestId('workflow-view-toggle').click()
      await expect(page.getByTestId('workflow-diagram')).toContainText('弹窗是否出现')
      await page.getByTestId('workflow-preview').click()
      await expect(page.getByTestId('workflow-output')).toContainText('弹窗未出现')
      await page.getByTestId('workflow-save').click()
      await expect(page.getByTestId('workflow-output')).toContainText('已保存')
      const missing = await run()
      expect(missing.status).toBe('already_signed')
      expect(missing.trace.join(' ')).toContain('不满足 → 打开面板')
      expect(await web('window.opens')).toBe(1)
      expect((await run()).status).toBe('already_signed')
      await web('document.querySelector("#panel").remove(); setTimeout(window.mount, 120)')
      expect((await run()).status).toBe('already_signed')
      expect(await web('window.opens')).toBe(1)
      await web('document.querySelector("#panel").hidden=true')
      expect((await run()).status).toBe('already_signed')
      await web('document.querySelector("#panel").contentDocument.querySelector("iframe").remove()')
      expect((await run()).status).toBe('already_signed')
      expect(await web('window.opens')).toBe(3)
      await web(
        'document.querySelector("#panel").insertAdjacentElement("afterend",document.querySelector("#panel").cloneNode())'
      )
      expect((await run()).message).toContain('嵌入页不唯一')
      await web(
        `document.querySelector('#slot').innerHTML='<iframe id="panel" sandbox src="/outer"></iframe>'`
      )
      expect((await run()).status).toBe('failed')
      await web('document.querySelector("#slot").replaceChildren()')
      expect((await run('iframe#panel >>> #[')).message).toContain('定位规则无效')
      expect(await web('window.opens')).toBe(3)
      // A closed native dialog is absent even when its marker remains in the DOM.
      await web('window.mount=()=>document.querySelector("dialog").showModal(); void 0')
      expect((await run('dialog #title')).status).toBe('already_signed')
      expect((await run('dialog #title')).status).toBe('already_signed')
      expect(await web('window.opens')).toBe(4)
      await web(`document.querySelector('dialog').close()
        setTimeout(() => {
          const host = document.querySelector('#slot').appendChild(document.createElement('div'))
          host.attachShadow({mode:'open'}).innerHTML='<b id="late">已签到</b>'
        }, 100)`)
      const late = await run('#late')
      expect(late.trace.join(' ')).toContain(' · 满足 → 检查结果')
      expect(late.status).toBe('already_signed')
      expect(await web('window.opens')).toBe(4)
      await web(`window.mount = () => setTimeout(() => {
        const host = document.querySelector('#slot').appendChild(document.createElement('div'))
        host.attachShadow({mode:'open'}).innerHTML='<b id="manual">已签到</b>'
      }, 180); void 0`)
      const manual = await run('#manual')
      expect(manual.trace.join(' ')).toContain('不满足 → 打开面板')
      expect(manual.status).toBe('already_signed')
      expect(await web('window.opens')).toBe(5)

      // Use the actual saved configuration in a new list run with no manual opener.
      automatic = true
      await page.getByRole('tab', { name: '站点工作台' }).click()
      await page.getByRole('tab', { name: '签到管理' }).click()
      await page.getByTestId('btn-run-single-' + id).click()
      await expect(page.getByTestId('site-status-' + id)).toHaveText('今日已签', { timeout: 5000 })
    } finally {
      server.close()
    }
  })

  test('workflow targets filter status text, bind nested pages and never replay ambiguous submissions', async () => {
    const server = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      const route = req.url?.split('?')[0]
      if (route === '/outer' || route === '/second') {
        res.end('<iframe src="/inner?token=PRIVATE_QUERY"></iframe>')
      } else if (route === '/inner') {
        res.end(`<div id="host"></div><script>
          document.querySelector('#host').attachShadow({mode:'open'}).innerHTML='<button id="proof">已签到</button>'
          document.querySelector('#host').shadowRoot.querySelector('button').onclick=()=>top.nestedCalls.push(parent.location.pathname)
        </script>`)
      } else if (route === '/other') {
        res.end('<button id="check">已签到</button><button id="wrong">已签到</button>')
      } else {
        res.end(`<section><button>领取</button><button disabled>今日已签到</button><button hidden>已签到</button></section>
          <button id="check">领取</button>
          <div id="busy"><button>领取</button><button>领取</button></div>
          <iframe src="/other"></iframe><iframe src="/outer"></iframe><iframe src="/second"></iframe>
          <script>window.nestedCalls=[];window.calls=0;document.addEventListener('click',()=>window.calls++)</script>`)
      }
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/'
      const id = await page.evaluate(async (siteUrl) => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        return (
          await api.upsertSite({
            name: '目标诊断',
            siteUrl,
            enabled: true,
            authType: 'manual',
            loginRule: {},
            checkinRule: { mode: 'manual', successKeywords: [], alreadySignedKeywords: [] }
          })
        ).id
      }, url)
      await page.reload()
      await page.getByRole('tab', { name: '资源管理' }).click()
      await page
        .getByTestId('resource-' + id)
        .getByText('打开')
        .click()
      await page.getByTestId('workflow-toggle').click()
      await expect(page.getByTestId('workflow-pick')).toBeEnabled()
      const web = (code: string) =>
        app.evaluate(
          ({ webContents }, args) =>
            webContents
              .getAllWebContents()
              .find((w) => w.getURL() === args.url)!
              .executeJavaScript(args.code),
          { url, code }
        )
      // Inspect the live fixture, including the DOM changes made between assertions.
      const run = (checkin: import('../../src/shared/workflows').WorkflowStep[]) =>
        page.evaluate(async (steps) => {
          const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
          const tab = (await api.getSnapshot()).embeddedBrowser.activeTabId!
          return api.testWorkflow(
            tab,
            { mode: 'custom', login: [], balance: [], checkin: steps },
            { flow: 'checkin', startId: steps[0].id }
          )
        }, checkin)
      const proof = {
        id: 'status',
        name: '今日已签',
        action: 'signed' as const,
        selector: 'section button',
        text: '已签到',
        timeout: 400
      }
      const click = {
        id: 'click',
        name: '点击',
        action: 'click' as const,
        selector: '#busy button',
        timeout: 400
      }
      const branch = {
        ...proof,
        id: 'branch',
        name: '判断',
        action: 'branch' as const,
        otherwise: null
      }
      expect.soft((await run([proof])).status).toBe('already_signed')
      expect
        .soft((await run([{ ...proof, selector: 'iframe[src*="/missing"] >>> #wrong' }])).status)
        .toBe('failed')
      expect
        .soft((await run([{ ...proof, selector: 'iframe[src*="/other"] >>> #check' }])).status)
        .toBe('already_signed')
      await web(
        "document.querySelector('#busy button').onclick=()=>{};setTimeout(()=>document.querySelector('#busy button:last-child').remove(),220)"
      )
      expect.soft((await run([{ ...click, timeout: 1200 }])).status).toBe('unverified')
      expect.soft(await web('window.calls')).toBe(1)
      await web("document.querySelector('section button').textContent='已签到'")
      expect(
        (
          await run([
            branch,
            { ...proof, action: 'visible', id: 'wait' },
            { ...proof, action: 'gone', id: 'gone', text: '领取' }
          ])
        ).status
      ).toBe('unverified')
      const conflict = await run([proof])
      expect(conflict.message).toContain('目标不唯一')
      expect(conflict.message).toContain('符合 2')
      expect(conflict.message).toContain('主页面')
      expect(conflict.message).not.toContain('PRIVATE_QUERY')
      expect(
        (await run([{ ...click, selector: proof.selector, action: 'balance' }])).message
      ).toContain('目标不唯一')
      const pick = async (code: string) => {
        await page.getByTestId('workflow-pick').click()
        await expect
          .poll(() => web("Boolean(document.getElementById('__sitesign_picker_overlay'))"))
          .toBe(true)
        await web(code)
        await expect(page.getByTestId('workflow-output')).toContainText('已标记')
      }
      await pick("document.querySelector('#check').click()")
      const action = page.getByLabel('步骤操作')
      await action.selectOption('signed')
      await page.getByLabel('包含文字').fill('已签到')
      await page.getByLabel('超时 (秒)').fill('0.4')
      await page.getByTestId('workflow-one').click()
      const output = page.getByTestId('workflow-output')
      await expect(output).toContainText('等待超时')
      await page.getByLabel('目标元素', { exact: true }).fill('section button')
      await page.getByTestId('workflow-view-toggle').click()
      await expect(page.getByTestId('workflow-diagram')).toBeVisible()
      await page.getByTestId('workflow-preview').click()
      await expect(output).toContainText('符合 2', { timeout: 2500 })
      await expect(page.getByTestId('workflow-list')).toBeVisible()
      expect(
        await web("document.querySelectorAll('#__sitesign_highlight_layer > div').length")
      ).toBe(2)
      expect(await web('window.calls')).toBe(1)
      const nested =
        "document.querySelector('[src=\\\"/outer\\\"]').contentDocument.querySelector('iframe').contentDocument.querySelector('#host').shadowRoot.querySelector('button')"
      await pick(nested + '.click()')
      const selected = await page.getByLabel('目标元素', { exact: true }).inputValue()
      expect(selected).toContain('/outer')
      expect(selected).toContain('/inner')
      expect(selected).toContain('#host >>> #proof')
      expect(selected).not.toContain('PRIVATE_QUERY')
      expect(await web('window.nestedCalls')).toEqual([])
      const nestedClick = { ...click, selector: selected, frameScope: 'exact' as const }
      await web(
        "document.body.insertAdjacentHTML('beforeend','<div id=cover style=position:fixed;inset:0;z-index:999></div>')"
      )
      expect(await run([{ ...nestedClick, action: 'submit' }])).toMatchObject({
        status: 'failed',
        submitted: false,
        message: expect.stringContaining('遮挡')
      })
      expect(await web('window.nestedCalls')).toEqual([])
      await web("document.querySelector('#cover').remove()")
      expect((await run([nestedClick])).status).toBe('unverified')
      expect(await web('window.nestedCalls')).toEqual(['/outer'])
      await action.selectOption('signed')
      await page.getByLabel('包含文字').fill('已签到')
      await page.getByLabel('超时 (秒)').fill('0.4')
      await page.getByTestId('workflow-one').click()
      await expect(output).toContainText('已确认今日已签')
      // Identical embedding paths must not silently switch to the sibling with matching text.
      await web(
        nested +
          ".textContent='领取'; document.querySelector('[src=\"/second\"]').src='/outer?copy=1'"
      )
      await expect
        .poll(() =>
          web(
            `(() => {
              const copy = document.querySelector('[src*="copy=1"]').contentDocument
              if (copy.location.search !== '?copy=1' || copy.readyState !== 'complete') return
              return copy.querySelector('iframe')?.contentDocument.querySelector('#host')?.shadowRoot?.querySelector('button')?.innerText
            })()`
          )
        )
        .toBe('已签到')
      const duplicated = { ...proof, selector: selected, frameScope: 'exact' as const }
      expect((await run([duplicated])).message).toContain('嵌入页不唯一')
      expect((await run([nestedClick])).status).toBe('failed')
      expect(await web('window.nestedCalls')).toEqual(['/outer'])
      await web(
        nested + ".textContent='已签到';document.querySelector('[src*=\"copy=1\"]').remove()"
      )
      await page.getByTestId('workflow-record').click()
      await expect(page.getByTestId('workflow-record')).toHaveText('停止录制')
      await web(nested + '.click()')
      await expect(page.getByTestId('workflow-import-recording')).toBeVisible()
      await page.getByTestId('workflow-record').click()
      await page.getByTestId('workflow-import-recording').click()
      await expect(page.getByLabel('目标元素', { exact: true })).toHaveValue(selected)
      await page.getByTestId('workflow-node-1').click()
      await web('document.querySelector(\'[src=\\"/outer\\"]\').hidden=true')
      await page.getByTestId('workflow-one').click()
      await expect(output).toContainText('等待超时')
      await web(
        "document.querySelector('section button').disabled=false;document.querySelector('section button:nth-child(2)').disabled=false"
      )
      const submit = { ...click, action: 'submit' as const, selector: proof.selector, retries: 1 }
      expect(await run([submit])).toMatchObject({ status: 'failed', submitted: false })
      expect(await web('window.calls')).toBe(1)
      const sent = await run([
        { ...submit, selector: '#busy button' },
        { ...proof, action: 'success', retries: 1 }
      ])
      expect(sent).toMatchObject({ status: 'interrupted', submitted: true })
      expect(await web('window.calls')).toBe(2)
    } finally {
      server.close()
    }
  })

  test('repeated picks read the same button before and after it becomes disabled', async () => {
    const server = http.createServer((_req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      res.end(`<div id="panel"><button id="checkinBtn" style="width:180px;height:48px"><span>签到</span></button></div>
        <script>
          const btn = document.querySelector('button')
          window.calls = []
          for(const name of ['pointerdown','pointerup','click']) {
            btn.addEventListener(name, () => window.calls.push(name))
          }
          btn.onclick = () => {
            btn.disabled = true
            btn.innerText = '今日已签到'
          }
        </script>`)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
      const id = await page.evaluate(async (siteUrl) => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        return (
          await api.upsertSite({
            name: '按钮状态',
            siteUrl,
            authType: 'manual',
            enabled: true,
            loginRule: {},
            checkinRule: { mode: 'manual', successKeywords: [], alreadySignedKeywords: [] }
          })
        ).id
      }, origin)
      const snapshot = () =>
        page.evaluate(
          async () =>
            (await (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi.getSnapshot())
              .embeddedBrowser
        )
      const web = (code: string) =>
        app.evaluate(
          ({ webContents }, args) =>
            webContents
              .getAllWebContents()
              .find((w) => w.getURL() === args.origin + '/')!
              .executeJavaScript(args.code),
          { origin, code }
        )
      await page.reload()
      await page.getByRole('tab', { name: '资源管理' }).click()
      await page
        .getByTestId('resource-' + id)
        .getByText('打开')
        .click()
      await page.getByTestId('workflow-toggle').click()
      const action = page.getByLabel('步骤操作')
      const selector = page.getByLabel('目标元素', { exact: true })
      let added = 0
      const pick = async (repick = false, shadow = false) => {
        const revision = (await snapshot()).pickRevision ?? 0
        await (
          repick
            ? page.getByRole('button', { name: '重新标记' })
            : page.getByTestId('workflow-pick')
        ).click()
        await expect.poll(async () => (await snapshot()).pickerActive).toBe(true)
        await app.evaluate(async ({ webContents }, siteOrigin) => {
          const wc = webContents.getAllWebContents().find((w) => w.getURL() === siteOrigin + '/')!
          wc.focus()
          const point = await wc.executeJavaScript(`(() => {
            const r=(document.querySelector('button') || document.querySelector('#panel').shadowRoot.querySelector('input')).getBoundingClientRect()
            return {x:Math.round(r.left+r.width/2), y:Math.round(r.top+r.height/2)}
          })()`)
          wc.sendInputEvent({ type: 'mouseMove', ...point })
          wc.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point })
          wc.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point })
        }, origin)
        await expect
          .poll(async () => (await snapshot()).pickRevision, { timeout: 2500 })
          .toBe(revision + 1)
        if (!repick)
          await expect(page.getByTestId('workflow-node-' + added++)).toHaveAttribute(
            'aria-pressed',
            'true',
            { timeout: 2500 }
          )
        await expect(page.getByTestId('workflow-output')).toContainText('已标记')
        await expect(selector).toHaveValue(shadow ? '#panel >>> #checkinBtn' : '#checkinBtn', {
          timeout: 2000
        })
      }
      await pick()
      await action.selectOption('submit')
      await pick()
      await action.selectOption('success')
      await page.getByLabel('包含文字').fill('今日已签到')
      await expect(page.getByTestId('workflow-node-1')).toHaveAttribute('aria-pressed', 'true')
      expect(await web('window.calls')).toEqual([])
      await web(`(() => {
        const cover = document.createElement('div')
        cover.style.cssText = 'position:fixed;inset:0;z-index:5'
        document.body.append(cover)
        setTimeout(()=>cover.remove(), 800)
      })()`)
      // Keep the temporary cover on the live document for this interaction test.
      await page.getByTestId('workflow-node-0').click()
      await page.getByTestId('workflow-from').click()
      await expect(page.getByTestId('workflow-output')).toContainText('已命中签到成功标识')
      const afterSubmit = await web('window.calls')
      await page.getByTestId('workflow-node-1').click()
      await pick(true)
      await expect(action).toHaveValue('success')
      await expect(page.getByLabel('包含文字')).toHaveValue('今日已签到')
      expect((await snapshot()).lastPicked?.text).toBe('今日已签到')
      await web("btn.style.pointerEvents='none'")
      await pick()
      expect(await web('window.calls')).toEqual(afterSubmit)
      await action.selectOption('signed')
      await page.getByLabel('包含文字').fill('已签到')
      await page.getByTestId('workflow-one').click()
      await expect(page.getByTestId('workflow-output')).toContainText('已确认今日已签')
      await page.getByTestId('workflow-node-0').click()
      await expect(action).toHaveValue('submit')
      expect(await web("window.calls.filter(name=>name==='click').length")).toBe(1)
      await web(`btn.disabled=false;btn.style.pointerEvents='';btn.innerText='打开面板'
        btn.onpointerup=()=>{btn.innerText='面板已打开';btn.disabled=true};void 0
      `)
      await page.getByTestId('workflow-node-1').click()
      await action.selectOption('click')
      await page.getByTestId('workflow-one').click()
      await expect(page.getByTestId('workflow-output')).toContainText('测试完成')
      expect(await web('btn.innerText')).toBe('面板已打开')
      expect(await web("window.calls.filter(name=>name==='click').length")).toBe(1)
      await web(`btn.disabled=false;btn.onclick=null;btn.onpointerup=()=>btn.click();void 0`)
      await page.getByTestId('workflow-one').click()
      await expect.poll(() => web("window.calls.filter(name=>name==='click').length")).toBe(2)
      await expect(page.getByTestId('workflow-output')).toContainText('测试完成')
      await web(`btn.remove();document.querySelector('#panel').attachShadow({mode:'open'}).innerHTML =
        '<input type="submit" id="checkinBtn" value="已签到" disabled style="pointer-events:none;width:180px;height:48px">' `)
      await pick(false, true)
      await expect(action).toHaveValue('click')
      expect((await snapshot()).lastPicked?.text).toBe('已签到')
      await page.getByLabel('超时 (秒)').fill('0.3')
      await page.getByTestId('workflow-one').click()
      await expect(page.getByTestId('workflow-output')).toContainText('等待超时')
      expect(await web("window.calls.filter(name=>name==='click').length")).toBe(2)
    } finally {
      server.close()
    }
  })

  test('workflow redirect needs a real navigation and confirmation before capture and execution', async () => {
    let submitted = 0
    let from = ''
    const target = http.createServer((req, res) => {
      if (req.url === '/collect') submitted++
      res.setHeader('content-type', 'text/html; charset=utf-8')
      res.end(
        `<button id="checkinBtn" onclick="fetch('/collect').then(()=>this.innerText='今日已签到')">签到</button><iframe src="${from}/frame"></iframe>`
      )
    })
    await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve))
    const to = 'http://127.0.0.1:' + (target.address() as AddressInfo).port
    const source = http.createServer((req, res) => {
      if (req.url === '/frame') {
        res.end('<button id="checkinBtn">other</button>')
        return
      }
      res.writeHead(302, { Location: to + '/' })
      res.end()
    })
    await new Promise<void>((resolve) => source.listen(0, '127.0.0.1', resolve))
    from = 'http://127.0.0.1:' + (source.address() as AddressInfo).port
    try {
      const id = await page.evaluate(async (url) => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        const site = await api.upsertSite({
          name: '跳转测试',
          siteUrl: url + '/',
          checkinUrl: url + '/',
          loginUrl: url + '/login',
          authType: 'manual',
          enabled: true,
          loginRule: {},
          checkinRule: { mode: 'manual', successKeywords: [], alreadySignedKeywords: [] }
        })
        return site.id
      }, from)
      const snapshot = () =>
        page.evaluate(() =>
          (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi.getSnapshot()
        )
      await page.reload()
      await page.getByRole('tab', { name: '资源管理' }).click()
      await page
        .getByTestId('resource-' + id)
        .getByText('打开')
        .click()
      await page.getByTestId('workflow-toggle').click()
      await expect.poll(async () => (await snapshot()).embeddedBrowser.url).toBe(to + '/')
      const tab = (await snapshot()).embeddedBrowser.activeTabId!
      await page.evaluate(async (tabId) => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        const selector = '#checkinBtn'
        await api.saveWorkflows(tabId, {
          mode: 'custom',
          login: [],
          balance: [],
          checkin: [
            {
              id: 'check',
              name: '检查是否已经签到',
              action: 'branch',
              selector,
              text: '已签到',
              to: 'done',
              otherwise: 'submit',
              timeout: 200
            },
            { id: 'done', name: '已签', action: 'signed', selector, text: '已签到' },
            { id: 'submit', name: '签到', action: 'submit', selector },
            { id: 'success', name: '确认', action: 'success', selector, text: '今日已签到' }
          ]
        })
      }, tab)
      await page.getByLabel('步骤名称').fill('保留草稿')
      await page.getByTestId('workflow-one').click()
      const output = page.getByTestId('workflow-output')
      await expect(output).toContainText('配置站点 ' + from + '，当前页面 ' + to, { timeout: 3000 })
      await expect(page.getByTestId('workflow-pick')).toBeDisabled()
      await expect(page.getByTestId('workflow-record')).toBeDisabled()
      await expect(page.getByRole('button', { name: '重新标记' })).toBeDisabled()
      await expect(
        page.evaluate(
          (t) =>
            (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi.startWorkflowCapture(
              t,
              'picker'
            ),
          tab
        )
      ).rejects.toThrow('配置站点')
      const update = page.getByTestId('workflow-update-origin')
      const decide = (response: number) =>
        app.evaluate(({ dialog }, answer) => {
          dialog.showMessageBox = async () => ({ response: answer, checkboxChecked: false })
        }, response)
      await decide(0)
      await update.click()
      await expect(output).toContainText('未更改站点地址')
      expect((await snapshot()).sites[0].siteUrl).toBe(from + '/')
      await page.evaluate(
        (url) =>
          (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi.navigateEmbeddedBrowser(
            url
          ),
        to + '/other'
      )
      await expect.poll(async () => (await snapshot()).embeddedBrowser.url).toBe(to + '/other')
      await expect(update).toHaveCount(0)
      await page.getByTestId('workflow-return-site').click()
      await expect(update).toBeVisible()
      const warning = page.locator('.wf-origin')
      await expect(warning).toContainText('检测到站点重定向')
      expect(await warning.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
      await app.evaluate(({ dialog, webContents }, origin) => {
        dialog.showMessageBox = async () => {
          const wc = webContents.getAllWebContents().find((w) => w.getURL() === origin + '/')!
          await wc.loadURL(origin + '/moved')
          return { response: 1, checkboxChecked: false }
        }
      }, to)
      await update.click()
      await expect(output).toContainText('变化')
      expect((await snapshot()).sites[0].siteUrl).toBe(from + '/')
      await page.getByTestId('workflow-return-site').click()
      await expect(update).toBeVisible()
      await decide(1)
      await update.click()
      await expect.poll(async () => (await snapshot()).sites[0].siteUrl).toBe(to + '/')
      await expect(page.getByLabel('步骤名称')).toHaveValue('保留草稿')
      await expect(page.getByTestId('workflow-pick')).toBeEnabled()
      await page.getByRole('button', { name: '重新标记' }).click()
      await expect.poll(async () => (await snapshot()).embeddedBrowser.pickerActive).toBe(true)
      const foreignHasPicker = await app.evaluate(async ({ webContents }, origin) => {
        const wc = webContents.getAllWebContents().find((w) => w.getURL() === origin + '/')!
        const frame = wc.mainFrame.frames.find((f) => f.url.endsWith('/frame'))!
        const active = await frame.executeJavaScript(
          '!!document.querySelector("#__sitesign_picker_overlay")'
        )
        await wc.executeJavaScript('document.querySelector("#checkinBtn").click()')
        return active
      }, to)
      expect(foreignHasPicker).toBe(false)
      await expect(output).toContainText('已标记')
      await page.getByTestId('workflow-one').click()
      await expect(output).toContainText('不满足')
      expect(submitted).toBe(0)
      await page.evaluate(() =>
        (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi.runAll()
      )
      await expect.poll(async () => (await snapshot()).dailyStatus[id]?.status).toBe('success')
      expect(submitted).toBe(1)
      expect((await snapshot()).sites[0].loginUrl).toBe(to + '/login')
    } finally {
      source.close()
      target.close()
    }
  })

  test('workflow canvas follows the pointer before release and saves only the final position', async () => {
    const server = http.createServer((_request, response) => response.end('canvas'))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/'
      const siteId = await page.evaluate(async (siteUrl) => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        const site = await api.upsertSite({
          name: '蓝图交互',
          siteUrl,
          enabled: true,
          authType: 'manual',
          loginRule: {},
          checkinRule: { mode: 'manual', successKeywords: [], alreadySignedKeywords: [] }
        })
        return site.id
      }, url)
      await page.reload()
      await page.getByRole('tab', { name: '资源管理' }).click()
      await page
        .getByTestId('resource-' + siteId)
        .getByText('打开')
        .click()
      await page.getByTestId('workflow-toggle').click()
      await page.evaluate(async () => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        const tab = (await api.getSnapshot()).embeddedBrowser.activeTabId!
        const steps = (count: number) =>
          Array.from({ length: count }, (_, index) => ({
            id: 'n' + index,
            name: '步骤' + index,
            action: 'wait' as const,
            ms: 500,
            to: index + 1 < count ? 'n' + (index + 1) : undefined
          }))
        await api.saveWorkflows(tab, {
          mode: 'builtin',
          login: steps(6),
          checkin: steps(100),
          balance: []
        })
      })
      await expect(page.getByTestId('workflow-node-99')).toBeAttached()
      const toggle = page.getByTestId('workflow-view-toggle')
      await toggle.click()
      const nodes = page.locator('.react-flow__node')
      const mini = page.locator('.react-flow__minimap-node')
      await expect(mini).toHaveCount(100)
      await expect(page.locator('.react-flow__edge-path').first()).toBeAttached()
      expect.soft(await nodes.count()).toBeLessThan(50)
      expect.soft(await page.locator('.react-flow__edge.animated').count()).toBe(0)
      await page.getByTestId('workflow-login').click()
      await expect(mini).toHaveCount(6)
      const node = page.locator('.react-flow__node[data-id="n1"]')
      const edge = page.locator('.react-flow__edge[data-id="n1:next"]')
      const edgePath = edge.locator('.react-flow__edge-path')
      await expect(edgePath).toBeAttached()
      await expect(node).toBeInViewport()
      const before = await edgePath.getAttribute('d')
      const start = (await node.boundingBox())!
      const x = start.x + start.width / 2
      const y = start.y + start.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down()
      try {
        for (const dx of [16, 36]) {
          await page.mouse.move(x + dx, y, { steps: 6 })
          await expect
            .poll(async () => Math.round((await node.boundingBox())!.x - start.x), {
              timeout: 1500
            })
            .toBeGreaterThan(dx - 4)
        }
        await expect(edgePath).not.toHaveAttribute('d', before!)
        await expect(page.locator('.wf-owner')).not.toContainText('未保存')
      } finally {
        await page.mouse.up()
      }
      await expect(page.locator('.wf-owner')).toContainText('未保存')
      await expect(page.getByLabel('步骤名称')).toHaveValue('步骤1')
      const position = await node.evaluate((el) => el.style.transform)
      await page.getByLabel('步骤名称').fill('移动后的节点')
      await page.getByLabel('步骤操作').selectOption('refresh')
      await expect(node).toContainText('刷新页面')
      expect(await node.evaluate((el) => el.style.transform)).toBe(position)
      await edge.dispatchEvent('click')
      await expect(edge).toHaveClass(/selected/)
      await edge.press('Delete')
      await expect(edge).toHaveCount(0)
      const next = page.getByLabel('完成后前往')
      expect.soft(await next.locator('option:checked').textContent()).toBe('结束当前路径')
      await toggle.click()
      await expect(page.getByTestId('workflow-node-1')).toContainText('移动后的节点')
      await page.getByTestId('workflow-save').click()
      await expect(page.getByTestId('workflow-output')).toContainText('已保存')
      const saved = await page.evaluate(async () => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        return (await api.getSnapshot()).sites[0].workflows!
      })
      expect(saved.login[1]).toMatchObject({ action: 'refresh', to: null, position: { y: 40 } })
      expect(saved.login[1].position!.x).toBeGreaterThan(320)
      expect(saved.checkin[1].position).toBeUndefined()
      expect(saved.checkin[1].to).toBe('n2')
      await toggle.click()
      await expect(node).toContainText('移动后的节点')
      expect(await node.evaluate((el) => el.style.transform)).toBe(position)
      await expect(edge).toHaveCount(0)
      await node
        .locator('[data-handleid="next"]')
        .dragTo(page.locator('.react-flow__node[data-id="n2"] [data-handleid="in"]'))
      await expect(edge).toHaveCount(1)
      await expect(next).toHaveValue('n2')
      await page.getByTestId('workflow-checkin').click()
      await expect(mini).toHaveCount(100)
      await page.getByRole('button', { name: '自动布局', exact: true }).click()
      await expect(nodes).toHaveCount(100, { timeout: 2000 })
      await page.getByTestId('workflow-balance').click()
      await expect(mini).toHaveCount(0)
      await page.getByRole('button', { name: '添加节点', exact: true }).click()
      await expect(nodes).toBeInViewport()
    } finally {
      server.close()
    }
  })

  test('account workflow editor marks without clicking, debugs, copies and runs the chosen account', async () => {
    let submitted = 0
    const server = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      if (req.url === '/collect') {
        submitted++
        res.end('完成')
        return
      }
      res.end(`<button id="login" onclick="this.hidden=true;document.querySelector('#profile').hidden=false">登录</button>
 <span hidden id="profile">已登录</span>
 <div id="credits">0 积分</div>
 <button id="collect" onclick="if(!document.querySelector('#profile').hidden)fetch('/collect').then(r=>r.text()).then(t=>{document.querySelector('#credits').innerText='3 积分';document.querySelector('#result').innerText=t})">签到</button>
 <div id="result">尚未签到</div>`)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
      const id = await page.evaluate(async (siteUrl) => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        return (
          await api.upsertSite({
            name: '账号流程站',
            siteUrl,
            enabled: true,
            authType: 'manual',
            loginRule: {},
            checkinRule: { mode: 'manual', successKeywords: [], alreadySignedKeywords: [] },
            accounts: ['a', 'b'].map((key) => ({
              id: key,
              label: key,
              enabled: true,
              authType: 'manual'
            }))
          })
        ).id
      }, origin)
      const snapshot = () =>
        page.evaluate(() =>
          (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi.getSnapshot()
        )
      await page.reload()
      await page.getByRole('tab', { name: '资源管理' }).click()
      await page
        .getByTestId('resource-' + id + '::a')
        .getByText('打开')
        .click()
      const open = page.getByTestId('workflow-toggle')
      await expect(open).toBeVisible({ timeout: 3500 })
      await open.click()
      const executionState = page.getByTestId('workflow-execution-state')
      await expect(executionState).toContainText('已生效：本站共享签到规则')
      await expect(executionState).toContainText('调度：参与自动签到')
      const act = (selector: string) =>
        app.evaluate(
          async ({ webContents }, args) => {
            const wc = webContents
              .getAllWebContents()
              .find((w) => w.getURL().startsWith(args.origin))
            return wc?.executeJavaScript(
              'document.querySelector(' + JSON.stringify(args.selector) + ').click()',
              true
            )
          },
          { selector, origin }
        )
      const pick = async (selector: string, action: string) => {
        await page.getByTestId('workflow-pick').click()
        await expect.poll(async () => (await snapshot()).embeddedBrowser.pickerActive).toBe(true)
        await act(selector)
        await expect(page.getByTestId('workflow-output')).toContainText('已标记')
        await expect(page.getByTestId('btn-apply-checkin-btn')).toHaveCount(0)
        const picked = await page.getByLabel('目标元素', { exact: true }).inputValue()
        const same = await app.evaluate(
          async ({ webContents }, args) => {
            const wc = webContents
              .getAllWebContents()
              .find((w) => w.getURL().startsWith(args.origin))
            return wc?.executeJavaScript(
              'document.querySelector(' +
                JSON.stringify(args.selector) +
                ')===document.querySelector(' +
                JSON.stringify(args.picked) +
                ')'
            )
          },
          { origin, selector, picked }
        )
        expect(same).toBe(true)
        await page.getByLabel('步骤操作').selectOption(action)
      }
      const call = async (flow: string) => {
        await page.getByTestId('workflow-add').click()
        await page.getByLabel('步骤操作').selectOption('call')
        await page.getByLabel('调用哪个流程').selectOption(flow)
      }
      await page.getByTestId('workflow-login').click()
      await pick('#login', 'click')
      await page.getByTestId('workflow-one').click()
      const output = page.getByTestId('workflow-output')
      await expect(output).toContainText('测试完成')
      await page.getByTestId('workflow-record').click()
      await act('#credits')
      await page.getByTestId('workflow-record').click()
      await page.getByTestId('workflow-import-recording').click()
      await expect(output).toContainText('录制步骤已加入')
      await page.getByTestId('workflow-save').click()
      await expect(output).toContainText('已保存')
      await page.getByRole('button', { name: '删除步骤' }).click()
      await page.getByTestId('workflow-balance').click()
      await pick('#credits', 'balance')
      await page.getByTestId('workflow-all').click()
      await expect(output).toContainText('余额 0')
      await page.getByTestId('workflow-checkin').click()
      await pick('#profile', 'branch')
      await call('login')
      await call('balance')
      await pick('#collect', 'submit')
      const timeoutInput = page.getByLabel('超时 (秒)')
      await timeoutInput.fill('1000')
      await page.getByLabel('重试次数').fill('2')
      await expect(timeoutInput).toHaveValue('300', { timeout: 2000 })
      await expect(page.getByText('超时已调整为 300 秒')).toBeVisible()
      await timeoutInput.fill('1')
      expect(submitted).toBe(0)
      await pick('#result', 'success')
      await page.getByLabel('包含文字').fill('完成')
      await call('balance')
      await page.getByTestId('workflow-add-already-branch').click()
      await page.getByLabel('目标元素', { exact: true }).fill('#result')
      await page.getByLabel('包含文字').fill('NEVER_PRESENT')
      await page.getByTestId('workflow-node-1').click()
      await page.getByLabel('目标元素', { exact: true }).fill('#result')
      await page.getByTestId('workflow-node-0').click()
      await page.getByTestId('workflow-view-toggle').click()
      await expect(page.getByTestId('workflow-diagram')).toBeVisible()
      await expect(page.getByTestId('workflow-diagram')).toContainText('不满足')
      await expect(page.locator('.wf-canvas-node')).toHaveCount(8)
      const branchPorts = page.locator('.wf-canvas-node.is-selected .wf-canvas-port-label')
      await expect(branchPorts).toHaveText(['满足', '不满足'])
      expect(
        await branchPorts.evaluateAll((labels) =>
          labels.every((label) => {
            const card = label.closest('.wf-canvas-node')!.getBoundingClientRect()
            const rect = label.getBoundingClientRect()
            return rect.right <= card.right && rect.left >= card.left
          })
        )
      ).toBe(true)
      await page.getByRole('button', { name: '自动布局', exact: true }).click()
      await page.getByTestId('workflow-view-toggle').click()
      await page.getByTestId('workflow-node-0').click()
      await page.getByLabel('满足时前往', { exact: true }).selectOption({ index: 2 })
      await page.getByLabel('自动化模式').selectOption('custom')
      await expect(executionState).toContainText('未保存，保存后：当前账号自定义流程')
      await page.getByTestId('workflow-save').click()
      await expect(output).toContainText('已保存')
      await expect(executionState).toContainText('已生效：当前账号自定义流程')
      await expect
        .poll(async () => (await snapshot()).sites[0].accounts?.[0].workflows?.mode)
        .toBe('custom')
      for (const width of [1200, 960]) {
        await app.evaluate(
          ({ BrowserWindow }, w) =>
            BrowserWindow.getAllWindows()
              .find((win) => win.webContents.getURL().includes('index.html'))
              ?.setContentSize(w, w === 960 ? 640 : 780),
          width
        )
        await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width)
        const layout = await page.getByTestId('workflow-editor').evaluate((el) => ({
          overflow: el.scrollWidth - el.clientWidth,
          stage: el.querySelector('.embedded-browser-stage')!.getBoundingClientRect().width,
          tiny: Array.from(
            el.querySelectorAll<HTMLElement>('input,select,button,label,span,p')
          ).filter((n) => n.offsetWidth && parseFloat(getComputedStyle(n).fontSize) < 13).length
        }))
        expect(layout.overflow).toBeLessThanOrEqual(0)
        expect(layout.tiny).toBe(0)
        await expect(page.getByTestId('workflow-one')).toBeInViewport({ ratio: 1, timeout: 1000 })
        await expect
          .poll(
            async () =>
              page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight),
            { timeout: 1000 }
          )
          .toBeLessThanOrEqual(0)
        expect(layout.stage).toBeGreaterThan(350)
        await page.screenshot({ path: test.info().outputPath('workflow-' + width + '.png') })
        await page.getByTestId('btn-theme-toggle').click()
      }
      await open.click()
      await page.getByTestId('workflow-query').click({ timeout: 2200 })
      await expect
        .poll(async () => (await snapshot()).sites[0].accounts?.[0].resource?.observation?.value)
        .toBe(0)
      await page.getByRole('tab', { name: '站点工作台' }).click()
      await page.getByRole('tab', { name: '资源管理' }).click()
      const accountResource = page.getByTestId('resource-' + id + '::a')
      await expect(accountResource).toContainText('0')
      await expect(accountResource).toContainText('查询')
      await expect(accountResource).toContainText('已配置自定义查余额流程')
      await expect(accountResource.getByRole('button', { name: '打开站点运行流程' })).toBeVisible()
      await expect(accountResource.getByRole('button', { name: '验账设置' })).toHaveCount(0)
      const otherAccountResource = page.getByTestId('resource-' + id + '::b')
      await expect(otherAccountResource.getByRole('button', { name: '验账设置' })).toBeVisible()
      expect((await snapshot()).dailyStatus[id + '::a']).toBeUndefined()
      await page.getByRole('tab', { name: '内置浏览' }).click()
      await open.click()
      await page.getByTestId('select-browser-account').selectOption('b')
      await expect(page.getByLabel('自动化模式')).toHaveValue('builtin')
      await page.getByLabel('复制来源账号').selectOption({ index: 1 })
      await page.getByTestId('workflow-copy').click()
      await page.getByLabel('步骤名称').fill('账号 B 的判断')
      await page.getByTestId('workflow-save').click()
      await expect(output).toContainText('已保存')
      const accounts = (await snapshot()).sites[0].accounts!
      expect(accounts[0].workflows?.checkin.find((s) => s.action === 'submit')).toMatchObject({
        timeout: 1000,
        retries: 2
      })
      expect(accounts[1].workflows?.mode).toBe('builtin')
      expect(accounts[0].workflows?.checkin[0].name).not.toEqual(
        accounts[1].workflows?.checkin[0].name
      )
      const excluded = await page.evaluate(async (siteId) => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        await api.toggleSiteAutoCheckin(siteId, false)
        const site = (await api.getSnapshot()).sites.find((item) => item.id === siteId)!
        return {
          autoCheckin: site.autoCheckin,
          ownerModes: site.accounts?.map((account) => account.workflows?.mode)
        }
      }, id)
      expect(excluded.autoCheckin).toBe(false)
      expect(excluded.ownerModes).toEqual(['custom', 'builtin'])
      await page.evaluate(async (siteId) => {
        await (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi.toggleSiteAutoCheckin(
          siteId,
          true
        )
      }, id)
      await expect(executionState).toContainText('调度：参与自动签到')
      await page.evaluate(() =>
        (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi.runAll()
      )
      await expect
        .poll(async () => (await snapshot()).dailyStatus[id + '::a']?.status)
        .toBe('success')
      const final = await snapshot()
      expect(final.dailyStatus[id + '::a'].balance).toMatchObject({ after: 3 })
      expect(final.dailyStatus[id + '::b']).toBeUndefined()
      expect(submitted).toBe(1)
    } finally {
      server.close()
    }
  })

  test('workflow uses local account references, cancels waits and reserves a real submission once', async () => {
    let count = 0
    const server = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      if (req.url === '/claim') {
        count++
        res.end('ok')
        return
      }
      res.end(`<input id="username" autocomplete="username"><input id="pw" type="password">
       <button id="login" onclick="if(document.getElementById('username').value==='alice'&&document.getElementById('pw').value==='LOCAL_TEST_ONLY')document.getElementById('ready').hidden=false">登录</button>
       <span id="ready" hidden>已登录</span><button id="claim" onclick="fetch('/claim')">确认签到</button>`)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
      const site = await page.evaluate(
        async (siteUrl) =>
          (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi.upsertSite({
            name: '本地登录',
            siteUrl,
            enabled: true,
            authType: 'password',
            loginRule: { username: 'alice', password: 'LOCAL_TEST_ONLY' },
            checkinRule: { mode: 'click', successKeywords: [], alreadySignedKeywords: [] }
          }),
        url
      )
      await page.reload()
      await page.getByTestId('btn-open-site-' + site.id).click()
      await expect(page.getByTestId('workflow-toggle')).toBeVisible()
      await expect
        .poll(() =>
          page.evaluate(async () => {
            const browser = (
              await (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi.getSnapshot()
            ).embeddedBrowser
            return browser.visible && !browser.loading
          })
        )
        .toBe(true)
      const credentialFlows: import('../../src/shared/workflows').WorkflowSet = {
        mode: 'custom',
        login: [
          { id: 'user', name: '用户名', action: 'username', selector: '#username' },
          { id: 'pass', name: '密码', action: 'password', selector: '#pw' },
          { id: 'login', name: '登录', action: 'click', selector: '#login' },
          { id: 'ok', name: '确认登录', action: 'visible', selector: '#ready', timeout: 1000 }
        ],
        checkin: [
          { id: 'submit', name: '提交签到', action: 'submit', selector: '#claim' },
          {
            id: 'yes',
            name: '确认结果',
            action: 'success',
            selector: '#missing',
            timeout: 200,
            text: '成功'
          }
        ],
        balance: [
          { id: 'wait', name: '手工确认', action: 'manual', selector: '#pending', timeout: 30000 }
        ]
      }
      const currentTab = await page.evaluate(async (set) => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        const tabId = (await api.getSnapshot()).embeddedBrowser.activeTabId!
        await api.saveWorkflows(tabId, set)
        return tabId
      }, credentialFlows)
      await page.getByTestId('workflow-sign-in').click()
      await expect(page.getByTestId('browser-auto-login-feedback')).toContainText(
        '登录流程已执行完成',
        { timeout: 4000 }
      )
      const safe = await page.evaluate(async () => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        return JSON.stringify([(await api.getSnapshot()).sites, await api.exportBackup()])
      })
      expect(safe).not.toMatch(/LOCAL_TEST_ONLY|encryptedPassword/i)
      expect(fs.readFileSync(path.join(dataDir, 'data', 'sites.json'), 'utf8')).not.toContain(
        'LOCAL_TEST_ONLY'
      )
      await page.getByTestId('workflow-toggle').click()
      await page.getByTestId('workflow-balance').click()
      await page.getByTestId('workflow-from').click()
      await page.getByRole('button', { name: '停止测试' }).click()
      await expect(page.getByTestId('workflow-output')).toContainText('已停止流程')
      const submit = () =>
        page.evaluate(
          ({ tab, set }) =>
            (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi.testWorkflow(tab, set, {
              flow: 'checkin'
            }),
          { tab: currentTab, set: credentialFlows }
        )
      const rejected = await page.evaluate(
        async (args) => {
          const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
          const result = await api.testWorkflow(
            args.tab,
            {
              ...args.set,
              checkin: [args.set.checkin[0], { id: 'rejected', name: '领取失败', action: 'fail' }]
            },
            { flow: 'checkin' }
          )
          return { result, entry: (await api.getSnapshot()).dailyStatus[args.id] }
        },
        { tab: currentTab, set: credentialFlows, id: site.id }
      )
      expect(rejected.result.status).toBe('failed')
      expect(rejected.entry).toMatchObject({ status: 'failed', businessRejected: true })
      await expect.poll(() => count).toBe(1)
      const first = await submit()
      expect(first.status).toBe('interrupted')
      expect(first.message).toContain('确认结果')
      expect((await submit()).message).toContain('已提交')
      expect(count).toBe(2)
      await expect(
        page.evaluate(
          ({ tab, set }) =>
            (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi.saveWorkflows(tab, {
              ...set,
              login: [{ id: 'url', action: 'goto', name: '测试', url: 'file:///invalid' }]
            }),
          { tab: currentTab, set: credentialFlows }
        )
      ).rejects.toThrow(/仅允许本站/)
    } finally {
      server.close()
    }
  })

  test('guided setup records only same-site clicks after login and does not replay the demonstration', async () => {
    let submissions = 0
    const server = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      if (req.url === '/submit') {
        submissions++
        res.end('领取完成')
        return
      }
      res.end(`<button id="login" onclick="history.pushState({},'', '/daily?token=PRIVATE'); this.remove()">登录</button>
<input id="sensitive"><button id="claim" onclick="fetch('/submit').then(r=>r.text()).then(t=>{document.querySelector('#result').textContent=t;document.querySelector('#credits').textContent='17 积分'})">领取</button>
<div id="result"></div><div id="credits">12 积分</div>`)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
      const act = (code: string) =>
        app.evaluate(
          async ({ webContents }, args) => {
            const target = webContents
              .getAllWebContents()
              .find((w) => w.getURL().startsWith(args.origin))
            if (!target) return false
            return target.executeJavaScript(args.code, true)
          },
          { origin, code }
        )
      const snapshot = () =>
        page.evaluate(async () =>
          (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi.getSnapshot()
        )
      await expect(page.getByTestId('btn-guided-setup')).toBeVisible({ timeout: 1600 })
      await page.getByTestId('btn-guided-setup').click()
      await page.getByLabel('接入网址').fill(origin + '/?code=PRIVATE')
      await page.getByText('创建并打开').click()
      const start = page.getByRole('button', { name: '开始演示' })
      await expect(start).toBeEnabled()
      await expect.poll(() => act("!!document.querySelector('#login')")).toBe(true)
      await act("document.querySelector('#login').click()")
      await start.click()
      await expect(page.getByText('结束演示')).toBeVisible()
      await act(
        "const el=document.querySelector('#sensitive');el.click();el.value='INPUT_SECRET';el.dispatchEvent(new Event('change',{bubbles:true}));document.querySelector('#claim').click()"
      )
      await expect.poll(() => act("document.querySelector('#result').textContent")).toBe('领取完成')
      await page.getByText('结束演示').click()
      const save = page.getByRole('button', { name: '保存并等待验证' })
      await expect(save).toBeDisabled()
      await page.getByText('拾取成功提示').click()
      await expect.poll(async () => (await snapshot()).embeddedBrowser.pickerActive).toBe(true)
      await act("document.querySelector('#result').click()")
      await expect
        .poll(async () => (await snapshot()).embeddedBrowser.lastPicked?.text, { timeout: 2000 })
        .toBe('领取完成')
      await expect(page.getByLabel('新增成功提示')).toHaveValue('领取完成', { timeout: 2000 })
      await page.getByText('拾取余额').click()
      await expect.poll(async () => (await snapshot()).embeddedBrowser.pickerActive).toBe(true)
      await act("document.querySelector('#credits').click()")
      await page.getByLabel('验账单位').fill('积分')
      await save.click()
      await expect(page.getByText(/次日起.*验证一次/)).toBeVisible()
      await page.evaluate(async () =>
        (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi.runAll()
      )
      await page.reload()
      const { sites } = await snapshot()
      expect(sites).toHaveLength(1)
      expect(sites[0]).toMatchObject({
        sessionScope: 'isolated',
        authType: 'session',
        checkinUrl: origin + '/daily',
        trial: { state: 'pending', steps: [{ type: 'click', text: '领取' }] },
        verify: { enabled: true, mode: 'dom_selector', unitLabel: '积分' },
        checkinRule: { successKeywords: ['领取完成'] }
      })
      expect(JSON.stringify(sites)).not.toMatch(/PRIVATE|INPUT_SECRET/)
      expect(submissions).toBe(1)
      // Only backdate the trial in this isolated fixture. Relaunch to test persistence.
      await app.close()
      const file = path.join(dataDir, 'data', 'sites.json')
      const records = JSON.parse(fs.readFileSync(file, 'utf8'))
      records[0].trial.date = '2000-01-01'
      fs.writeFileSync(file, JSON.stringify(records))
      await launch()
      await page.getByRole('button', { name: '验证', exact: true }).click()
      await expect.poll(async () => (await snapshot()).sites[0].trial?.state).toBe('verified')
      expect((await snapshot()).sites[0].autoCheckin).toBe(false)
      await page.evaluate(async () =>
        (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi.runAll()
      )
      expect(submissions).toBe(2)
      await page.getByText('确认启用', { exact: true }).click()
      await page
        .locator('.rule-tools')
        .getByRole('button', { name: '确认启用', exact: true })
        .click()
      await expect.poll(async () => (await snapshot()).sites[0].checkinRule.mode).toBe('steps')
      await page.getByRole('tab', { name: '站点工作台' }).click()
      await page.getByRole('tab', { name: '资源管理' }).click()
      await expect(page.getByTestId('resource-' + sites[0].id)).toContainText('17 积分')
      expect(submissions).toBe(2)
    } finally {
      server.close()
    }
  })

  test('picked balance saves the unique deep card and the active account reading across restart', async () => {
    const cards = ['$44.00', '$12.50', '$0.00', '$273.08'].map(
      (v) => '<section>' + '<div>'.repeat(6) + v + '</div>'.repeat(6) + '</section>'
    )
    const server = http.createServer((_req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      res.end('<main>' + cards.join('') + '</main>')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const siteUrl = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
      const data = () =>
        page.evaluate(async () =>
          (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi.getSnapshot()
        )
      const id = await page.evaluate(async (url) => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        const site = await api.upsertSite({
          siteUrl: url,
          name: '余额拾取',
          enabled: true,
          authType: 'password',
          loginRule: {},
          accounts: ['a', 'b'].map((key) => ({
            id: key,
            label: key,
            enabled: true,
            authType: 'password'
          })),
          checkinRule: { mode: 'click', successKeywords: [], alreadySignedKeywords: [] }
        })
        await api.editResource(site.id, 'b', { label: '测试用途', low: 20, unit: 'USD' })
        return site.id
      }, siteUrl)
      await page.reload()
      await page.getByRole('tab', { name: '资源管理' }).click()
      await page.getByTestId('input-site-search').fill('测试用途')
      const row = page.getByTestId('resource-' + id + '::b')
      await row.getByText('打开').click()
      const act = (code: string) =>
        app.evaluate(
          async ({ webContents }, args) => {
            const wc = webContents
              .getAllWebContents()
              .find((w) => w.getURL().startsWith(args.siteUrl))
            return wc?.executeJavaScript(args.code, true)
          },
          { code, siteUrl }
        )
      await expect.poll(() => act("document.querySelectorAll('section').length")).toBe(4)
      const pick = async (index: number) => {
        await page.getByTestId('btn-browser-picker').click()
        await expect(page.getByTestId('picker-active-banner')).toBeVisible()
        await act("document.querySelectorAll('section div:not(:has(div))')[" + index + '].click()')
        await expect(page.getByTestId('picker-result-bar')).toBeVisible()
      }
      await pick(1)
      const count = page.getByTestId('picker-match-count')
      const apply = page.getByTestId('btn-apply-balance-sel')
      const feedback = page.getByTestId('picker-feedback')
      await expect(count).toHaveText('唯一命中 (1)', { timeout: 1400 })
      await apply.click()
      await expect(feedback).toContainText('已设为余额验账元素')
      const saved = (await data()).sites[0]
      expect(saved.accounts![1].resource).toMatchObject({
        label: '测试用途',
        low: 20,
        observation: { value: 12.5, source: 'picker', unit: 'USD' }
      })
      expect(saved.accounts![0].resource).toBeUndefined()
      await act("document.body.append(document.querySelector('main').cloneNode(true))")
      await apply.click()
      await expect(feedback).toContainText('未保存')
      expect((await data()).sites[0].updatedAt).toBe(saved.updatedAt)
      await act("document.querySelectorAll('main')[1].remove()")
      await pick(2)
      await apply.click()
      await expect(feedback).toContainText('已设为余额验账元素')
      await page.getByRole('tab', { name: '站点工作台' }).click()
      await expect(page.getByRole('tab', { name: '资源管理' })).toHaveAttribute(
        'aria-selected',
        'true'
      )
      await expect(page.getByTestId('input-site-search')).toHaveValue('测试用途')
      await expect(row).toContainText('0 USD')
      await app.close()
      await launch()
      await page.getByRole('tab', { name: '资源管理' }).click()
      const restartedRow = page.getByTestId('resource-' + id + '::b')
      await expect(restartedRow).toContainText('0 USD')
      await expect(restartedRow).toContainText('网页拾取')
      await expect(restartedRow).toContainText('余额不足')

      const snap = await data()
      expect(snap.sites[0].verify?.mode).toBe('dom_selector')
      expect(snap.runs).toHaveLength(0)
      expect(snap.dailyStatus).toEqual({})
    } finally {
      server.close()
    }
  })
})
