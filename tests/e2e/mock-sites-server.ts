import http, { type IncomingMessage, type Server, type ServerResponse } from 'http'
import type { AddressInfo } from 'net'

export interface MockSitesStats {
  linuxdoSiteHits: number
  linuxdoCheckins: number
  githubSiteHits: number
  githubCheckins: number
  passwordCheckins: number
  cfSlowChallengeServed: number
  cfSlowCheckins: number
  cfTurnstileCheckins: number
  freshRewardLogins: number
  directHttpCheckins: number
  recipeCheckins: number
  modalTermsCheckins: number
  accordionPwdCheckins: number
  customPreloginCheckins: number
  iframeCheckins: number
}

export interface MockSitesHarness {
  linuxdoBaseUrl: string
  githubBaseUrl: string
  sitesBaseUrl: string
  iframeBaseUrl: string
  stats: MockSitesStats
  resetStats: () => void
  close: () => Promise<void>
}

function parseCookies(req: IncomingMessage): Record<string, string> {
  const header = req.headers.cookie ?? ''
  const result: Record<string, string> = {}
  for (const part of header.split(';')) {
    const idx = part.indexOf('=')
    if (idx <= 0) continue
    const key = part.slice(0, idx).trim()
    const val = part.slice(idx + 1).trim()
    result[key] = decodeURIComponent(val)
  }
  return result
}

function readRequestBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', () => resolve(''))
  })
}

function sendHtml(res: ServerResponse, status: number, html: string, extraHeaders?: Record<string, string>): void {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  })
  res.end(html)
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  })
  res.end(JSON.stringify(data))
}

function redirect(res: ServerResponse, location: string, setCookie?: string): void {
  const headers: Record<string, string> = { Location: location, 'Cache-Control': 'no-store' }
  if (setCookie) headers['Set-Cookie'] = setCookie
  res.writeHead(302, headers)
  res.end()
}

function listenServer(server: Server): Promise<string> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo
      resolve(`http://127.0.0.1:${addr.port}`)
    })
  })
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve())
  })
}

export async function startMockSitesServer(): Promise<MockSitesHarness> {
  const stats: MockSitesStats = {
    linuxdoSiteHits: 0,
    linuxdoCheckins: 0,
    githubSiteHits: 0,
    githubCheckins: 0,
    passwordCheckins: 0,
    cfSlowChallengeServed: 0,
    cfSlowCheckins: 0,
    cfTurnstileCheckins: 0,
    freshRewardLogins: 0,
    directHttpCheckins: 0,
    recipeCheckins: 0,
    modalTermsCheckins: 0,
    accordionPwdCheckins: 0,
    customPreloginCheckins: 0,
    iframeCheckins: 0
  }
  let freshRewardQuota = 1_000_000 // $2.00 initial quota (unitDivisor 500000)

  let linuxdoBaseUrl = ''
  let githubBaseUrl = ''
  let sitesBaseUrl = ''
  let iframeBaseUrl = ''

  // 1. Mock Linux.do provider server
  const linuxdoServer = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', linuxdoBaseUrl || 'http://127.0.0.1')
    const cookies = parseCookies(req)
    const user = cookies['mock_ld_user']

    if (url.pathname === '/session/current.json') {
      if (user) {
        sendJson(res, 200, { current_user: { username: user } })
      } else {
        sendJson(res, 404, { errors: ['not_logged_in'] })
      }
      return
    }

    if (url.pathname === '/login' && req.method === 'GET') {
      sendHtml(
        res,
        200,
        `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>Mock Linux.do 登录</title></head>
<body>
  <h1>Mock Linux.do 登录</h1>
  <form method="POST" action="/login">
    <button id="mock-ld-login-btn" type="submit">确认模拟登录 Linux.do</button>
  </form>
</body>
</html>`
      )
      return
    }

    if (url.pathname === '/login' && req.method === 'POST') {
      redirect(res, '/', 'mock_ld_user=linuxtester; Path=/')
      return
    }

    if (url.pathname === '/oauth2/authorize') {
      const redirectUri = url.searchParams.get('redirect_uri') || '/'
      const clientId = url.searchParams.get('client_id') || ''
      if (clientId === 'revoked_client') {
        sendHtml(
          res,
          400,
          `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>OAuth Error</title></head>
<body>
  <h1>unauthorized_client</h1>
  <p>The client is not authorized to request an authorization code using this method</p>
</body>
</html>`
        )
        return
      }
      if (!user) {
        redirect(res, '/login')
        return
      }
      const nextHref = `${redirectUri}${redirectUri.includes('?') ? '&' : '?'}code=mock_ld_code`
      sendHtml(
        res,
        200,
        `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>Linux.do OAuth 授权确认</title></head>
<body>
  <h1>Linux.do 应用授权</h1>
  <p>允许第三方站点使用 @${user} 身份登录？</p>
  <button data-oauth-approve type="button" onclick="window.location.href='${nextHref}'">允许授权</button>
</body>
</html>`
      )
      return
    }

    sendHtml(
      res,
      200,
      `<!doctype html>
<html lang="zh-CN" class="${user ? 'logged-in' : ''}">
<head><meta charset="utf-8"><title>Mock Linux.do 首页</title></head>
<body>
  <h1>Mock Linux.do</h1>
  ${user ? `<div id="current-user" data-current-user="${user}">@${user}</div>` : '<a href="/login">登录</a>'}
</body>
</html>`
    )
  })

  // 2. Mock GitHub provider server
  const githubServer = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', githubBaseUrl || 'http://127.0.0.1')
    const cookies = parseCookies(req)
    const user = cookies['mock_gh_user']

    if (url.pathname === '/settings/profile') {
      if (!user) {
        redirect(res, '/login')
        return
      }
      sendHtml(
        res,
        200,
        `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="user-login" content="${user}">
  <title>Mock GitHub Profile</title>
</head>
<body><h1>GitHub Profile: ${user}</h1></body>
</html>`
      )
      return
    }

    if (url.pathname === '/login' && req.method === 'GET') {
      sendHtml(
        res,
        200,
        `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Sign in to GitHub</title></head>
<body>
  <h1>Mock GitHub Sign in</h1>
  <form method="POST" action="/login">
    <button id="mock-gh-login-btn" type="submit">Sign in as octodev</button>
  </form>
</body>
</html>`
      )
      return
    }

    if (url.pathname === '/login' && req.method === 'POST') {
      redirect(res, '/settings/profile', 'mock_gh_user=octodev; Path=/')
      return
    }

    if (url.pathname === '/login/oauth/authorize') {
      const redirectUri = url.searchParams.get('redirect_uri') || '/'
      if (!user) {
        redirect(res, '/login')
        return
      }
      const nextHref = `${redirectUri}${redirectUri.includes('?') ? '&' : '?'}code=mock_gh_code`
      sendHtml(
        res,
        200,
        `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Authorize GitHub App</title></head>
<body>
  <h1>Authorize Mock Site</h1>
  <button id="js-oauth-authorize-btn" type="button" onclick="window.location.href='${nextHref}'">Authorize</button>
</body>
</html>`
      )
      return
    }

    sendHtml(res, 200, '<!doctype html><html><body>Mock GitHub</body></html>')
  })

  // 3. Mock target sites server (OAuth, Password, CF Slow, CF Turnstile, Manual)
  const sitesServer = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', sitesBaseUrl || 'http://127.0.0.1')
    const cookies = parseCookies(req)

    // --- Site A: Linux.do OAuth dependent site ---
    if (url.pathname === '/ld-site/checkin') {
      stats.linuxdoSiteHits += 1
      if (!cookies['ld_site_authed']) {
        redirect(res, '/ld-site/login')
        return
      }
      sendHtml(
        res,
        200,
        `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>Linux.do 依赖签到站</title></head>
<body>
  <h1>Linux.do 依赖站控制台</h1>
  <button id="checkin-btn" type="button">每日签到</button>
  <div id="checkin-result"></div>
  <script>
    document.getElementById('checkin-btn').addEventListener('click', async () => {
      await fetch('/ld-site/api/checkin', { method: 'POST' });
      document.getElementById('checkin-result').textContent = '签到成功，获得 10 积分';
    });
  </script>
</body>
</html>`
      )
      return
    }

    if (url.pathname === '/ld-site/api/checkin' && req.method === 'POST') {
      stats.linuxdoCheckins += 1
      sendJson(res, 200, { ok: true, message: '签到成功' })
      return
    }

    if (url.pathname === '/ld-site/login') {
      const callbackUrl = `${sitesBaseUrl}/ld-site/oauth/callback`
      const oauthUrl = `${linuxdoBaseUrl}/oauth2/authorize?redirect_uri=${encodeURIComponent(callbackUrl)}`
      sendHtml(
        res,
        200,
        `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>Linux.do 依赖站登录</title></head>
<body>
  <h1>请登录 Linux.do 依赖站</h1>
  <a id="oauth-linuxdo-btn" href="${oauthUrl}">使用 Linux.do 登录</a>
</body>
</html>`
      )
      return
    }

    if (url.pathname === '/ld-site/oauth/callback') {
      redirect(res, '/ld-site/checkin', 'ld_site_authed=1; Path=/ld-site')
      return
    }

    // --- Site G: GitHub OAuth site using window.open('_blank') popup (New-API pattern) ---
    if (url.pathname === '/gh-site/console/log') {
      stats.githubSiteHits += 1
      if (!cookies['gh_site_authed']) {
        redirect(res, '/gh-site/login')
        return
      }
      stats.githubCheckins += 1
      sendHtml(
        res,
        200,
        `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>GitHub 生态站控制台</title></head>
<body><h1>GitHub 生态站已登录</h1><p>今日访问记录已更新</p></body>
</html>`
      )
      return
    }

    if (url.pathname === '/gh-site/login') {
      const callbackUrl = `${sitesBaseUrl}/gh-site/oauth/github`
      const oauthUrl = `${githubBaseUrl}/login/oauth/authorize?redirect_uri=${encodeURIComponent(callbackUrl)}`
      sendHtml(
        res,
        200,
        `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>GitHub 生态站登录</title></head>
<body>
  <h1>登录 GitHub 生态站</h1>
  <button id="oauth-github-btn" type="button" onclick="window.open('${oauthUrl}', '_blank')">使用 GitHub 继续</button>
</body>
</html>`
      )
      return
    }

    if (url.pathname === '/gh-site/oauth/github') {
      // Simulate New-API SPA callback page that briefly exchanges code, sets cookie, and redirects popup to /console without closing it
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Set-Cookie': 'gh_site_authed=1; Path=/gh-site',
        'Cache-Control': 'no-store'
      })
      res.end(`<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>正在处理 GitHub 登录</title></head>
<body>
  <p>正在完成 OAuth 登录...</p>
  <script>setTimeout(() => { window.location.replace('/gh-site/console'); }, 400);</script>
</body>
</html>`)
      return
    }

    if (url.pathname === '/gh-site/console') {
      sendHtml(
        res,
        200,
        `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>GitHub 生态站首页</title></head>
<body><h1>欢迎回到控制台</h1></body>
</html>`
      )
      return
    }

    // --- Site H: requireFreshLogin + rewardOnLogin + balance snapshot reader ---
    if (url.pathname === '/fresh-reward/console') {
      if (!cookies['fresh_authed']) {
        redirect(res, '/fresh-reward/login')
        return
      }
      sendHtml(
        res,
        200,
        `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>退登重进奖励站</title></head>
<body><h1>退登重进奖励站控制台</h1><div id="quota-display">当前额度: ${freshRewardQuota / 500000} USD</div></body>
</html>`
      )
      return
    }

    if (url.pathname === '/fresh-reward/api/self') {
      sendJson(res, 200, { success: true, data: { quota: freshRewardQuota } })
      return
    }

    if (url.pathname === '/fresh-reward/login' && req.method === 'GET') {
      sendHtml(
        res,
        200,
        `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>退登重进奖励站登录</title></head>
<body>
  <form method="POST" action="/fresh-reward/login">
    <input name="username" type="text" />
    <input name="password" type="password" />
    <button type="submit">登录</button>
  </form>
</body>
</html>`
      )
      return
    }

    if (url.pathname === '/fresh-reward/login' && req.method === 'POST') {
      const body = await readRequestBody(req)
      const params = new URLSearchParams(body)
      if (params.get('username') === 'reward-user' && params.get('password') === 'reward-pass') {
        stats.freshRewardLogins += 1
        // Grant +$1.00 (+500000 quota) upon each fresh login
        freshRewardQuota += 500_000
        redirect(res, '/fresh-reward/console', 'fresh_authed=1; Path=/fresh-reward')
      } else {
        sendHtml(res, 200, '<!doctype html><html><body>账号错误</body></html>')
      }
      return
    }

    // --- Site J: Recipe DSL (steps) site: click -> extract_text -> fill {{copied}} -> click -> assert_text ---
    if (url.pathname === '/recipe-site/checkin') {
      sendHtml(
        res,
        200,
        `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>步骤链签到站</title></head>
<body>
  <h1>步骤链 DSL 签到站</h1>
  <button id="open-code-btn" type="button">获取签到口令</button>
  <div id="code-modal" style="display: none; margin-top: 16px;">
    <div>今日口令：<code id="daily-token">SIGN-2026-OK</code></div>
    <input id="token-input" type="text" placeholder="请输入口令" />
    <button id="confirm-token-btn" type="button">提交口令</button>
  </div>
  <div id="recipe-result"></div>
  <script>
    document.getElementById('open-code-btn').addEventListener('click', () => {
      document.getElementById('code-modal').style.display = 'block';
    });
    document.getElementById('confirm-token-btn').addEventListener('click', async () => {
      const val = document.getElementById('token-input').value.trim();
      if (val === 'SIGN-2026-OK') {
        await fetch('/recipe-site/api/checkin', { method: 'POST' });
        document.getElementById('recipe-result').textContent = '口令校验通过，签到成功';
      } else {
        document.getElementById('recipe-result').textContent = '口令错误';
      }
    });
  </script>
</body>
</html>`
      )
      return
    }

    if (url.pathname === '/recipe-site/api/checkin' && req.method === 'POST') {
      stats.recipeCheckins += 1
      sendJson(res, 200, { ok: true })
      return
    }

    // --- Site I: L3 HTTP direct fast-path API site (no CF) ---
    if (url.pathname === '/direct-api/checkin' && req.method === 'POST') {
      stats.directHttpCheckins += 1
      sendJson(res, 200, { ok: true, message: '签到成功，直连完成' })
      return
    }

    // --- Site B: Independent Password site ---
    if (url.pathname === '/pwd-site/checkin') {
      if (!cookies['pwd_site_authed']) {
        redirect(res, '/pwd-site/login')
        return
      }
      sendHtml(
        res,
        200,
        `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>账密独立签到站</title></head>
<body>
  <h1>账密独立站</h1>
  <button id="checkin-btn" type="button">立即签到</button>
  <div id="checkin-result"></div>
  <script>
    document.getElementById('checkin-btn').addEventListener('click', async () => {
      await fetch('/pwd-site/api/checkin', { method: 'POST' });
      document.getElementById('checkin-result').textContent = '签到成功，积分已到账';
    });
  </script>
</body>
</html>`
      )
      return
    }

    if (url.pathname === '/pwd-site/api/checkin' && req.method === 'POST') {
      stats.passwordCheckins += 1
      sendJson(res, 200, { ok: true, message: '签到成功' })
      return
    }

    if (url.pathname === '/pwd-site/login' && req.method === 'GET') {
      sendHtml(
        res,
        200,
        `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>账密站登录</title></head>
<body>
  <h1>账号密码登录</h1>
  <form method="POST" action="/pwd-site/login">
    <input name="username" type="email" placeholder="邮箱" />
    <input name="password" type="password" placeholder="密码" />
    <button type="submit">登录</button>
  </form>
</body>
</html>`
      )
      return
    }

    if (url.pathname === '/pwd-site/login' && req.method === 'POST') {
      const body = await readRequestBody(req)
      const params = new URLSearchParams(body)
      if (params.get('username') === 'demo@example.com' && params.get('password') === 's3cr3t-pass') {
        redirect(res, '/pwd-site/checkin', 'pwd_site_authed=1; Path=/pwd-site')
      } else {
        sendHtml(res, 200, '<!doctype html><html><body><p>账号错误或密码错误</p></body></html>')
      }
      return
    }

    // --- Site C: Slow Cloudflare JS Challenge site ---
    if (url.pathname === '/cf-slow/checkin') {
      if (cookies['cf_slow_pass'] !== '1') {
        stats.cfSlowChallengeServed += 1
        sendHtml(
          res,
          403,
          `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Just a moment...</title></head>
<body>
  <div id="challenge-running">Checking if the site connection is secure...</div>
  <script>
    setTimeout(() => {
      document.cookie = 'cf_slow_pass=1; path=/cf-slow';
      window.location.reload();
    }, 1800);
  </script>
</body>
</html>`,
          {
            'cf-mitigated': 'challenge',
            server: 'cloudflare'
          }
        )
        return
      }
      sendHtml(
        res,
        200,
        `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>慢盾测试站</title></head>
<body>
  <h1>慢盾测试站</h1>
  <button id="checkin-btn" type="button">签到</button>
  <div id="checkin-result"></div>
  <script>
    document.getElementById('checkin-btn').addEventListener('click', async () => {
      await fetch('/cf-slow/api/checkin', { method: 'POST' });
      document.getElementById('checkin-result').textContent = '签到成功，慢盾已通过';
    });
  </script>
</body>
</html>`
      )
      return
    }

    if (url.pathname === '/cf-slow/api/checkin' && req.method === 'POST') {
      stats.cfSlowCheckins += 1
      sendJson(res, 200, { ok: true })
      return
    }

    // --- Site D: Interactive Cloudflare Turnstile site ---
    if (url.pathname === '/cf-turnstile/checkin') {
      sendHtml(
        res,
        200,
        `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>Turnstile 人机验证站</title></head>
<body style="font-family: sans-serif; padding: 32px;">
  <h1>Turnstile 人机验证站</h1>
  <div
    id="turnstile-box"
    class="cf-turnstile"
    data-sitesign-turnstile="true"
    style="width: 300px; height: 68px; border: 1px solid #cbd5e1; border-radius: 6px; padding: 16px; display: flex; align-items: center; gap: 10px;"
  >
    <label style="display:flex;align-items:center;gap:10px;cursor:pointer;font-size:15px;">
      <input id="mock-turnstile-checkbox" type="checkbox" style="width:20px;height:20px;" />
      <span>确认您是真人</span>
    </label>
    <input type="hidden" id="cf-token-input" name="cf-turnstile-response" value="" />
  </div>

  <div id="post-cf-area" style="display: none; margin-top: 20px;">
    <button id="checkin-btn" type="button">确认签到</button>
    <div id="checkin-result"></div>
  </div>

  <script>
    const cb = document.getElementById('mock-turnstile-checkbox');
    cb.addEventListener('change', () => {
      if (cb.checked) {
        document.getElementById('cf-token-input').value = 'mock-turnstile-verified-token';
        document.getElementById('turnstile-box').style.display = 'none';
        document.getElementById('post-cf-area').style.display = 'block';
      }
    });
    document.getElementById('checkin-btn').addEventListener('click', async () => {
      await fetch('/cf-turnstile/api/checkin', { method: 'POST' });
      document.getElementById('checkin-result').textContent = '签到成功，Turnstile 已通过';
    });
  </script>
</body>
</html>`
      )
      return
    }

    if (url.pathname === '/cf-turnstile/api/checkin' && req.method === 'POST') {
      stats.cfTurnstileCheckins += 1
      sendJson(res, 200, { ok: true })
      return
    }

    // --- Site E: Manual check-in site (keyword detection) ---
    if (url.pathname === '/manual-site/checkin') {
      sendHtml(
        res,
        200,
        `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>手动签到模拟站</title></head>
<body style="font-family: sans-serif; padding: 28px;">
  <h1>手动签到模拟站</h1>
  <button id="manual-checkin-btn" type="button">手动点击签到</button>
  <div id="manual-status">等待用户操作</div>
  <script>
    document.getElementById('manual-checkin-btn').addEventListener('click', () => {
      document.getElementById('manual-status').textContent = '签到成功（手动完成）';
    });
  </script>
</body>
</html>`
      )
      return
    }

    // --- Site F: Manual check-in site (explicit mark in UI) ---
    if (url.pathname === '/manual-mark/checkin') {
      sendHtml(
        res,
        200,
        `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>纯人工标记站</title></head>
<body><h1>纯人工标记站</h1><p>请完成操作后在主界面点击标记已签</p></body>
</html>`
      )
      return
    }

    // --- Site J: Modal login + Reka role=checkbox terms + marketing card decoy + static rule text ---
    if (url.pathname === '/modal-terms-site') {
      const authed = Boolean(cookies['modal_terms_authed'])
      const oauthUrl = `${linuxdoBaseUrl}/oauth2/authorize?redirect_uri=${encodeURIComponent(`${sitesBaseUrl}/modal-terms-site/oauth/callback`)}`
      sendHtml(
        res,
        200,
        `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>弹窗协议模拟站</title></head>
<body style="font-family: sans-serif; padding: 24px;">
  ${
    !authed
      ? `
  <h1>欢迎使用弹窗协议站</h1>
  <button type="button" class="decoy-card" data-act="login" onclick="document.getElementById('login-modal').style.display='block'">04 // 画廊与生态 灵感画廊与双端互通 5,443+ 分类提示词与创意广场一键带入，支持 PC 与小程序积分互通、独立签到及个人生图 API。</button>
  <button type="button" data-act="login" id="open-login-modal" onclick="document.getElementById('login-modal').style.display='block'">登录 / 注册</button>
  <div id="login-modal" style="display: none; margin-top: 16px; padding: 16px; border: 1px solid #ccc;">
    <label style="display: flex; gap: 8px; align-items: center;">
      <button type="button" role="checkbox" aria-checked="false" data-state="unchecked" id="terms-cb">□</button>
      <span>我已阅读并同意《用户协议》和《隐私政策》</span>
    </label>
    <p id="terms-err" role="alert" style="display: none; color: red;">请先阅读并同意用户协议</p>
    <button type="button" id="ld-oauth-btn" style="margin-top: 10px;">使用 Linux.do 登录</button>
  </div>
  <script>
    let agreed = false;
    const cb = document.getElementById('terms-cb');
    cb.addEventListener('click', () => {
      agreed = !agreed;
      cb.setAttribute('aria-checked', String(agreed));
      cb.setAttribute('data-state', agreed ? 'checked' : 'unchecked');
      cb.textContent = agreed ? '✓' : '□';
    });
    document.getElementById('ld-oauth-btn').addEventListener('click', () => {
      if (!agreed) {
        document.getElementById('terms-err').style.display = 'block';
        return;
      }
      window.location.href = '${oauthUrl}';
    });
  </script>`
      : `
  <h1>弹窗协议站工作台</h1>
  <p>签到规则：每天可签到一次，不可重复签到，每次签到获得 10 积分。</p>
  <button type="button" id="modal-checkin-btn">立即签到</button>
  <button type="button" id="base-ui-_r_picker_" data-testid="picker-demo-btn">拾取目标按钮</button>
  <span id="modal-balance">${100 + stats.modalTermsCheckins}</span>
  <div id="modal-checkin-toast"></div>
  <script>
    document.getElementById('modal-checkin-btn').addEventListener('click', async () => {
      const response = await fetch('/modal-terms-site/api/checkin', { method: 'POST' });
      const { balance } = await response.json();
      document.getElementById('modal-balance').textContent = String(balance);
      const toast = document.createElement('div');
      toast.textContent = '签到成功，已发放每日奖励';
      document.getElementById('modal-checkin-toast').appendChild(toast);
    });
    // Mount an open Shadow DOM floating check-in widget (mirrors a.12300.top /checkin/widget.js)
    const ckHost = document.createElement('div');
    ckHost.id = 'ck-widget-host';
    document.documentElement.appendChild(ckHost);
    const ckRoot = ckHost.attachShadow({ mode: 'open' });
    ckRoot.innerHTML =
      '<style>.fab{position:fixed;right:24px;bottom:24px;width:56px;height:56px;z-index:2147483000}.mask{position:fixed;inset:0;display:none;z-index:2147483001}.mask.on{display:flex}</style>' +
      '<button class="fab" id="fab" title="每日签到">签到</button>' +
      '<div class="mask" id="mask"><button class="btn" id="go">立即签到</button><div id="tip"></div></div>';
    ckRoot.getElementById('fab').addEventListener('click', () => {
      ckRoot.getElementById('mask').classList.add('on');
    });
    ckRoot.getElementById('go').addEventListener('click', () => {
      ckRoot.getElementById('tip').textContent = '签到成功，+¥1.00 Shadow 已到账';
    });
  </script>`
  }
</body>
</html>`
      )
      return
    }

    if (url.pathname === '/modal-terms-site/oauth/callback') {
      redirect(res, '/modal-terms-site', 'modal_terms_authed=1; Path=/modal-terms-site')
      return
    }

    if (url.pathname === '/modal-terms-site/api/checkin' && req.method === 'POST') {
      if (!cookies['modal_terms_authed']) {
        sendJson(res, 401, { ok: false })
        return
      }
      stats.modalTermsCheckins += 1
      sendJson(res, 200, { ok: true, balance: 100 + stats.modalTermsCheckins })
      return
    }

    // --- Site K: Collapsible password accordion (Luoying / SnowAPI pattern) ---
    if (url.pathname === '/accordion-pwd/checkin') {
      if (!cookies['accordion_pwd_authed']) {
        redirect(res, '/accordion-pwd/sign-in')
        return
      }
      sendHtml(
        res,
        200,
        `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>折叠账密站签到页</title></head>
<body>
  <h1>折叠账密站控制台</h1>
  <button type="button" id="acc-checkin-btn">立即签到</button>
  <div id="acc-result"></div>
  <script>
    document.getElementById('acc-checkin-btn').addEventListener('click', async () => {
      await fetch('/accordion-pwd/api/checkin', { method: 'POST' });
      document.getElementById('acc-result').textContent = '签到成功（折叠表单）';
    });
  </script>
</body>
</html>`
      )
      return
    }

    if (url.pathname === '/accordion-pwd/sign-in' && req.method === 'GET') {
      sendHtml(
        res,
        200,
        `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>折叠账密登录页</title></head>
<body>
  <form method="POST" action="/accordion-pwd/sign-in">
    <button type="button" id="expand-pwd-btn" aria-controls="password-login-fields" aria-expanded="false">Continue with Luoying Cloud Auth</button>
    <div id="password-login-fields" style="display: none;">
      <input name="qq" autocomplete="email" placeholder="QQ number" />
      <input type="password" name="password" autocomplete="current-password" />
      <button type="submit">登录</button>
    </div>
  </form>
  <script>
    document.getElementById('expand-pwd-btn').addEventListener('click', (e) => {
      e.currentTarget.setAttribute('aria-expanded', 'true');
      document.getElementById('password-login-fields').style.display = 'block';
    });
  </script>
</body>
</html>`
      )
      return
    }

    if (url.pathname === '/accordion-pwd/sign-in' && req.method === 'POST') {
      redirect(res, '/accordion-pwd/checkin', 'accordion_pwd_authed=1; Path=/accordion-pwd')
      return
    }

    if (url.pathname === '/accordion-pwd/api/checkin' && req.method === 'POST') {
      stats.accordionPwdCheckins += 1
      sendJson(res, 200, { ok: true })
      return
    }

    // --- Site M: Custom non-standard pre-login toggle (requires loginRule.preLoginSteps) ---
    if (url.pathname === '/custom-prelogin/checkin') {
      if (!cookies['custom_prelogin_authed']) {
        redirect(res, '/custom-prelogin/sign-in')
        return
      }
      sendHtml(
        res,
        200,
        `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>自定义前置登录签到页</title></head>
<body>
  <h1>自定义前置登录控制台</h1>
  <button type="button" id="cp-checkin-btn">立即签到</button>
  <div id="cp-result"></div>
  <script>
    document.getElementById('cp-checkin-btn').addEventListener('click', async () => {
      await fetch('/custom-prelogin/api/checkin', { method: 'POST' });
      document.getElementById('cp-result').textContent = '签到成功（自定义前置动作链）';
    });
  </script>
</body>
</html>`
      )
      return
    }

    if (url.pathname === '/custom-prelogin/sign-in' && req.method === 'GET') {
      sendHtml(
        res,
        200,
        `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>自定义前置登录页</title></head>
<body>
  <div id="promo-banner">
    <button type="button" id="close-promo-btn">知道了</button>
  </div>
  <div role="button" tabindex="0" id="custom-entry-tab" style="padding:8px;cursor:pointer;">切换到高级入口</div>
  <form method="POST" action="/custom-prelogin/sign-in" id="custom-pwd-form" style="display: none;">
    <input name="account" placeholder="Account" />
    <input type="password" name="password" placeholder="Password" />
    <button type="submit">进入控制台</button>
  </form>
  <script>
    document.getElementById('close-promo-btn').addEventListener('click', () => {
      document.getElementById('promo-banner').style.display = 'none';
    });
    document.getElementById('custom-entry-tab').addEventListener('click', () => {
      document.getElementById('custom-pwd-form').style.display = 'block';
    });
  </script>
</body>
</html>`
      )
      return
    }

    if (url.pathname === '/custom-prelogin/sign-in' && req.method === 'POST') {
      redirect(res, '/custom-prelogin/checkin', 'custom_prelogin_authed=1; Path=/custom-prelogin')
      return
    }

    if (url.pathname === '/custom-prelogin/api/checkin' && req.method === 'POST') {
      stats.customPreloginCheckins += 1
      sendJson(res, 200, { ok: true })
      return
    }

    // --- Site L: Site-side revoked OAuth client (unauthorized_client) ---
    if (url.pathname === '/faulty-oauth/checkin') {
      redirect(res, '/faulty-oauth/login')
      return
    }

    if (url.pathname === '/faulty-oauth/login') {
      const revokedAuthUrl = `${linuxdoBaseUrl}/oauth2/authorize?client_id=revoked_client&redirect_uri=${encodeURIComponent(`${sitesBaseUrl}/faulty-oauth/callback`)}`
      sendHtml(
        res,
        200,
        `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>故障 OAuth 站登录</title></head>
<body>
  <h1>故障 OAuth 站点</h1>
  <button type="button" onclick="window.location.href='${revokedAuthUrl}'">使用 Linux.do 登录</button>
</body>
</html>`
      )
      return
    }

    // --- Site M: Cross-origin embedded iframe daily check-in (e.g. /custom/daily-checkin) ---
    if (url.pathname === '/custom/daily-checkin') {
      sendHtml(
        res,
        200,
        `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>嵌入式每日签到页</title></head>
<body>
  <nav>
    <a id="decoy-nav-link" href="#daily" onclick="event.preventDefault(); document.getElementById('outer-note').textContent='点到了外层导航链接';">每日签到</a>
  </nav>
  <div id="outer-note">外层壳页面</div>
  <iframe id="daily-checkin-frame" src="${iframeBaseUrl}/embed/daily-checkin?token=ephemeral123" style="width:100%;height:320px;border:0"></iframe>
</body>
</html>`
      )
      return
    }

    if (url.pathname === '/external-app-demo') {
      sendHtml(
        res,
        200,
        `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>外部软件唤起演示</title></head>
<body>
  <a id="ext-link-same" href="cherrystudio://providers/api-keys?from=link">打开 Cherry Studio</a>
  <a id="ext-link-blank" href="ccswitch://import?from=blank" target="_blank">打开 CC-Switch</a>
  <button id="ext-btn-loc" type="button" onclick="window.location.href='vscode://open?from=loc'">打开 VSCode</button>
  <button id="ext-btn-iframe" type="button" onclick="const f=document.createElement('iframe');f.src='tg://resolve?domain=sitesign_test';document.body.appendChild(f);">打开 Telegram</button>
  <a id="ext-link-redirect" href="/external-app/redirect">302 打开 Cursor</a>
  <a id="ext-link-danger" href="file:///C:/Windows/System32/calc.exe">危险本地协议</a>
</body>
</html>`
      )
      return
    }

    if (url.pathname === '/external-app/redirect') {
      redirect(res, 'cursor://deeplink/install?from=302')
      return
    }

    if (url.pathname === '/mock-github/releases/latest') {
      const fakePayload = Buffer.from('SITESIGN-E2E-MOCK-UPDATE-PACKAGE-9.9.9')
      const makeAsset = (name: string) => ({
        name,
        browser_download_url: `${sitesBaseUrl}/mock-github/download/${name}`,
        size: fakePayload.byteLength
      })
      sendJson(res, 200, {
        tag_name: 'v9.9.9',
        name: 'SiteSign v9.9.9',
        html_url: `${sitesBaseUrl}/mock-github/releases/tag/v9.9.9`,
        body: '### Added\n- **应用内更新升级**：支持应用内检测 [GitHub Releases](https://github.com/juzhiqiang/site-sign/releases) 新版本与 `一键下载安装`',
        published_at: '2026-12-22T08:00:00Z',
        assets: [
          makeAsset('SiteSign-9.9.9-win-x64-setup.exe'),
          makeAsset('SiteSign-9.9.9-win-x64-portable.exe'),
          makeAsset('SiteSign-9.9.9-mac-arm64.dmg'),
          makeAsset('SiteSign-9.9.9-mac-x64.dmg'),
          makeAsset('SiteSign-9.9.9-linux-x64.AppImage')
        ]
      })
      return
    }

    if (url.pathname === '/mock-github/releases') {
      sendJson(res, 200, [
        {
          tag_name: 'v9.9.9',
          name: 'SiteSign v9.9.9',
          body: '### Added\n- **应用内更新升级**：支持应用内检测 [GitHub Releases](https://github.com/juzhiqiang/site-sign/releases) 新版本与 `一键下载安装`',
          published_at: '2026-12-22T08:00:00Z'
        },
        {
          tag_name: 'v9.9.8',
          name: 'SiteSign v9.9.8',
          body: '### Fixed\n- **中间版本修复**：修复多版本跨级升级历史展示与 `托盘退出` 阻塞',
          published_at: '2026-12-20T08:00:00Z'
        },
        {
          tag_name: 'v1.0.0',
          name: 'SiteSign v1.0.0',
          body: '### Added\n- 极早版本不应在本次跨级历史中出现',
          published_at: '2026-01-01T08:00:00Z'
        }
      ])
      return
    }

    if (url.pathname.startsWith('/mock-github/download/')) {
      const fakePayload = Buffer.from('SITESIGN-E2E-MOCK-UPDATE-PACKAGE-9.9.9')
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(fakePayload.byteLength),
        'Cache-Control': 'no-store'
      })
      res.end(fakePayload)
      return
    }

    sendHtml(res, 404, '<!doctype html><html><body>Not Found</body></html>')
  })

  // 4. Separate cross-origin server hosting embedded iframe check-in widget
  const iframeWidgetServer = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', iframeBaseUrl || 'http://127.0.0.1')
    if (url.pathname === '/embed/daily-checkin') {
      sendHtml(
        res,
        200,
        `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>Iframe Checkin Widget</title></head>
<body>
  <main>
    <h2>每日签到组件</h2>
    <button id="iframe-checkin-btn" type="button">立即签到</button>
    <div id="iframe-toast"></div>
  </main>
  <script>
    document.getElementById('iframe-checkin-btn').addEventListener('click', async () => {
      const r = await fetch('/api/checkin', { method: 'POST' });
      const data = await r.json();
      if (data.ok) {
        const el = document.getElementById('iframe-toast');
        el.textContent = '签到成功！今日奖励已发放';
      }
    });
  </script>
</body>
</html>`
      )
      return
    }
    if (url.pathname === '/api/checkin' && req.method === 'POST') {
      stats.iframeCheckins += 1
      sendJson(res, 200, { ok: true })
      return
    }
    sendHtml(res, 404, '<!doctype html><html><body>Not Found</body></html>')
  })

  linuxdoBaseUrl = await listenServer(linuxdoServer)
  githubBaseUrl = await listenServer(githubServer)
  sitesBaseUrl = await listenServer(sitesServer)
  iframeBaseUrl = await listenServer(iframeWidgetServer)

  return {
    linuxdoBaseUrl,
    githubBaseUrl,
    sitesBaseUrl,
    iframeBaseUrl,
    stats,
    resetStats: () => {
      stats.linuxdoSiteHits = 0
      stats.linuxdoCheckins = 0
      stats.githubSiteHits = 0
      stats.githubCheckins = 0
      stats.passwordCheckins = 0
      stats.cfSlowChallengeServed = 0
      stats.cfSlowCheckins = 0
      stats.cfTurnstileCheckins = 0
      stats.freshRewardLogins = 0
      stats.directHttpCheckins = 0
      stats.recipeCheckins = 0
      stats.modalTermsCheckins = 0
      stats.accordionPwdCheckins = 0
      stats.customPreloginCheckins = 0
      stats.iframeCheckins = 0
      freshRewardQuota = 1_000_000
    },
    close: async () => {
      await Promise.all([
        closeServer(linuxdoServer),
        closeServer(githubServer),
        closeServer(sitesServer),
        closeServer(iframeWidgetServer)
      ])
    }
  }
}
