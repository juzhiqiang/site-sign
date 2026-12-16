import { EventEmitter } from 'events'
import { describe, expect, it, vi } from 'vitest'
import type { WebContents } from 'electron'

vi.mock('electron', () => ({
  dialog: {
    showMessageBox: vi.fn(async () => ({ response: 1, checkboxChecked: false }))
  },
  shell: {
    openExternal: vi.fn(async () => {})
  }
}))

import {
  attachExternalProtocolGuards,
  classifyNavigationUrl,
  ExternalProtocolLauncher,
  formatExternalUrlPreview
} from '../../src/main/utils/external-protocol'

describe('external-protocol URL classification and security guards', () => {
  it('classifies web, internal, safe third-party app protocols, and dangerous schemes accurately', () => {
    expect(classifyNavigationUrl('https://sub.omniai.cc/custom/daily-checkin')).toBe('web')
    expect(classifyNavigationUrl('http://127.0.0.1:8080/login')).toBe('web')

    expect(classifyNavigationUrl('about:blank')).toBe('internal')
    expect(classifyNavigationUrl('about:srcdoc')).toBe('internal')
    expect(classifyNavigationUrl('blob:https://example.com/1234')).toBe('internal')
    expect(classifyNavigationUrl('data:text/html,<h1>hi</h1>')).toBe('internal')

    const safeAppUrls = [
      'cherrystudio://providers/api-keys?v=1&data=abc',
      'cherry-studio://import?url=https://api.example.com',
      'ccswitch://import?name=demo',
      'cursor://anysphere.cursor-deeplink/mcp/install',
      'vscode://vscode.git/clone?url=https://github.com/a/b',
      'trae://open',
      'chatbox://import?token=xyz',
      'clash://install-config?url=https://example.com/sub',
      'clashmeta://install-config?url=https://example.com/sub',
      'tg://resolve?domain=example',
      'weixin://dl/business/?t=abc',
      'tencent://message/?uin=12345',
      'dingtalk://dingtalkclient/page/link',
      'feishu://open',
      'discord://discord.com/channels/1/2',
      'mailto:support@example.com',
      'tel:+8610086',
      'obsidian://open?vault=notes'
    ]
    for (const url of safeAppUrls) {
      expect(classifyNavigationUrl(url), url).toBe('external_app')
    }

    const blockedUrls = [
      '',
      '   ',
      'not-a-url',
      'file:///C:/Windows/System32/calc.exe',
      'C:\\Windows\\System32\\cmd.exe',
      'c:/users/test/a.bat',
      'smb://attacker.example/share/payload.exe',
      'ftp://example.com/file',
      'ms-msdt:/id PCWDiagnostic /skip force',
      'search-ms:query=secret&crumb=location:\\\\evil\\share',
      'ms-appinstaller:?source=https://evil.example/app.msix',
      'ms-word:ofe|u|https://evil.example/a.docx',
      'javascript:alert(1)',
      'vbscript:msgbox(1)',
      'cmd://calc',
      'powershell://whoami',
      'shell:startup',
      'chrome://settings',
      'devtools://devtools/bundled/inspector.html',
      'cherrystudio://open\r\n--evil',
      `cherrystudio://open?data=${'a'.repeat(5000)}`
    ]
    for (const url of blockedUrls) {
      expect(classifyNavigationUrl(url), url).toBe('blocked')
    }
  })

  it('truncates long external URL previews cleanly for the confirmation dialog', () => {
    const longUrl = `cherrystudio://providers/api-keys?data=${'x'.repeat(300)}`
    const preview = formatExternalUrlPreview(longUrl)
    expect(preview.length).toBeLessThanOrEqual(161)
    expect(preview.endsWith('…')).toBe(true)
  })

  it('prompts before opening an external app, remembers trust per origin+protocol when checked, and handles errors', async () => {
    const openExternal = vi.fn(async () => {})
    const confirm = vi.fn(async () => ({ confirmed: true, remember: true }))
    const onNotice = vi.fn()
    let now = 10_000

    const launcher = new ExternalProtocolLauncher({
      openExternal,
      confirm,
      onNotice,
      now: () => now
    })

    // First click prompts and remembers (https://sub.omniai.cc + cherrystudio:)
    const r1 = await launcher.requestOpen(
      'cherrystudio://providers/api-keys?v=1',
      'https://sub.omniai.cc/console'
    )
    expect(r1).toBe('opened')
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(openExternal).toHaveBeenCalledTimes(1)

    // Duplicate trigger within 800ms is deduplicated
    now += 200
    const rDup = await launcher.requestOpen(
      'cherrystudio://providers/api-keys?v=1',
      'https://sub.omniai.cc/console'
    )
    expect(rDup).toBe('deduped')
    expect(openExternal).toHaveBeenCalledTimes(1)

    // Subsequent trigger after cooldown on same origin + protocol skips prompt!
    now += 1500
    const r2 = await launcher.requestOpen(
      'cherrystudio://providers/api-keys?v=2',
      'https://sub.omniai.cc/tokens'
    )
    expect(r2).toBe('opened')
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(openExternal).toHaveBeenCalledTimes(2)

    // Different protocol on same origin MUST prompt again
    confirm.mockResolvedValueOnce({ confirmed: false, remember: false })
    now += 1500
    const rCancel = await launcher.requestOpen('tg://resolve?domain=test', 'https://sub.omniai.cc')
    expect(rCancel).toBe('cancelled')
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(openExternal).toHaveBeenCalledTimes(2)

    // Dangerous scheme is blocked without EVER prompting or opening
    const rBlocked = await launcher.requestOpen('file:///C:/Windows/calc.exe', 'https://sub.omniai.cc')
    expect(rBlocked).toBe('blocked')
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(openExternal).toHaveBeenCalledTimes(2)

    // Failed OS launch surfaces a user notice
    openExternal.mockRejectedValueOnce(new Error('No application associated'))
    now += 1500
    const rFail = await launcher.requestOpen(
      'cherrystudio://providers/api-keys?v=3',
      'https://sub.omniai.cc/tokens'
    )
    expect(rFail).toBe('failed')
    expect(onNotice).toHaveBeenCalledWith(expect.stringContaining('cherrystudio:'))
  })

  it('intercepts will-frame-navigate and will-redirect for external apps only when interactive, and blocks dangerous schemes', async () => {
    const emitter = new EventEmitter()
    const wc = Object.assign(emitter, {
      getURL: () => 'https://sub.omniai.cc/console',
      isDestroyed: () => false
    }) as unknown as WebContents

    const requestOpen = vi.fn(async () => 'opened' as const)
    let interactive = true

    attachExternalProtocolGuards(wc, {
      launcher: { requestOpen } as unknown as ExternalProtocolLauncher,
      canOpenExternal: () => interactive
    })

    // Normal HTTPS link is untouched
    const webEvt = { url: 'https://sub.omniai.cc/tokens', preventDefault: vi.fn() }
    emitter.emit('will-frame-navigate', webEvt)
    expect(webEvt.preventDefault).not.toHaveBeenCalled()
    expect(requestOpen).not.toHaveBeenCalled()

    // External app link in interactive view prevents Chromium navigation & launches external app
    const appEvt = { url: 'cherrystudio://import?k=1', preventDefault: vi.fn() }
    emitter.emit('will-frame-navigate', appEvt)
    expect(appEvt.preventDefault).toHaveBeenCalledTimes(1)
    expect(requestOpen).toHaveBeenCalledWith('cherrystudio://import?k=1', 'https://sub.omniai.cc/console')

    // HTTP 302 redirect to external app is also intercepted
    const redirEvt = { url: 'vscode://ext/install', preventDefault: vi.fn() }
    emitter.emit('will-redirect', redirEvt)
    expect(redirEvt.preventDefault).toHaveBeenCalledTimes(1)
    expect(requestOpen).toHaveBeenCalledWith('vscode://ext/install', 'https://sub.omniai.cc/console')

    // Hidden background window prevents navigation WITHOUT launching external app
    interactive = false
    const hiddenEvt = { url: 'tg://resolve?domain=hidden', preventDefault: vi.fn() }
    emitter.emit('will-frame-navigate', hiddenEvt)
    expect(hiddenEvt.preventDefault).toHaveBeenCalledTimes(1)
    expect(requestOpen).toHaveBeenCalledTimes(2)

    // Dangerous scheme is always prevented and never launches external app
    interactive = true
    const dangerEvt = { url: 'ms-msdt:/id', preventDefault: vi.fn() }
    emitter.emit('will-frame-navigate', dangerEvt)
    expect(dangerEvt.preventDefault).toHaveBeenCalledTimes(1)
    expect(requestOpen).toHaveBeenCalledTimes(2)
  })
})
