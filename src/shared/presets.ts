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
