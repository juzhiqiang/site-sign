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
      await page.getByTestId('tab-resources').click()
      const a = page.getByTestId('resource-' + id + '::a'),
        b = page.getByTestId('resource-' + id + '::b')
      await a.getByLabel('编辑资源').click()
      await a.getByLabel('资源用途').fill('翻译')
      await a.getByLabel('手动登记余额').fill('0')
      await a.getByLabel('余额预警线').fill('5')
      await a.getByText('保存资源').click()
      await expect(a).toContainText('余额不足')
      await page.reload()
      await page.getByTestId('tab-resources').click()
      await expect(a).toContainText('0 积分')
      await expect(b).toContainText('余额未记录')
      await page.getByLabel('搜索资源').fill('翻译')
      await expect(b).toBeHidden()
      expect(calls).toEqual([])
      await a.getByText('刷新余额').click()
      await expect(a).toContainText('42 积分')
      await expect(a).not.toContainText('余额不足')
      expect(calls).toEqual(['GET /balance'])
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
      await page.getByTestId('tab-resources').click()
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
      await page.getByTestId('tab-resources').click()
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
      await app.close()
      await launch()
      await page.getByTestId('tab-resources').click()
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
