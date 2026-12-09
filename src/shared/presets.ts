import type { SitePreset } from './types'

export const SITE_PRESETS: SitePreset[] = [
  {
    id: 'new-api-linuxdo',
    name: 'New-API / Veloera (Linux.do)',
    summary: '适用于支持 Linux.do OAuth 登录的中转站与控制台，通过页内接口或点击签到完成打卡。',
    authType: 'linuxdo',
    template: {
      name: 'New-API 中转站',
      siteUrl: 'https://example.com',
      loginUrl: 'https://example.com/login',
      checkinUrl: 'https://example.com/console',
      authType: 'linuxdo',
      enabled: true,
      sessionScope: 'shared',
      cfAutoWaitSeconds: 12,
      loginRule: {
        oauthButtonText: 'Linux',
        autoApproveOAuth: true,
        loginRedirectPatterns: ['/login', '/auth']
      },
      checkinRule: {
        mode: 'click',
        buttonText: '签到',
        fetchUrl: '/api/user/checkin',
        fetchMethod: 'POST',
        extractNewApiUserHeader: true,
        successKeywords: ['签到成功', '获得', '已领取', 'Checked in', 'success'],
        alreadySignedKeywords: ['已签到', '今日已签', '重复签到', 'already checked in'],
        settleDelayMs: 1200
      }
    }
  },
  {
    id: 'new-api-fresh-login-reward',
    name: '登录即发额度 + 退登重进 + 余额验账',
    summary: '先清理目标站旧会话再经 OAuth 退登重进触发每日登录奖励，并通过 balance-delta 对比前后额度变化。',
    authType: 'github',
    template: {
      name: '登录奖励站点',
      siteUrl: 'https://example.com/console',
      loginUrl: 'https://example.com/login',
      checkinUrl: 'https://example.com/console',
      authType: 'github',
      enabled: true,
      sessionScope: 'shared',
      cfAutoWaitSeconds: 12,
      loginRule: {
        oauthButtonText: 'GitHub',
        autoApproveOAuth: true,
        loginRedirectPatterns: ['/login', '/signin', '/sign-in']
      },
      checkinRule: {
        mode: 'visit',
        extractNewApiUserHeader: true,
        successKeywords: [],
        alreadySignedKeywords: [],
        settleDelayMs: 1200
      },
      rules: {
        requireFreshLogin: true,
        rewardOnLogin: true,
        clearSiteCookiesOnLogout: true
      },
      verify: {
        enabled: true,
        mode: 'fetch_json',
        url: '/api/user/self',
        jsonPath: 'data.quota',
        unitDivisor: 500000,
        unitLabel: 'USD',
        extractNewApiUserHeader: true,
        requirePositiveDelta: false
      }
    }
  },
  {
    id: 'linuxdo-community',
    name: 'Linux.do 社区每日访问',
    summary: '在确认 Linux.do 登录态后访问社区首页，记录每日活跃。',
    authType: 'linuxdo',
    template: {
      name: 'Linux.do 社区',
      siteUrl: 'https://linux.do',
      checkinUrl: 'https://linux.do',
      authType: 'linuxdo',
      enabled: true,
      sessionScope: 'shared',
      cfAutoWaitSeconds: 15,
      loginRule: {
        loggedInSelector: '#current-user'
      },
      checkinRule: {
        mode: 'visit',
        successKeywords: ['Linux.do'],
        alreadySignedKeywords: [],
        settleDelayMs: 1500
      }
    }
  },
  {
    id: 'github-oauth-generic',
    name: 'GitHub OAuth 自动签到站',
    summary: '依赖 GitHub 会话完成 OAuth 授权，并点击页面签到按钮。',
    authType: 'github',
    template: {
      name: 'GitHub 生态站点',
      siteUrl: 'https://example.com',
      loginUrl: 'https://example.com/login',
      checkinUrl: 'https://example.com/checkin',
      authType: 'github',
      enabled: true,
      sessionScope: 'shared',
      cfAutoWaitSeconds: 12,
      loginRule: {
        oauthButtonText: 'GitHub',
        autoApproveOAuth: true,
        loginRedirectPatterns: ['/login', '/signin', '/sign-in']
      },
      checkinRule: {
        mode: 'click',
        buttonText: '签到',
        successKeywords: ['签到成功', '打卡成功', 'Check-in successful'],
        alreadySignedKeywords: ['已签到', '今日已签到', 'Already checked in'],
        settleDelayMs: 1200
      }
    }
  },
  {
    id: 'password-generic',
    name: '账号密码自动签到站',
    summary: '使用本地加密保存的账号密码自动填表登录并执行签到，不依赖第三方登录。',
    authType: 'password',
    template: {
      name: '账密签到站',
      siteUrl: 'https://example.com',
      loginUrl: 'https://example.com/login',
      checkinUrl: 'https://example.com/checkin',
      authType: 'password',
      enabled: true,
      sessionScope: 'shared',
      cfAutoWaitSeconds: 12,
      loginRule: {
        username: '',
        password: '',
        usernameSelector: 'input[type="email"], input[name="username"], input[name="account"], input[type="text"]',
        passwordSelector: 'input[type="password"]',
        submitSelector: 'button[type="submit"], input[type="submit"]',
        loginRedirectPatterns: ['/login', '/signin', '/sign-in']
      },
      checkinRule: {
        mode: 'click',
        buttonText: '签到',
        successKeywords: ['签到成功', '打卡成功', '签到完成'],
        alreadySignedKeywords: ['已签到', '今日已签', '明天再来'],
        settleDelayMs: 1200
      }
    }
  },
  {
    id: 'new-api-turnstile-modal',
    name: 'New-API + Turnstile 安全验证弹窗',
    summary: '点击「立即签到」后弹出 Cloudflare Turnstile 框，支持先静默等待通过、必要时人工勾选并自动续跑。',
    authType: 'password',
    template: {
      name: 'Turnstile 弹窗签到站',
      siteUrl: 'https://example.com/checkin',
      loginUrl: 'https://example.com/sign-in',
      checkinUrl: 'https://example.com/checkin',
      authType: 'password',
      enabled: true,
      sessionScope: 'shared',
      cfAutoWaitSeconds: 12,
      loginRule: {
        username: '',
        password: '',
        loginRedirectPatterns: ['/login', '/signin', '/sign-in']
      },
      checkinRule: {
        mode: 'click',
        buttonText: '立即签到',
        successKeywords: ['签到成功', '打卡成功', '签到完成'],
        alreadySignedKeywords: ['已签到', '今日已签', '明天再来'],
        settleDelayMs: 1200
      },
      verify: {
        enabled: false,
        mode: 'fetch_json',
        url: '/api/user/self',
        jsonPath: 'data.quota',
        unitDivisor: 500000,
        unitLabel: 'USD',
        extractNewApiUserHeader: true,
        requirePositiveDelta: false
      }
    }
  },
  {
    id: 'spa-modal-linuxdo',
    name: '首页弹窗登录 + 协议勾选 (Linux.do)',
    summary: '适用于首页停留在根路径、需先点「登录 / 注册」弹窗并勾选协议框再走 Linux.do OAuth 的 SPA 站点。',
    authType: 'linuxdo',
    template: {
      name: '弹窗登录签到站',
      siteUrl: 'https://example.com/',
      checkinUrl: 'https://example.com/',
      authType: 'linuxdo',
      enabled: true,
      sessionScope: 'shared',
      cfAutoWaitSeconds: 12,
      loginRule: {
        oauthButtonText: 'Linux',
        autoApproveOAuth: true,
        loginRedirectPatterns: ['/login', '/auth']
      },
      checkinRule: {
        mode: 'click',
        buttonText: '签到',
        successKeywords: ['签到成功', '获得', '已领取'],
        alreadySignedKeywords: ['已签到', '今日已签', '重复签到'],
        settleDelayMs: 1200
      }
    }
  },
  {
    id: 'collapsible-password-checkin',
    name: '折叠账密表单签到 (SnowAPI / 洛樱云)',
    summary: '适用于登录页默认折叠账号密码区、需先展开折叠按钮并填写账号密码再签到的站点。',
    authType: 'password',
    template: {
      name: '折叠账密签到站',
      siteUrl: 'https://example.com/checkin',
      loginUrl: 'https://example.com/sign-in',
      checkinUrl: 'https://example.com/checkin',
      authType: 'password',
      enabled: true,
      sessionScope: 'shared',
      cfAutoWaitSeconds: 12,
      loginRule: {
        username: '',
        password: '',
        loginRedirectPatterns: ['/login', '/signin', '/sign-in']
      },
      checkinRule: {
        mode: 'click',
        buttonText: '立即签到',
        successKeywords: ['签到成功', '获得', '已领取'],
        alreadySignedKeywords: ['已签到', '今日已签'],
        settleDelayMs: 1200
      }
    }
  },
  {
    id: 'phrase-modal-steps',
    name: '口令确认弹窗（自定义动作链 DSL）',
    summary: '点击签到后自动提取弹窗口令文案并填入确认框提交，适合需要复述或复制文案的文字确认弹窗。',
    authType: 'password',
    template: {
      name: '口令弹窗签到站',
      siteUrl: 'https://example.com/checkin',
      loginUrl: 'https://example.com/login',
      checkinUrl: 'https://example.com/checkin',
      authType: 'password',
      enabled: true,
      sessionScope: 'shared',
      cfAutoWaitSeconds: 12,
      loginRule: {
        username: '',
        password: '',
        loginRedirectPatterns: ['/login', '/signin', '/sign-in']
      },
      checkinRule: {
        mode: 'steps',
        successKeywords: ['签到成功', '已签到', '今日已签'],
        alreadySignedKeywords: ['已签到', '今日已签'],
        settleDelayMs: 1200
      },
      steps: [
        { type: 'click', text: '立即签到' },
        { type: 'wait', ms: 600 },
        {
          type: 'extract_text',
          selector: '.modal code',
          saveAs: 'copied',
          copyToClipboard: true
        },
        { type: 'fill', selector: '.modal input', value: '{{copied}}' },
        { type: 'wait', ms: 200 },
        { type: 'click', text: '确认签到' },
        { type: 'wait', ms: 1200 },
        { type: 'assert_text', keywords: ['签到成功', '已签到', '今日已签'] }
      ]
    }
  },
  {
    id: 'auto-login-manual-checkin',
    name: '自动登录后手动签到（内置浏览接力）',
    summary: '先由程序自动完成 Linux.do / GitHub / 账密登录，随后在内置浏览器打开已登录页面交由你手动完成签到。',
    authType: 'linuxdo',
    template: {
      name: '半自动签到站',
      siteUrl: 'https://example.com/checkin',
      loginUrl: 'https://example.com/login',
      checkinUrl: 'https://example.com/checkin',
      authType: 'linuxdo',
      enabled: true,
      sessionScope: 'shared',
      cfAutoWaitSeconds: 12,
      loginRule: {
        oauthButtonText: 'Linux',
        autoApproveOAuth: true,
        loginRedirectPatterns: ['/login', '/auth']
      },
      checkinRule: {
        mode: 'manual',
        successKeywords: ['签到成功', '打卡成功'],
        alreadySignedKeywords: ['已签到', '今日已签'],
        settleDelayMs: 1000
      }
    }
  },
  {
    id: 'manual-checkin',
    name: '手动签到快捷入口',
    summary: '一键在内置持久化浏览器中直达签到页，适合复杂图形验证码或人工操作站点。',
    authType: 'manual',
    template: {
      name: '手动签到站',
      siteUrl: 'https://example.com',
      checkinUrl: 'https://example.com/checkin',
      authType: 'manual',
      enabled: true,
      sessionScope: 'shared',
      loginRule: {},
      checkinRule: {
        mode: 'click',
        successKeywords: ['签到成功', '打卡成功'],
        alreadySignedKeywords: ['已签到', '今日已签']
      }
    }
  }
]
